// Scene document + packages -> a Rive project directory that `rive` builds
// into a .riv. Only what the scene refers to is written.
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Euler, MathUtils, Matrix4, Vector3 } from "three";
import {
  CAMERA, CAMERA_CONTROL, DEFAULT_LENS, LIGHT, LensDoc, MESH_RENDERER, MaterialDoc, PROPERTY_NAME, type Entity, type RiveOutline,
  type RiveProperty, SCENE_INPUTS, type SceneDoc, type ShaderInterface, actionRule, cameraOptics, canBind, conditionKind, expandScene,
  isSceneInput, materialStruct, packShaderProperties, resolvedProps, shaderInterface,
} from "@rive3d/core";
import { type Project, prefabSources, readJson, resolveAssetRef } from "@rive3d/core/project";

import { FILE_PREFIX, type HostProperty, SCRIPT_DIR, isOwnedFile, patchMarkup, patchYaml, sceneArtboardSize } from "./markup.ts";
import { riveOutline } from "./outline.ts";
import { type RmlElement, parseRml, serializeRml } from "./rml.ts";

export type { HostProperty } from "./markup.ts";
export { isOwnedFile, riveLink } from "./markup.ts";
export { riveOutline } from "./outline.ts";

/** The size of the scene's artboard in a scene.rml, or null when it cannot be told. */
export function markupArtboardSize(markup: string): { width: number; height: number } | null {
  try {
    return sceneArtboardSize(parseRml(markup));
  } catch {
    return null;
  }
}

/** The folder of a project that is its Rive project: what `rive push` and `rive pull` work on. */
export const riveFolder = (projectDir: string) => join(projectDir, "Rive");

/** Where a compile records the view model properties it added, beside scene.rml. Rive skips dot files. */
const OWNED_FILE = ".rive3d-owned.json";

/** The properties of a Rive folder's main view model that an earlier compile added. */
async function ownedProperties(dir: string): Promise<string[]> {
  if (!existsSync(join(dir, OWNED_FILE))) return [];
  try {
    const recorded = JSON.parse(await readFile(join(dir, OWNED_FILE), "utf8")).properties;
    return Array.isArray(recorded) ? recorded.filter((name) => typeof name === "string") : [];
  } catch {
    // Unreadable: every property counts as made in Rive, and none is taken out.
    return [];
  }
}

/** What a project's Rive folder holds, for the editor to show, or null when nothing was pulled or pushed yet. */
export async function readRiveOutline(projectDir: string): Promise<RiveOutline | null> {
  const dir = riveFolder(projectDir);
  if (!existsSync(join(dir, "scene.rml"))) return null;
  return riveOutline(parseRml(await readFile(join(dir, "scene.rml"), "utf8")), await ownedProperties(dir));
}

/** Files of a Rive project folder that are neither sources nor the compiler's to manage. */
const KEPT = new Set(["rive.yaml", "scene.rml", OWNED_FILE, "AGENTS.md", "CLAUDE.md", ".gitignore"]);

const RUNTIME_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../runtime/src");
const RUNTIME_FILES = ["main.as", "engine.as", "glb_loader.as"] as const;
const MAX_LIGHTS = 4;
/** The passes of `dof.wgsl`, in the order the runtime knows them by. */
const DOF_PASSES = ["prefilter", "blur", "combine"] as const;

/** The view model property that names the current scene and, when set, changes it. */
export const SCENE_PROPERTY = "scene";

