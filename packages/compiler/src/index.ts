// Scene document + packages -> a Rive project directory that `rive` builds
// into a .riv. Only what the scene refers to is written.
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Euler, MathUtils, Matrix4, Vector3 } from "three";
import {
  CAMERA, LIGHT, MESH_RENDERER, MaterialDoc, type Entity, type SceneDoc, componentOf, fovFromLens,
  resolvedProps,
} from "@rive3d/core";
import { type Project, readJson, resolveAssetRef } from "@rive3d/core/project";

const RUNTIME_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../runtime/src");
const RUNTIME_FILES = ["main.as", "engine.as", "glb_loader.as"] as const;
const MAX_LIGHTS = 4;

export interface CompileResult {
  outDir: string;
  warnings: string[];
  stats: { draws: number; meshes: number; shaders: number; lights: number; behaviours: number };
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

export async function compileScene(project: Project, scene: SceneDoc, outDir: string): Promise<CompileResult> {
  const warnings: string[] = [];
  const prelude = await readFile(join(RUNTIME_DIR, "prelude.wgsl"), "utf8");
  const live = liveEntities(scene);
  const indexOf = new Map(live.map((e, i) => [e.id, i]));

  // Insertion order is the index the runtime knows each one by. Shader 0 is
  // the standard surface.
  const meshFiles = new Map<string, string>(); // guid -> source file
  const shaderFiles = new Map<string, string>(); // guid -> source file
  const scriptFiles = new Map<string, { file: string; className: string }>(); // component id -> script
  const entities: unknown[] = [];
  const draws: unknown[] = [];
  const lights: unknown[] = [];
  const behaviours: string[] = [];
  let camera: { entity: number; fov: number; near: number; far: number } | null = null;
  let cameraIsMain = false;

  for (const [index, entity] of live.entries()) {
    const { position, rotation, scale } = entity.transform;
    entities.push({
      name: asciiString(entity.name).slice(1, -1),
      parent: entity.parent ? (indexOf.get(entity.parent) ?? -1) : -1,
      t: [...position, ...rotation, ...scale].map(round),
    });

    for (const instance of entity.components) {
      const def = project.components.get(instance.type);
      if (!def) {
        warnings.push(`${entity.name}: component ${instance.type} is not in any package of this project`);
        continue;
      }
      const props = resolvedProps(def, instance);

      if (instance.type === MESH_RENDERER) {
        const mesh = resolveAssetRef(project, props.mesh);
        if (!mesh || mesh.type !== "model") {
          if (props.mesh) warnings.push(`${entity.name}: mesh ${String(props.mesh)} not found`);
          continue;
        }
        let color = [1, 1, 1];
        let shader = 0;
        const materialAsset = resolveAssetRef(project, props.material);
        if (props.material && !materialAsset) warnings.push(`${entity.name}: material ${String(props.material)} not found`);
        if (materialAsset?.type === "material") {
          const material = await readJson(materialAsset.file, MaterialDoc);
          color = material.color;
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
        if (!meshFiles.has(mesh.guid)) meshFiles.set(mesh.guid, mesh.file);
        draws.push({ entity: index, mesh: [...meshFiles.keys()].indexOf(mesh.guid), color, shader });
      } else if (instance.type === CAMERA) {
        const isMain = props.main === true;
        if (!camera || (isMain && !cameraIsMain)) {
          camera = {
            entity: index,
            fov: round(MathUtils.degToRad(fovFromLens(Number(props.focalLength), Number(props.sensorHeight)))),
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
        for (const field of def.fields) {
          const literal = propLiteral(field.type, props[field.key]);
          if (literal !== null) lines.push(`    ${name}.${field.key} = ${literal};`);
        }
        lines.push(`    ${name}.entity = scene.entities[${index}];`, `    ${name}.scene = scene;`, `    out.push(${name});`);
        behaviours.push(lines.join("\n"));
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
    camera = { entity: entities.length - 1, fov: round(MathUtils.degToRad(40)), near: 0.1, far: 200 };
  }

  const { width, height } = project.manifest.render;
  const background = scene.settings.background;
  const hex = "#" + background.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, "0")).join("");
  const name = project.manifest.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "scene";
  await writeIfChanged(join(outDir, "rive.yaml"), [
    `name: ${name}`, "main: main", "scripting: wasm", "artboard:",
    `  width: ${width}`, `  height: ${height}`, `  background: "${hex}"`,
    "logs:", "  file: build/rive.log", "  problems: build/problems.log", "",
  ].join("\n"));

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

  // Component scripts import the engine as "rive3d"; in the built project
  // it is the module two folders up.
  const scripts = [...scriptFiles.values()];
  for (const [i, script] of scripts.entries()) {
    const source = (await readFile(script.file, "utf8")).replace(/(from\s+)["']rive3d["']/g, '$1"../engine"');
    await writeIfChanged(join(outDir, "components", `c${i}.as`), source);
  }
  await prune(join(outDir, "components"), new Set(scripts.map((_, i) => `c${i}.as`)));

  await writeIfChanged(join(outDir, "behaviours.as"), [
    "// Generated by @rive3d/compiler. Do not edit.",
    ...(behaviours.some((b) => b.includes("Vector.xyz(")) ? ['import { Vector } from "rive/vector";'] : []),
    'import { Behaviour, Scene } from "./engine";',
    ...scripts.map((script, i) => `import { ${script.className} as C${i} } from "./components/c${i}";`),
    "",
    "export function createBehaviours(scene: Scene): Array<Behaviour> {",
    "    let out = new Array<Behaviour>();",
    ...behaviours,
    "    return out;",
    "}",
    "",
  ].join("\n"));

  // The runtime's JSON reader widens bytes to characters, so keep it ASCII.
  const sceneJson = JSON.stringify({
    background, ambient: scene.settings.ambient, entities, camera, lights, draws,
  }).replace(/[^\x00-\x7f]/g, "?");
  await writeIfChanged(join(outDir, "scene.json"), sceneJson);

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
    "",
    `export const MESH_COUNT: i32 = ${meshFiles.size};`,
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
  ].join("\n"));

  return {
    outDir, warnings,
    stats: {
      draws: draws.length, meshes: meshFiles.size, shaders: shaderFiles.size + 1, lights: lights.length,
      behaviours: behaviours.length,
    },
  };
}
