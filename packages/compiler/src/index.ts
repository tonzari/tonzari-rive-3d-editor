// Scene document + packages -> a Rive project directory that `rive` builds
// into a .riv. Only what the scene refers to is written.
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Euler, MathUtils, Matrix4, Vector3 } from "three";
import {
  CAMERA, CAMERA_CONTROL, DEFAULT_LENS, LIGHT, LensDoc, MESH_RENDERER, MaterialDoc, type Entity, type SceneDoc, cameraOptics, expandScene,
  resolvedProps,
} from "@rive3d/core";
import { type Project, prefabSources, readJson, resolveAssetRef } from "@rive3d/core/project";

const RUNTIME_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../runtime/src");
const RUNTIME_FILES = ["main.as", "engine.as", "glb_loader.as"] as const;
const MAX_LIGHTS = 4;

/** A property of the riv's view model, which the host app reads and writes by name. */
export interface HostProperty {
  name: string;
  kind: "number" | "boolean" | "string" | "color" | "trigger";
  /** The value it starts with; a trigger has none. */
  value?: number | boolean | string | number[];
  /** "in" is the host's to set, "out" is fired by the scene, "both" is the current scene's name. */
  direction: "in" | "out" | "both";
}

/** The view model property that names the current scene and, when set, changes it. */
export const SCENE_PROPERTY = "scene";
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface CompileResult {
  outDir: string;
  warnings: string[];
  /** What the host app can drive and listen to. */
  properties: HostProperty[];
  /** The source of each component script, in the order of `components/c<N>.as`. */
  scripts: string[];
  stats: { scenes: number; draws: number; meshes: number; shaders: number; lights: number; behaviours: number; textures: number };
}

/** Writes a file only when its content differs, so an unchanged asset costs nothing. */
async function writeIfChanged(file: string, content: Buffer | string): Promise<void> {
  const next = typeof content === "string" ? Buffer.from(content) : content;
  if (existsSync(file)) {
    const current = await readFile(file);
    if (current.equals(next)) return;
  }
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, next);
}

/** Removes files in `dir` that this compile did not write. */
async function prune(dir: string, keep: Set<string>): Promise<void> {
  if (!existsSync(dir)) return;
  for (const name of await readdir(dir)) {
    if (!keep.has(name)) await rm(join(dir, name), { recursive: true, force: true });
  }
}

/**
 * The entities the riv gets, parents before children. A disabled entity is
 * left out along with everything under it.
 */