export interface CompileResult {
  outDir: string;
  warnings: string[];
  /** What the host app can drive and listen to. */
  properties: HostProperty[];
  /** The source of each component script, in the order of `components/c<N>.as`. */
  scripts: string[];
  /**
   * Each surface shader as written: its guid, its path within its package,
   * and how many lines the prelude put ahead of its own first one.
   */
  shaders: Array<{ guid: string; path: string; offset: number }>;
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

/**
 * The source files of a Rive project folder, by their path in it. The build
 * output, logs and dot files are not sources; .libraries is what `rive pull`
 * downloads for a file that imports from a library.
 */
async function sourceFiles(dir: string, under = ""): Promise<string[]> {
  if (!existsSync(join(dir, under))) return [];
  const out: string[] = [];
  for (const entry of await readdir(join(dir, under), { withFileTypes: true })) {
    const path = under ? `${under}/${entry.name}` : entry.name;
    if (!under && (entry.name === "build" || KEPT.has(entry.name))) continue;
    if (entry.name.startsWith(".") && entry.name !== ".libraries") continue;
    if (/\.(log|riv|rev)$|~$/.test(entry.name)) continue;
    if (entry.isDirectory()) out.push(...(await sourceFiles(dir, path)));
    else out.push(path);
  }
  return out;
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
  /**
   * The project's Rive folder: the Rive project that is linked to a file in
   * the Rive editor. When it holds a scene.rml, that markup and the files
   * added in Rive are what the compile builds on, so the riv has the UI made
   * there. It may be `outDir` itself, which is how the folder is brought up
   * to date before a push.
   */
  source?: string;
}

export interface SceneInput {
  /** What scripts and the host call the scene. */
  name: string;
  doc: SceneDoc;
}


/** What an exposed field of each type is in the view model, and how the script's field is set from it. */
const EXPOSURES: Record<string, { kind: HostProperty["kind"]; getter: string; property: string; read: (p: string) => string } | undefined> = {
  number: { kind: "number", getter: "getNumber", property: "PropertyNumber", read: (p) => `<f32>${p}.value` },
  boolean: { kind: "boolean", getter: "getBoolean", property: "PropertyBoolean", read: (p) => `${p}.value` },
  select: { kind: "string", getter: "getString", property: "PropertyString", read: (p) => `${p}.value` },
  color: {
    kind: "color", getter: "getColor", property: "PropertyColor",
    read: (p) => `Vector.xyz(<f32>Color.red(${p}.value) / 255, <f32>Color.green(${p}.value) / 255, <f32>Color.blue(${p}.value) / 255)`,
  },
};
/** How a script gets a property of each kind that an action's cause or condition can be. */
const PROPERTIES: Record<string, { getter: string; property: string } | undefined> = {
  trigger: { getter: "getTrigger", property: "PropertyTrigger" },
  boolean: { getter: "getBoolean", property: "PropertyBoolean" },
  number: { getter: "getNumber", property: "PropertyNumber" },
  string: { getter: "getString", property: "PropertyString" },
  enum: { getter: "getEnum", property: "PropertyEnum" },
};
const COMPARISONS = { is: "==", isNot: "!=", below: "<", atMost: "<=", above: ">", atLeast: ">=" };

/**
 * Lines that get a property of the view model `vm` by its path and, when
 * it is there, run `body` with it as `name`. One of a nested view model is
 * reached one view model at a time.
 */
function reach(path: string[], getter: string, name: string, body: string[]): string[] {
  const out: string[] = [];
  let from = "vm";
  let pad = "        ";
  path.slice(0, -1).forEach((step, i) => {
    out.push(`${pad}let ${name}_${i} = ${from}.getViewModel(${asciiString(step)});`, `${pad}if (${name}_${i} != null) {`);
    from = `${name}_${i}.value`;
    pad += "    ";
  });
  out.push(`${pad}let ${name} = ${from}.${getter}(${asciiString(path[path.length - 1])});`, `${pad}if (${name} != null) {`, ...body.map((line) => `${pad}    ${line}`), `${pad}}`);
  for (let i = path.length - 1; i > 0; i--) out.push(`${"        " + "    ".repeat(i - 1)}}`);
  return out;
}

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
  const shaderPaths = new Map<string, string>(); // guid -> path within its package
  // Each shader's source and the properties it declares, read once.
  const shaderSources = new Map<string, { source: string; declared: ShaderInterface }>();
  const shaderSource = async (guid: string, file: string, name: string) => {
    let entry = shaderSources.get(guid);
    if (!entry) {
      const source = await readFile(file, "utf8");
      entry = { source, declared: shaderInterface(source) };
      shaderSources.set(guid, entry);
      for (const problem of entry.declared.problems) allWarnings.push(`${name}, line ${problem.line}: ${problem.message}`);
    }
    return entry;
  };
  // The prelude with the uniform struct of one shader's properties in place.
  const withPrelude = (source: string, declared: ShaderInterface["properties"]) =>
    prelude.replace("//#material", () => materialStruct(declared)) + "\n" + source;
  const scriptFiles = new Map<string, { file: string; className: string }>(); // component id -> script
  // Image name in the Rive project -> its bytes. The name is the file name
  // without its extension, which is how the runtime asks for it.
  const textures = new Map<string, EmbeddedImage>();
  const meshTextures: number[][] = [];
  const textureIndex = (name: string, image: () => EmbeddedImage): number => {
    if (!textures.has(name)) textures.set(name, image());
    return [...textures.keys()].indexOf(name);
  };
  // What the project's Rive folder already holds decides what an exposed
  // field is: a name that is a property made in Rive is bound to as it is,
  // any other becomes a property the compiler adds and keeps.
  const source = options.source ? resolve(options.source) : null;
  const inPlace = source === resolve(outDir);
  const base = source && existsSync(join(source, "scene.rml")) ? source : null;
  // The scene property is the compiler's whatever the record says.
  const previouslyOwned = base ? [...new Set([SCENE_PROPERTY, ...(await ownedProperties(base))])] : [];
  const baseMarkup: RmlElement | null = base ? parseRml(await readFile(join(base, "scene.rml"), "utf8")) : null;
  const madeInRive = new Map<string, RiveProperty>();
  const inRiveFile = new Map<string, RiveProperty>();
  if (baseMarkup) {
    for (const property of riveOutline(baseMarkup, previouslyOwned).properties) {
      if (!inRiveFile.has(property.path)) inRiveFile.set(property.path, property);
      if (property.origin === "rive" && !madeInRive.has(property.path)) madeInRive.set(property.path, property);
    }
  }
  /** Conditions on properties the Rive file lacks, to check once every scene has said what it adds. */
  const unchecked: Array<{ where: string; subject: string; kind: string }> = [];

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
  let camera: {
    entity: number; focalLength: number; aperture: number; focusDistance: number; depthOfField: number; near: number; far: number;
  } | null = null;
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
        const cameraInstance = entity.components.find((c) => c.type === CAMERA);
        const cameraProps = cameraInstance ? resolvedProps(project.components.get(CAMERA), cameraInstance) : {};
        if (typeof props.focusDistance !== "number") props.focusDistance = Number(cameraProps.focusDistance ?? 5);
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
        // The values of the shader's properties, as the floats of its uniform.
        let shaderProps: number[] = [];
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
              shaderPaths.set(shaderAsset.guid, shaderAsset.path);
              shader = [...shaderFiles.keys()].indexOf(shaderAsset.guid) + 1;
              const { declared } = await shaderSource(shaderAsset.guid, shaderAsset.file, shaderAsset.name);
              shaderProps = packShaderProperties(declared, material.props);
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
        draws.push({ entity: index, mesh: [...meshFiles.keys()].indexOf(mesh.guid), color, shader, texture, ...(shaderProps.length > 0 ? { props: shaderProps } : {}) });
      } else if (instance.type === CAMERA) {
        const isMain = props.main === true;
        if (!camera || (isMain && !cameraIsMain)) {
          const optics = (await opticsOf(entity))!;
          camera = {
            entity: index,
            focalLength: round(optics.focalLength),
            aperture: round(optics.aperture),
            focusDistance: Number(props.focusDistance),
            // The runtime's JSON reader has numbers, not booleans.
            depthOfField: props.depthOfField === false ? 0 : 1,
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
        const inputs: string[] = [];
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

          const where = `${entity.name}: ${def.name}'s ${field.label ?? field.key}`;

          // An action runs as any of its causes happens, if its conditions
          // hold then. What runs it is an object the causes share; with
          // conditions, one of a class of its own that checks them first.
          if (field.type === "trigger") {
            const rule = actionRule(instance, field.key);
            if (rule.when.length === 0) {
              if (rule.onlyIf.length > 0) warnings.push(`${where} has conditions but nothing that causes it, so it never runs`);
              continue;
            }
            const base = `A${typeIndex}_${field.key}`;
            if (!bindingClasses.has(base)) {
              bindingClasses.set(base, [
                `class ${base} {`,
                `    b: C${typeIndex};`,
                "",
                `    constructor(b: C${typeIndex}) {`,
                "        this.b = b;",
                "    }",
                "",
                "    run(): void {",
                `        this.b.${field.key}();`,
                "    }",
                "}",
              ].join("\n"));
            }
            const action = `${name}_${field.key}`;
            let actionClass = base;
            const fields: string[] = [];
            const checks: string[] = [];
            for (const condition of rule.onlyIf) {
              const literal = typeof condition.value === "string" ? asciiString(condition.value) : String(condition.value);
              const test = (left: string) => `${left} ${COMPARISONS[condition.op]} ${literal}`;
              if (isSceneInput(condition.subject)) {
                const input = SCENE_INPUTS.find((i) => i.id === condition.subject);
                if (!input || !("key" in input) || typeof condition.value !== "boolean") {
                  warnings.push(`${where} has a condition on "${condition.subject}", which is nothing that can be checked, so it is left out`);
                  continue;
                }
                checks.push(`        if (!(${test(`this.b.scene.input.isDown(Key.${input.key})`)})) {`, "            ok = false;", "        }");
                continue;
              }
              const known = inRiveFile.get(condition.subject);
              const kind = known?.kind ?? conditionKind(condition.value);
              const access = PROPERTIES[kind];
              const fits = kind === conditionKind(condition.value) || (kind === "enum" && typeof condition.value === "string");
              if (!access || kind === "trigger" || !fits) {
                warnings.push(`${where} has a condition on "${condition.subject}", which is a ${kind} in the Rive file and cannot be compared with ${literal}, so it is left out`);
                continue;
              }
              if (!known) unchecked.push({ where, subject: condition.subject, kind });
              const c = `c${fields.length}`;
              fields.push(`    ${c}: ${access.property}? = null;`);
              // A property that is not there holds nothing, so the action does not run.
              checks.push(
                `        let ${c} = this.${c};`,
                `        if (${c} != null) {`,
                `            if (!(${test(`${c}.value`)})) {`,
                "                ok = false;",
                "            }",
                "        } else {",
                "            ok = false;",
                "        }",
              );
              bindings.push(...reach(condition.subject.split("/"), access.getter, `q${behaviours.length}_${bindings.length}`, [`${action}.${c} = q${behaviours.length}_${bindings.length};`]));
            }
            if (checks.length > 0) {
              actionClass = `${base}_${sceneIndex}_${behaviours.length}`;
              bindingClasses.set(actionClass, [
                `class ${actionClass} extends ${base} {`,
                ...fields,
                "",
                `    constructor(b: C${typeIndex}) {`,
                "        super(b);",
                "    }",
                "",
                "    override run(): void {",
                "        let ok = true;",
                ...checks,
                "        if (ok) {",
                `            this.b.${field.key}();`,
                "        }",
                "    }",
                "}",
              ].join("\n"));
            }
            lines.push(`    let ${action} = new ${actionClass}(${name});`);

            for (const cause of new Set(rule.when)) {
              // Input to the scene gets a behaviour of its own that hears it.
              if (isSceneInput(cause)) {
                const input = SCENE_INPUTS.find((i) => i.id === cause);
                if (!input) {
                  warnings.push(`${where} is set to "${cause}", which is not something that can cause it`);
                  continue;
                }
                const className = `I${typeIndex}_${field.key}_${input.id.replace(/\W+/g, "")}`;
                if (!bindingClasses.has(className)) {
                  bindingClasses.set(className, [
                    `class ${className} extends Behaviour {`,
                    `    a: ${base};`,
                    "",
                    `    constructor(a: ${base}) {`,
                    "        super();", "        this.a = a;",
                    "    }",
                    "",
                    ...("key" in input ? [
                      "    override onKey(key: i32, down: bool): void {",
                      `        if (down && key == Key.${input.key}) {`,
                      "            this.a.run();",
                      "        }",
                      "    }",
                    ] : [
                      "    override onPointerDown(x: f32, y: f32): void {",
                      "        this.a.run();",
                      "    }",
                    ]),
                    "}",
                  ].join("\n"));
                }
                inputs.push(`new ${className}(${action})`);
                continue;
              }
              // A property made in Rive is listened to as it is. Any other
              // name is a trigger the compiler adds, for the app to fire.
              const existing = madeInRive.get(cause);
              const kind = existing?.kind ?? "trigger";
              if (existing && !canBind("trigger", existing.kind)) {
                warnings.push(`${where} is set to happen with "${cause}", which is a ${existing.kind} in the Rive file and cannot cause it`);
                continue;
              }
              if (!existing) {
                if (cause.includes("/")) {
                  warnings.push(`${where} is set to happen with "${cause}", which is not in the Rive file`);
                  continue;
                }
                if (!PROPERTY_NAME.test(cause) || cause === SCENE_PROPERTY) {
                  warnings.push(`${where} is set to happen with "${cause}", which is not a name a property can have`);
                  continue;
                }
                const known = properties.get(cause);
                if (known && (known.kind !== "trigger" || known.direction !== "in")) {
                  warnings.push(`${where} is set to happen with "${cause}", which is already a ${known.kind} property of another kind`);
                  continue;
                }
                if (!known) properties.set(cause, { name: cause, kind: "trigger", direction: "in" });
              }
              const access = PROPERTIES[kind]!;
              const className = `X${typeIndex}_${field.key}_${kind}`;
              if (!bindingClasses.has(className)) {
                bindingClasses.set(className, [
                  `class ${className} extends Binding {`,
                  `    a: ${base};`,
                  `    p: ${access.property};`,
                  "",
                  `    constructor(a: ${base}, p: ${access.property}) {`,
                  "        super();", "        this.a = a;", "        this.p = p;",
                  "    }",
                  "",
                  `    static changed(self: ${className}): void {`,
                  // A boolean causes it by turning true.
                  ...(kind === "boolean" ? ["        if (self.p.value) {", "            self.a.run();", "        }"] : ["        self.a.run();"]),
                  "    }",
                  "",
                  "    override attach(): void {",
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
              bindings.push(...reach(existing ? cause.split("/") : [cause], access.getter, p, [`scene.bindings.push(new ${className}(${action}, ${p}));`]));
            }
            continue;
          }

          const property = instance.exposed?.[field.key];
          const exposure = EXPOSURES[field.type];
          if (property === undefined) continue;
          if (!exposure) {
            warnings.push(`${where} cannot be exposed: the host has no value of that kind`);
            continue;
          }
          // A property made in Rive is bound to and otherwise left alone:
          // its kind and its starting value are the Rive file's.
          const existing = madeInRive.get(property);
          let bound: { getter: string; property: string } = exposure;
          let suffix = "";
          if (existing) {
            if (!canBind(field.type, existing.kind)) {
              warnings.push(`${where} is connected to "${property}", which is a ${existing.kind} in the Rive file and cannot drive it`);
              continue;
            }
            if (existing.kind !== exposure.kind) {
              bound = PROPERTIES[existing.kind]!;
              suffix = `_${existing.kind}`;
            }
          } else {
            if (property.includes("/")) {
              warnings.push(`${where} is connected to "${property}", which is not in the Rive file`);
              continue;
            }
            if (!PROPERTY_NAME.test(property) || property === SCENE_PROPERTY) {
              warnings.push(`${where} is exposed as "${property}", which is not a name a property can have`);
              continue;
            }
            if (literal === null) {
              warnings.push(`${where} is exposed but has no value to start with`);
              continue;
            }
            const known = properties.get(property);
            if (known && (known.kind !== exposure.kind || known.direction !== "in")) {
              warnings.push(`${where} is exposed as "${property}", which is already a ${known.kind} property of another kind`);
              continue;
            }
            if (!known) properties.set(property, { name: property, kind: exposure.kind, value: props[field.key] as HostProperty["value"], direction: "in" });
          }
          const className = `X${typeIndex}_${field.key}${suffix}`;
          if (!bindingClasses.has(className)) {
            bindingClasses.set(className, [
              `class ${className} extends Binding {`,
              `    b: C${typeIndex};`,
              `    p: ${bound.property};`,
              "",
              `    constructor(b: C${typeIndex}, p: ${bound.property}) {`,
              "        super();", "        this.b = b;", "        this.p = p;",
              "    }",
              "",
              `    static changed(self: ${className}): void {`,
              `        self.b.${field.key} = ${exposure.read("self.p")};`,
              "    }",
              "",
              "    override attach(): void {",
              // The host may have set the value before this scene loaded.
              `        ${className}.changed(this);`,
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
          bindings.push(...reach(existing ? property.split("/") : [property], bound.getter, p, [`scene.bindings.push(new ${className}(${name}, ${p}));`]));
        }
        lines.push(`    ${name}.entity = scene.entities[${index}];`, `    ${name}.scene = scene;`, `    out.push(${name});`);
        for (const [i, input] of inputs.entries()) {
          lines.push(`    let ${name}_i${i} = ${input};`, `    ${name}_i${i}.entity = ${name}.entity;`, `    ${name}_i${i}.scene = scene;`, `    out.push(${name}_i${i});`);
        }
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
    camera = { entity: entities.length - 1, focalLength: 33, aperture: DEFAULT_LENS.aperture, focusDistance: 10, depthOfField: 0, near: 0.1, far: 200 };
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
  for (const { where, subject, kind } of unchecked) {
    const added = properties.get(subject);
    if (!added) warnings.push(`${where} has a condition on "${subject}", which is not in the Rive file, so it never runs`);
    else if (added.kind !== kind) warnings.push(`${where} has a condition on "${subject}", which is a ${added.kind}, so it never runs`);
  }
  const { width, height } = project.manifest.render;
  if (scenes.length > 100) throw new Error("A riv holds at most 100 scenes");

  /** Every file of the Rive project this compile writes, by its path in it. */
  const written = new Set<string>();
  const put = async (path: string, content: Buffer | string) => {
    written.add(path);
    await writeIfChanged(join(outDir, path), content);
  };

  for (const file of RUNTIME_FILES) await put(`${SCRIPT_DIR}/${file}`, await readFile(join(RUNTIME_DIR, file)));
  await put(`${FILE_PREFIX}standard.wgsl`, withPrelude(await readFile(join(RUNTIME_DIR, "standard.wgsl"), "utf8"), []));
  // Each pass of the depth of field is a shader of its own, with what the
  // file holds ahead of the first pass in front.
  const [dofShared, ...dofPasses] = (await readFile(join(RUNTIME_DIR, "dof.wgsl"), "utf8")).split(/^\/\/#pass (\w+)\n/m);
  for (const name of DOF_PASSES) await put(`${FILE_PREFIX}dof_${name}.wgsl`, dofShared + dofPasses[dofPasses.indexOf(name) + 1]);
  const writtenShaders: CompileResult["shaders"] = [];
  for (const [guid, file] of shaderFiles) {
    const { source, declared } = await shaderSource(guid, file, guid);
    const text = withPrelude(source, declared.properties);
    writtenShaders.push({ guid, path: shaderPaths.get(guid) ?? guid, offset: text.slice(0, text.length - source.length).split("\n").length - 1 });
    await put(`${FILE_PREFIX}shader_${guid}.wgsl`, text);
  }
  // Data files and images are embedded only when the markup declares them,
  // each under its file name without the extension. They sit at the top of
  // the project as .bin, which is where and how `rive pull` writes them.
  const assets: Array<{ tag: "BlobAsset" | "ImageAsset"; file: string; name: string }> = [];
  for (const [i, json] of sceneJsons.entries()) {
    assets.push({ tag: "BlobAsset", file: `${FILE_PREFIX}scene${i}.bin`, name: `${FILE_PREFIX}scene${i}` });
    await put(`${FILE_PREFIX}scene${i}.bin`, json as string);
  }
  for (const [guid, file] of meshFiles) {
    assets.push({ tag: "BlobAsset", file: `${FILE_PREFIX}mesh_${guid}.bin`, name: `${FILE_PREFIX}mesh_${guid}` });
    await put(`${FILE_PREFIX}mesh_${guid}.bin`, await readFile(file));
  }
  for (const [name, image] of textures) {
    assets.push({ tag: "ImageAsset", file: `${FILE_PREFIX}${name}.${image.extension}`, name: `${FILE_PREFIX}${name}` });
    await put(`${FILE_PREFIX}${name}.${image.extension}`, image.bytes);
  }

  // Component scripts import the engine as "rive3d"; in the built project
  // it is the module one folder up.
  const scripts = [...scriptFiles.values()];
  for (const [i, script] of scripts.entries()) {
    const text = (await readFile(script.file, "utf8")).replace(/(from\s+)["']rive3d["']/g, '$1"../engine"');
    await put(`${SCRIPT_DIR}/components/c${i}.as`, text);
  }

  const classes = [...bindingClasses.values()];
  const generated = [...classes, ...creators].join("\n");
  const used = (word: string) => new RegExp(`\\b${word}\\b`).test(generated);
  await put(`${SCRIPT_DIR}/behaviours.as`, [
    "// Generated by @rive3d/compiler. Do not edit.",
    ...(used("Vector") ? ['import { Vector } from "rive/vector";'] : []),
    ...(used("Color") ? ['import { Color } from "rive/color";'] : []),
    // `createBehaviours` takes the view model whether or not a scene binds to it.
    `import { ${["ViewModel", ...["PropertyNumber", "PropertyBoolean", "PropertyString", "PropertyColor", "PropertyTrigger", "PropertyEnum"].filter(used)].join(", ")} } from "rive/data";`,
    `import { Behaviour, ${used("Binding") ? "Binding, " : ""}${used("Key") ? "Key, " : ""}Scene } from "./engine";`,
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

  // Asset names are generated into a module as literals instead of
  // travelling in scene.json: Rive embeds assets that scripts refer to, and
  // its build can check a literal name.
  const cases = (names: string[], call: string) =>
    names.map((n, i) => `    if (index == ${i}) {\n        return context.${call}("${n}");\n    }`).join("\n");
  await put(`${SCRIPT_DIR}/assets.as`, [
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
    cases(scenes.map((_, i) => `${FILE_PREFIX}scene${i}`), "blob"),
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
    cases([...meshFiles.keys()].map((g) => `${FILE_PREFIX}mesh_${g}`), "blob"),
    "    return null;",
    "}",
    "",
    "export function surfaceShader(context: Context, index: i32): GPUShaderModule? {",
    cases(["standard", ...[...shaderFiles.keys()].map((g) => `shader_${g}`)].map((n) => FILE_PREFIX + n), "shader"),
    "    return null;",
    "}",
    "",
    "/// A pass of the depth of field: 0 prefilter, 1 blur, 2 combine.",
    "export function dofShader(context: Context, index: i32): GPUShaderModule? {",
    cases(DOF_PASSES.map((n) => `${FILE_PREFIX}dof_${n}`), "shader"),
    "    return null;",
    "}",
    "",
    "export function textureImage(context: Context, index: i32): Image? {",
    cases([...textures.keys()].map((n) => FILE_PREFIX + n), "image"),
    "    return null;",
    "}",
    "",
  ].join("\n"));

  // What was added in Rive comes along: its fonts, images and scripts.
  if (base && !inPlace) {
    for (const path of await sourceFiles(base)) {
      if (!isOwnedFile(path)) await put(path, await readFile(join(base, path)));
    }
  }

  const markup = patchMarkup(baseMarkup, {
    width, height, properties: [...properties.values()], assets, written, previouslyOwned,
  });
  warnings.push(...markup.warnings);
  await writeIfChanged(join(outDir, "scene.rml"), serializeRml(markup.root));
  await writeIfChanged(join(outDir, OWNED_FILE), JSON.stringify({ properties: markup.owned }, null, 2) + "\n");
  const yaml = source && existsSync(join(source, "rive.yaml")) ? await readFile(join(source, "rive.yaml"), "utf8") : null;
  await writeIfChanged(join(outDir, "rive.yaml"), patchYaml(yaml, {
    name: options.name, fallbackName: riveName(project.manifest.name), keepLink: inPlace,
  }));

  // The CLI's build output and logs stay out of source control, as in a project `rive create` makes.
  if (inPlace && !existsSync(join(outDir, ".gitignore"))) await writeFile(join(outDir, ".gitignore"), "build/\n");

  // What an earlier compile wrote and this one did not. In the Rive folder
  // only the compiler's own files go; anywhere else the folder is all its.
  for (const path of await sourceFiles(outDir)) {
    if (written.has(path) || (inPlace && !isOwnedFile(path))) continue;
    await rm(join(outDir, path), { force: true });
    for (let dir = dirname(path); dir !== "."; dir = dirname(dir)) {
      try {
        await rmdir(join(outDir, dir));
      } catch {
        break; // Not empty.
      }
    }
  }

  return {
    outDir, warnings, properties: [...properties.values()], scripts: scripts.map((s) => s.file), shaders: writtenShaders,
    stats: {
      scenes: scenes.length, draws: stats.draws, meshes: meshFiles.size, shaders: shaderFiles.size + 1,
      lights: stats.lights, behaviours: stats.behaviours, textures: textures.size,
    },
  };
}
