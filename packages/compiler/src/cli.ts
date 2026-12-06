// pnpm compile <project-dir> [--scene <ref>] [--out <dir>]
// Compiles one scene to a Rive project and prints where it went.
import { join, resolve } from "node:path";
import { SceneDoc } from "@rive3d/core";
import { loadProject, readJson, resolveAssetRef } from "@rive3d/core/project";
import { compileScene } from "./index.ts";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args.splice(at, 2)[1] : undefined;
};
const sceneRef = flag("--scene");
const out = flag("--out");
const projectDir = resolve(args[0] ?? ".");

const project = await loadProject(projectDir);
for (const problem of project.problems) console.warn("warning:", problem);
const sceneAsset = resolveAssetRef(project, sceneRef ?? project.manifest.mainScene);
if (!sceneAsset || sceneAsset.type !== "scene") {
  console.error(`No scene to compile (${sceneRef ?? project.manifest.mainScene ?? "no mainScene"})`);
  process.exit(1);
}
const scene = await readJson(sceneAsset.file, SceneDoc);
const result = await compileScene(project, scene, out ? resolve(out) : join(project.dir, ".rive3d", "build"));
for (const warning of result.warnings) console.warn("warning:", warning);
console.log(`${sceneAsset.name}: ${JSON.stringify(result.stats)}\n${result.outDir}`);