function liveEntities(scene: SceneDoc): Entity[] {
  const byId = new Map(scene.entities.map((e) => [e.id, e]));
  const out: Entity[] = [];
  const state = new Map<string, boolean>();
  const visit = (entity: Entity, depth: number): boolean => {
    const known = state.get(entity.id);
    if (known !== undefined) return known;
    state.set(entity.id, false); // also stops a parent cycle
    const parent = entity.parent ? byId.get(entity.parent) : undefined;
    const live = entity.enabled && depth < 256 && (!parent || visit(parent, depth + 1));
    state.set(entity.id, live);
    if (live) out.push(entity);
    return live;
  };
  for (const entity of scene.entities) visit(entity, 0);
  return out;
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
const asciiString = (value: string) => JSON.stringify(value).replace(/[^\x00-\x7f]/g, "?");

interface EmbeddedImage {
  bytes: Buffer;
  extension: string;
}

/**
 * The base colour image of each material in a .glb, or null where a
 * material has none. Only images stored inside the file are read.
 */
export function glbBaseColorImages(glb: Buffer): Array<EmbeddedImage | null> {
  if (glb.length < 20 || glb.readUInt32LE(0) !== 0x46546c67) return [];
  let json: any = null;
  let bin: Buffer | null = null;
  for (let offset = 12; offset + 8 <= glb.length; ) {
    const length = glb.readUInt32LE(offset);
    const type = glb.readUInt32LE(offset + 4);
    const chunk = glb.subarray(offset + 8, offset + 8 + length);
    if (type === 0x4e4f534a) json = JSON.parse(chunk.toString("utf8"));
    else if (type === 0x004e4942) bin = chunk;
    offset += 8 + length;
  }
  if (!json || !bin) return [];
  const extensions: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
  return (json.materials ?? []).map((material: any) => {
    const textureIndex = material?.pbrMetallicRoughness?.baseColorTexture?.index;
    const image = json.images?.[json.textures?.[textureIndex]?.source];
    const view = json.bufferViews?.[image?.bufferView];
    const extension = extensions[image?.mimeType];
    if (!view || !extension) return null;
    const start = view.byteOffset ?? 0;
    return { bytes: Buffer.from(bin!.subarray(start, start + view.byteLength)), extension };
  });
}

/** An AnimaScript expression for a prop value, or null when the field cannot be passed. */
function propLiteral(type: string, value: unknown): string | null {
  if (type === "number" && typeof value === "number" && Number.isFinite(value)) return String(value);
  if (type === "boolean" && typeof value === "boolean") return String(value);
  if (type === "select" && typeof value === "string") return asciiString(value);
  if (type === "color" && Array.isArray(value) && value.length >= 3) {
    return `Vector.xyz(${value.slice(0, 3).map((c) => round(Number(c))).join(", ")})`;
  }
  return null;
}

export interface CompileOptions {
  /** The Rive project's name, which names the .riv. Defaults to the project's. */
  name?: string;
}

export interface SceneInput {
  /** What scripts and the host call the scene. */
  name: string;
  doc: SceneDoc;
}

const xml = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const hex = (c: number) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, "0").toUpperCase();

/** What an exposed field of each type is in the view model, and how the script's field is set from it. */
const EXPOSURES: Record<string, { kind: HostProperty["kind"]; getter: string; property: string; read: (p: string) => string } | undefined> = {
  number: { kind: "number", getter: "getNumber", property: "PropertyNumber", read: (p) => `<f32>${p}.value` },
  boolean: { kind: "boolean", getter: "getBoolean", property: "PropertyBoolean", read: (p) => `${p}.value` },
  select: { kind: "string", getter: "getString", property: "PropertyString", read: (p) => `${p}.value` },
  color: {
    kind: "color", getter: "getColor", property: "PropertyColor",
    read: (p) => `Vector.xyz(<f32>Color.red(${p}.value) / 255, <f32>Color.green(${p}.value) / 255, <f32>Color.blue(${p}.value) / 255)`,
  },
  trigger: { kind: "trigger", getter: "getTrigger", property: "PropertyTrigger", read: () => "" },
};

/** A name Rive accepts for a project: lower case letters, digits and underscores. */
export const riveName = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "scene";

/** Compiles one scene into a riv of its own. */
export function compileScene(
  project: Project, scene: SceneDoc, outDir: string, options: CompileOptions & { sceneName?: string } = {},
): Promise<CompileResult> {
  return compileScenes(project, [{ name: options.sceneName ?? "Scene", doc: scene }], outDir, options);
}

/**
 * Compiles scenes into one riv. It starts in the first; a script moves to
 * another with `scene.load(name)`, the host by setting the `scene` property.
 * Meshes, shaders, textures and scripts the scenes share are written once.
 */
