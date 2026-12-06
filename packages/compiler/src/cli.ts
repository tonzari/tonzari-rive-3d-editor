// pnpm compile <project-dir> [--scene <ref>] [--out <dir>] [--rive]
// Compiles the project's scenes, or just the one named, to a Rive project
// and prints where it went. What the project's Rive folder holds, the UI
// made in the Rive editor, is built in; --rive brings that folder itself up
// to date, as is done before a push.
import { join, resolve } from "node:path";
import { SceneDoc } from "@rive3d/core";
import { buildScenes, loadProject, readJson, resolveAssetRef } from "@rive3d/core/project";
import { compileScenes, riveFolder } from "./index.ts";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args.splice(at, 2)[1] : undefined;
};
const sceneRef = flag("--scene");
const out = flag("--out");
const intoRive = args.includes("--rive") && args.splice(args.indexOf("--rive"), 1).length > 0;
const projectDir = resolve(args[0] ?? ".");

const project = await loadProject(projectDir);
for (const problem of project.problems) console.warn("warning:", problem);
const named = sceneRef ? resolveAssetRef(project, sceneRef) : undefined;
const assets = sceneRef ? (named?.type === "scene" ? [named] : []) : buildScenes(project);
if (assets.length === 0) {
  console.error(sceneRef ? `No scene ${sceneRef}` : "The project lists no scenes to build");
  process.exit(1);
}
const scenes = [];
for (const asset of assets) scenes.push({ name: asset.name, doc: await readJson(asset.file, SceneDoc) });
const source = riveFolder(project.dir);
const result = await compileScenes(project, scenes, intoRive ? source : out ? resolve(out) : join(project.dir, ".rive3d", "build"), { source });
for (const warning of result.warnings) console.warn("warning:", warning);
console.log(`${assets.map((a) => a.name).join(", ")}: ${JSON.stringify(result.stats)}\n${result.outDir}`);