export async function compileScenes(
  project: Project, scenes: SceneInput[], outDir: string, options: CompileOptions = {},
): Promise<CompileResult> {
  if (scenes.length === 0) throw new Error("No scene to compile");
  const allWarnings: string[] = [];
  const prelude = await readFile(join(RUNTIME_DIR, "prelude.wgsl"), "utf8");
  const sources = await prefabSources(project, allWarnings);

  // Insertion order is the index the runtime knows each one by. Shader 0 is
  // the standard surface.
  const meshFiles = new Map<string, string>(); // guid -> source file
  const shaderFiles = new Map<string, string>(); // guid -> source file
  const scriptFiles = new Map<string, { file: string; className: string }>(); // component id -> script
  // Image name in the Rive project -> its bytes. The name is the file name
  // without its extension, which is how the runtime asks for it.
  const textures = new Map<string, EmbeddedImage>();
  const meshTextures: number[][] = [];
  const textureIndex = (name: string, image: () => EmbeddedImage): number => {
    if (!textures.has(name)) textures.set(name, image());
    return [...textures.keys()].indexOf(name);
  };
  const sceneNames = scenes.map((scene) => asciiString(scene.name).slice(1, -1));
  const properties = new Map<string, HostProperty>([
    [SCENE_PROPERTY, { name: SCENE_PROPERTY, kind: "string", value: sceneNames[0], direction: "both" }],
  ]);
  // One class per exposed field of a component type, shared by its instances.
  const bindingClasses = new Map<string, string>();
  const sceneJsons: unknown[] = [];
  const creators: string[] = [];
  const stats = { draws: 0, lights: 0, behaviours: 0 };

  for (const [sceneIndex, input] of scenes.entries()) {
  const warnings: string[] = [];
  const expanded = expandScene(input.doc, sources);
  warnings.push(...expanded.problems);
  const scene = expanded.scene;
  const live = liveEntities(scene);
  const indexOf = new Map(live.map((e, i) => [e.id, i]));
  const entities: unknown[] = [];
  const draws: unknown[] = [];
  const lights: unknown[] = [];
  const behaviours: string[] = [];
  let camera: { entity: number; focalLength: number; aperture: number; near: number; far: number } | null = null;
  let cameraIsMain = false;

  /** What the camera on an entity shoots with: its own values over its lens's. */
  const lensWarned = new Set<string>();
  const opticsOf = async (entity: Entity) => {
    const instance = entity.components.find((c) => c.type === CAMERA);
    if (!instance) return null;
    const props = resolvedProps(project.components.get(CAMERA), instance);
    const lensAsset = resolveAssetRef(project, props.lens);
    if (props.lens && lensAsset?.type !== "lens" && !lensWarned.has(entity.id) && lensWarned.add(entity.id)) warnings.push(`${entity.name}: lens ${String(props.lens)} not found, using a ${DEFAULT_LENS.focalLength}mm one`);
    return cameraOptics(lensAsset?.type === "lens" ? await readJson(lensAsset.file, LensDoc) : DEFAULT_LENS, props);
  };

  for (const [index, entity] of live.entries()) {
    const { position, rotation, scale } = entity.transform;
    entities.push({
      name: asciiString(entity.name).slice(1, -1),
      parent: entity.parent ? (indexOf.get(entity.parent) ?? -1) : -1,
      t: [...position, ...rotation, ...scale].map(round),
      ...(entity.tags.length > 0 ? { tags: entity.tags.map((tag) => asciiString(tag).slice(1, -1)) } : {}),
    });

    for (const instance of entity.components) {
      const def = project.components.get(instance.type);
      if (!def) {
        warnings.push(`${entity.name}: component ${instance.type} is not in any package of this project`);
        continue;
      }
      const props = resolvedProps(def, instance);
      if (instance.type === CAMERA_CONTROL) {
        // It starts from the camera it is on, in whatever it does not set.
        const optics = await opticsOf(entity);
        if (!optics) warnings.push(`${entity.name}: Camera Control is not on a camera, so it does nothing`);
        Object.assign(props, cameraOptics({ ...DEFAULT_LENS, ...optics }, props));
      }

      if (instance.type === MESH_RENDERER) {
        const mesh = resolveAssetRef(project, props.mesh);
        if (!mesh || mesh.type !== "model") {
          if (props.mesh) warnings.push(`${entity.name}: mesh ${String(props.mesh)} not found`);
          continue;
        }
        let color = [1, 1, 1];
        let shader = 0;
        let texture = -1;
        const materialAsset = resolveAssetRef(project, props.material);
        if (props.material && !materialAsset) warnings.push(`${entity.name}: material ${String(props.material)} not found`);
        if (materialAsset?.type === "material") {
          const material = await readJson(materialAsset.file, MaterialDoc);
          color = material.color;
          if (material.texture) {
            const textureAsset = resolveAssetRef(project, material.texture);
            if (textureAsset?.type === "texture") {
              const bytes = await readFile(textureAsset.file);
              const extension = textureAsset.file.split(".").pop()!.toLowerCase();
              texture = textureIndex(`t_${textureAsset.guid}`, () => ({ bytes, extension }));
            } else {
              warnings.push(`${materialAsset.name}: texture ${material.texture} not found`);
            }
          }
          if (material.shader) {
            const shaderAsset = resolveAssetRef(project, material.shader);
            if (shaderAsset?.type === "shader") {
              shaderFiles.set(shaderAsset.guid, shaderAsset.file);
              shader = [...shaderFiles.keys()].indexOf(shaderAsset.guid) + 1;
            } else {
              warnings.push(`${materialAsset.name}: shader ${material.shader} not found, using the standard one`);
            }
          }
        }
        if (!meshFiles.has(mesh.guid)) {
          meshFiles.set(mesh.guid, mesh.file);
          // Textures stored in the model become image files of their own,
          // which the Rive runtime decodes and uploads itself.
          const images = glbBaseColorImages(await readFile(mesh.file));
          meshTextures.push(images.map((image, i) => (image ? textureIndex(`m_${mesh.guid}_${i}`, () => image) : -1)));
        }
        draws.push({ entity: index, mesh: [...meshFiles.keys()].indexOf(mesh.guid), color, shader, texture });
      } else if (instance.type === CAMERA) {
        const isMain = props.main === true;
        if (!camera || (isMain && !cameraIsMain)) {
          const optics = (await opticsOf(entity))!;
          camera = {
            entity: index,
            focalLength: round(optics.focalLength),
            // Nothing draws with it yet.
            aperture: round(optics.aperture),
            near: Number(props.near),
            far: Number(props.far),
          };
          cameraIsMain = isMain;
        }
      } else if (instance.type === LIGHT) {
        if (lights.length >= MAX_LIGHTS) {
          warnings.push(`${entity.name}: only ${MAX_LIGHTS} lights are drawn, this one is left out`);
        } else {
          lights.push({
            entity: index,
            type: props.type === "point" ? 1 : 0,
            color: (props.color as number[]).map((c) => round(c * Number(props.intensity))),
            range: Number(props.range),
          });
        }
      }

      // A component with a script becomes a behaviour, its props assigned
      // in generated code so the runtime needs no reflection.
      if (def.script) {
        const defFile = project.componentFiles.get(instance.type)!;
        const scriptFile = resolve(dirname(defFile), def.script);
        if (!existsSync(scriptFile)) {
          warnings.push(`${entity.name}: ${def.name}'s script ${def.script} is missing`);
          continue;
        }
        if (!scriptFiles.has(instance.type)) scriptFiles.set(instance.type, { file: scriptFile, className: def.name });
        const typeIndex = [...scriptFiles.keys()].indexOf(instance.type);
        const name = `b${behaviours.length}`;
        const lines = [`    let ${name} = new C${typeIndex}();`];
        const bindings: string[] = [];
        for (const field of def.fields) {
          if (field.type === "entity") {
            const target = typeof props[field.key] === "string" ? indexOf.get(props[field.key] as string) : undefined;
            if (target !== undefined) lines.push(`    ${name}.${field.key} = scene.entities[${target}];`);
            else if (props[field.key]) warnings.push(`${entity.name}: ${def.name}'s ${field.label ?? field.key} names an entity that is not in the scene`);
          }
          let literal = propLiteral(field.type, props[field.key]);
          if (field.type === "asset" && field.assetType === "scene" && props[field.key]) {
            // A scene is handed to a script as its name, which is what `scene.load` takes.
            const target = resolveAssetRef(project, props[field.key]);
            if (target?.type === "scene") literal = asciiString(target.name);
            if (!target || !sceneNames.includes(asciiString(target.name).slice(1, -1))) {
              warnings.push(`${entity.name}: ${def.name}'s ${field.label ?? field.key} is ${target ? `${target.name}, which is not among the scenes being built` : "a scene that is not in the project"}`);
            }
          }
          if (literal !== null) lines.push(`    ${name}.${field.key} = ${literal};`);

          const property = instance.exposed?.[field.key];
          const exposure = EXPOSURES[field.type];
          if (property === undefined) continue;
          const where = `${entity.name}: ${def.name}'s ${field.label ?? field.key}`;
          if (!exposure) {
            warnings.push(`${where} cannot be exposed: the host has no value of that kind`);
            continue;
          }
          if (!IDENTIFIER.test(property) || property === SCENE_PROPERTY) {
            warnings.push(`${where} is exposed as "${property}", which is not a name a property can have`);
            continue;
          }
          const value = exposure.kind === "trigger" ? undefined : (props[field.key] as HostProperty["value"]);
          if (exposure.kind !== "trigger" && literal === null) {
            warnings.push(`${where} is exposed but has no value to start with`);
            continue;
          }
          const known = properties.get(property);
          if (known && (known.kind !== exposure.kind || known.direction !== "in")) {
            warnings.push(`${where} is exposed as "${property}", which is already a ${known.kind} property of another kind`);
            continue;
          }
          if (!known) properties.set(property, { name: property, kind: exposure.kind, value, direction: "in" });
          const className = `X${typeIndex}_${field.key}`;
          if (!bindingClasses.has(className)) {
            const assign = exposure.kind === "trigger"
              ? `self.b.${field.key}();`
              : `self.b.${field.key} = ${exposure.read("self.p")};`;
            bindingClasses.set(className, [
              `class ${className} extends Binding {`,
              `    b: C${typeIndex};`,
              `    p: ${exposure.property};`,
              "",
              `    constructor(b: C${typeIndex}, p: ${exposure.property}) {`,
              "        super();", "        this.b = b;", "        this.p = p;",
              "    }",
              "",
              `    static changed(self: ${className}): void {`,
              `        ${assign}`,
              "    }",
              "",
              "    override attach(): void {",
              // The host may have set the value before this scene loaded.
              ...(exposure.kind === "trigger" ? [] : [`        ${className}.changed(this);`]),
              `        this.p.addListenerWith(this, ${className}.changed);`,
              "    }",
              "",
              "    override detach(): void {",
              `        this.p.removeListenerWith(this, ${className}.changed);`,
              "    }",
              "}",
            ].join("\n"));
          }
          const p = `p${behaviours.length}_${bindings.length}`;
          bindings.push(
            `        let ${p} = vm.${exposure.getter}(${asciiString(property)});`,
            `        if (${p} != null) {`,
            `            scene.bindings.push(new ${className}(${name}, ${p}));`,
            "        }",
          );
        }
        lines.push(`    ${name}.entity = scene.entities[${index}];`, `    ${name}.scene = scene;`, `    out.push(${name});`);
        if (bindings.length > 0) lines.push("    if (vm != null) {", ...bindings, "    }");
        behaviours.push(lines.join("\n"));
        for (const event of def.events) {
          const known = properties.get(event);
          if (!known) properties.set(event, { name: event, kind: "trigger", direction: "out" });
          else if (known.kind !== "trigger") warnings.push(`${def.name}'s event "${event}" has the name of a ${known.kind} property`);
        }
      }
    }
  }

  if (!camera) {
    warnings.push("No camera in the scene: using a default view");
    const eye = new Vector3(6, 5, 9);
    const rotation = new Euler().setFromRotationMatrix(new Matrix4().lookAt(eye, new Vector3(0, 1, 0), new Vector3(0, 1, 0)), "XYZ");
    entities.push({
      name: "Default Camera", parent: -1,
      t: [...eye.toArray(), ...[rotation.x, rotation.y, rotation.z].map(MathUtils.radToDeg), 1, 1, 1].map(round),
    });
    camera = { entity: entities.length - 1, focalLength: 33, aperture: DEFAULT_LENS.aperture, near: 0.1, far: 200 };
  }

  // The runtime's JSON reader widens bytes to characters, so keep it ASCII.
  sceneJsons.push(JSON.stringify({
    name: sceneNames[sceneIndex], background: scene.settings.background, ambient: scene.settings.ambient,
    entities, camera, lights, draws,
  }).replace(/[^\x00-\x7f]/g, "?"));
  creators.push([
    // A parameter nothing reads is a lint warning in every build.
    behaviours.some((b) => b.includes("vm != null"))
      ? `function create${sceneIndex}(scene: Scene, vm: ViewModel?, out: Array<Behaviour>): void {`
      : `function create${sceneIndex}(scene: Scene, out: Array<Behaviour>): void {`,
    ...behaviours,
    "}",
  ].join("\n"));
  stats.draws += draws.length;
  stats.lights += lights.length;
  stats.behaviours += behaviours.length;
  allWarnings.push(...warnings.map((w) => (scenes.length > 1 ? `${input.name}: ${w}` : w)));
  }

  const warnings = allWarnings;
  const { width, height } = project.manifest.render;
  const name = options.name ?? riveName(project.manifest.name);
  await writeIfChanged(join(outDir, "rive.yaml"), [
    `name: ${name}`, "main: main", "scripting: wasm",
    "logs:", "  file: build/rive.log", "  problems: build/problems.log", "",
  ].join("\n"));

  // The artboard is declared rather than left for Rive to generate, for the
  // sake of its state machine: the entry state gives the scene keyboard
  // focus. Rive's own player focuses a file on opening it, a runtime
  // embedded in a page or an app does not, and without focus no key event
  // reaches a script.
  // With markup in the project, data files and images are embedded only
  // when declared. Each goes by its file name without the extension.
  if (scenes.length > 100) throw new Error("A riv holds at most 100 scenes");
  const assetLines = [
    ...scenes.map((_, i) => `<BlobAsset file="scenes/scene${i}.json" name="scene${i}" id="0:${100 + i}"/>`),
    ...[...meshFiles.keys()].map((guid, i) => `<BlobAsset file="meshes/${guid}.glb" name="${guid}" id="0:${200 + i}"/>`),
    ...[...textures].map(([file, image], i) =>
      `<ImageAsset file="textures/${file}.${image.extension}" name="${file}" id="0:${5000 + i}"/>`),
  ].map((line) => `    ${line}`).join("\n");
  // The view model is the riv's surface to the app around it: the fields
  // scenes expose, the events their scripts emit, and the current scene.
  const VM_TAGS = { number: "Number", boolean: "Boolean", string: "String", color: "Color", trigger: "Trigger" };
  const propertyLines: string[] = [];
  const valueLines: string[] = [];
  for (const [i, property] of [...properties.values()].entries()) {
    const tag = VM_TAGS[property.kind];
    const id = `0:${9010 + i}`;
    propertyLines.push(`        <ViewModelProperty${tag} name="${xml(property.name)}" id="${id}"/>`);
    const value = Array.isArray(property.value) ? `FF${property.value.slice(0, 3).map(hex).join("")}` : property.value;
    valueLines.push(value === undefined
      ? `            <ViewModelInstance${tag} viewModelPropertyId="${id}"/>`
      : `            <ViewModelInstance${tag} propertyValue="${xml(String(value))}" viewModelPropertyId="${id}"/>`);
  }
  await writeIfChanged(join(outDir, "scene.rml"), `<Rive version="1" kind="fragment">
    <Artboard defaultStateMachineId="0:7" viewModelId="0:9000" width="${width}" height="${height}" styleId="0:5" name="main" id="0:2">
        <LayoutComponentStyle name="Artboard Style" id="0:5"/>
        <LayoutComponent width="${width}" height="${height}" styleId="0:11" name="Root" id="0:10">
            <LayoutComponentStyle layoutWidthScaleType="fill" layoutHeightScaleType="fill"
                widthUnitsValue="auto" heightUnitsValue="auto" name="Style" id="0:11"/>
            <ScriptedLayout scriptAssetId="0:80" name="Scene" id="0:12">
                <FocusData/>
            </ScriptedLayout>
        </LayoutComponent>
        <StateMachine name="Scene" id="0:7">
            <StateMachineLayer name="Main" id="0:8">
                <AnyState x="0" y="-100" id="0:60"/>
                <ExitState x="400" y="-100" id="0:61"/>
                <EntryState x="0" y="0" id="0:62">
                    <StateTransition stateToId="0:70"/>
                </EntryState>
                <AnimationState x="200" y="0" stateName="Run" id="0:70">
                    <FocusActionTarget targetId="0:12"/>
                </AnimationState>
            </StateMachineLayer>
        </StateMachine>
    </Artboard>

    <ScriptAsset file="main.as" name="main" id="0:80"/>
${assetLines}

    <ViewModel defaultInstanceId="0:9001" name="Scene" id="0:9000">
${propertyLines.join("\n")}
        <ViewModelInstance exports="true" name="Default" id="0:9001">
${valueLines.join("\n")}
        </ViewModelInstance>
    </ViewModel>
</Rive>
`);

  for (const file of RUNTIME_FILES) {
    await writeIfChanged(join(outDir, file), await readFile(join(RUNTIME_DIR, file)));
  }
  await writeIfChanged(join(outDir, "standard.wgsl"), prelude + "\n" + (await readFile(join(RUNTIME_DIR, "standard.wgsl"), "utf8")));
  for (const [guid, file] of shaderFiles) {
    await writeIfChanged(join(outDir, "shaders", `${guid}.wgsl`), prelude + "\n" + (await readFile(file, "utf8")));
  }
  await prune(join(outDir, "shaders"), new Set([...shaderFiles.keys()].map((g) => `${g}.wgsl`)));
  for (const [guid, file] of meshFiles) {
    await writeIfChanged(join(outDir, "meshes", `${guid}.glb`), await readFile(file));
  }
  await prune(join(outDir, "meshes"), new Set([...meshFiles.keys()].map((g) => `${g}.glb`)));

  const textureFiles = new Set<string>();
  for (const [name, image] of textures) {
    textureFiles.add(`${name}.${image.extension}`);
    await writeIfChanged(join(outDir, "textures", `${name}.${image.extension}`), image.bytes);
  }
  await prune(join(outDir, "textures"), textureFiles);

  // Component scripts import the engine as "rive3d"; in the built project
  // it is the module two folders up.
  const scripts = [...scriptFiles.values()];
  for (const [i, script] of scripts.entries()) {
    const source = (await readFile(script.file, "utf8")).replace(/(from\s+)["']rive3d["']/g, '$1"../engine"');
    await writeIfChanged(join(outDir, "components", `c${i}.as`), source);
  }
  await prune(join(outDir, "components"), new Set(scripts.map((_, i) => `c${i}.as`)));

  const classes = [...bindingClasses.values()];
  const generated = [...classes, ...creators].join("\n");
  const used = (word: string) => new RegExp(`\\b${word}\\b`).test(generated);
  await writeIfChanged(join(outDir, "behaviours.as"), [
    "// Generated by @rive3d/compiler. Do not edit.",
    ...(used("Vector") ? ['import { Vector } from "rive/vector";'] : []),
    ...(used("Color") ? ['import { Color } from "rive/color";'] : []),
    // `createBehaviours` takes the view model whether or not a scene binds to it.
    `import { ${["ViewModel", ...["PropertyNumber", "PropertyBoolean", "PropertyString", "PropertyColor", "PropertyTrigger"].filter(used)].join(", ")} } from "rive/data";`,
    `import { Behaviour, ${used("Binding") ? "Binding, " : ""}Scene } from "./engine";`,
    ...scripts.map((script, i) => `import { ${script.className} as C${i} } from "./components/c${i}";`),
    "",
    ...classes.flatMap((c) => [c, ""]),
    ...creators.flatMap((c) => [c, ""]),
    "/// The behaviours of one scene, with the fields it exposes bound to the view model.",
    "export function createBehaviours(index: i32, scene: Scene, vm: ViewModel?): Array<Behaviour> {",
    "    let out = new Array<Behaviour>();",
    "    scene.hosted = vm != null;",
    ...scenes.map((_, i) =>
      `    if (index == ${i}) {\n        create${i}(scene, ${creators[i].includes("vm: ViewModel?") ? "vm, " : ""}out);\n    }`),
    "    return out;",
    "}",
    "",
  ].join("\n"));

  for (const [i, json] of sceneJsons.entries()) {
    await writeIfChanged(join(outDir, "scenes", `scene${i}.json`), json as string);
  }
  await prune(join(outDir, "scenes"), new Set(scenes.map((_, i) => `scene${i}.json`)));
  await rm(join(outDir, "scene.json"), { force: true });

  // Asset names are generated into a module as literals instead of
  // travelling in scene.json: Rive embeds assets that scripts refer to, and
  // its build can check a literal name.
  const cases = (names: string[], call: string) =>
    names.map((n, i) => `    if (index == ${i}) {\n        return context.${call}("${n}");\n    }`).join("\n");
  await writeIfChanged(join(outDir, "assets.as"), [
    "// Generated by @rive3d/compiler. Do not edit.",
    'import { Context } from "rive/host";',
    'import { BlobAsset } from "rive/blob_asset";',
    'import { GPUShaderModule } from "rive/gpu";',
    'import { Image } from "rive/image";',
    "",
    `export const SCENE_COUNT: i32 = ${scenes.length};`,
    `export const MESH_COUNT: i32 = ${meshFiles.size};`,
    `export const TEXTURE_COUNT: i32 = ${textures.size};`,
    "",
    "export function sceneName(index: i32): string {",
    ...sceneNames.map((n, i) => `    if (index == ${i}) {\n        return "${n}";\n    }`),
    '    return "";',
    "}",
    "",
    "export function sceneBlob(context: Context, index: i32): BlobAsset? {",
    cases(scenes.map((_, i) => `scene${i}`), "blob"),
    "    return null;",
    "}",
    "",
    "/// The texture of each glTF material of a mesh, or -1 where it has none.",
    "export function meshTexture(mesh: i32, material: i32): i32 {",
    ...meshTextures.flatMap((row, m) => row.map((t, i) => ({ m, i, t })).filter((e) => e.t >= 0)
      .map((e) => `    if (mesh == ${e.m} && material == ${e.i}) {\n        return ${e.t};\n    }`)),
    "    return -1;",
    "}",
    "",
    "export function meshBlob(context: Context, index: i32): BlobAsset? {",
    // A blob goes by its bare file name, whatever folder it is in.
    cases([...meshFiles.keys()], "blob"),
    "    return null;",
    "}",
    "",
    "export function surfaceShader(context: Context, index: i32): GPUShaderModule? {",
    cases(["standard", ...[...shaderFiles.keys()].map((g) => `shaders/${g}`)], "shader"),
    "    return null;",
    "}",
    "",
    "export function textureImage(context: Context, index: i32): Image? {",
    cases([...textures.keys()], "image"),
    "    return null;",
    "}",
    "",
  ].join("\n"));

  return {
    outDir, warnings, properties: [...properties.values()], scripts: scripts.map((s) => s.file),
    stats: {
      scenes: scenes.length, draws: stats.draws, meshes: meshFiles.size, shaders: shaderFiles.size + 1,
      lights: stats.lights, behaviours: stats.behaviours, textures: textures.size,
    },
  };
}
