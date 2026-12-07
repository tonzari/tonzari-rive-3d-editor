// The editor's local server. It owns what a browser cannot: the project's
// files, the compiler, and the headless Rive process that renders the riv
// view. HTTP serves the project and its assets; the WebSocket carries live
// scene edits one way and rendered frames the other.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { type WebSocket, WebSocketServer } from "ws";
import {
  type HostProperty, type SceneInput, compileScenes, isOwnedFile, markupArtboardSize, readRiveOutline, riveFolder, riveLink, riveName,
  type CompileResult,
} from "@rive3d/compiler";
import {
  ASSETS_DIR, AssetMeta, CAMERA, LIGHT, META_SUFFIX, LensDoc, MaterialDoc, PROJECT_FILE, PROJECT_PACKAGE, PrefabDoc,
  ProjectManifest, type RiveOutline, SceneDoc, type SceneConnections, assetTypeOf, expandScene, sceneConnections,
} from "@rive3d/core";
import { type Project, buildScenes, loadProject, prefabSources, readJson, resolveAssetRef, writeJson } from "@rive3d/core/project";
import { RiveSession } from "./rive.ts";
import { emptyTestPage, testPage } from "./testPage.ts";

const PORT = Number(process.env.PORT ?? 5311);

// The projects opened lately, newest first, kept outside any of them so the
// editor can offer them and start in the last one.
const RECENT_FILE = join(homedir(), ".rive3d", "recent.json");
interface RecentProject {
  dir: string;
  name: string;
}

async function recentProjects(): Promise<RecentProject[]> {
  try {
    const list: unknown = JSON.parse(await readFile(RECENT_FILE, "utf8"));
    if (!Array.isArray(list)) return [];
    return list.filter((p): p is RecentProject => typeof p?.dir === "string" && typeof p?.name === "string");
  } catch {
    return [];
  }
}

async function remember(dir: string, name: string): Promise<void> {
  try {
    const rest = (await recentProjects()).filter((p) => p.dir !== dir);
    await mkdir(dirname(RECENT_FILE), { recursive: true });
    await writeFile(RECENT_FILE, JSON.stringify([{ dir, name }, ...rest].slice(0, 12), null, 2) + "\n");
  } catch (error) {
    console.warn("warning: could not note the project as recent:", (error as Error).message);
  }
}

const isProject = (dir: string) => existsSync(join(dir, PROJECT_FILE));

// Where projects are kept unless someone says otherwise: a new one's folder
// is offered here, and the folder dialog starts here.
const PROJECTS_DIR = resolve(process.env.RIVE3D_PROJECTS ?? join(homedir(), "Projects", "rive-3d-projects"));

/** A project to start in when none was opened before: one from the projects folder, or a new one made there. */
async function defaultProject(): Promise<string> {
  await mkdir(PROJECTS_DIR, { recursive: true });
  const folders = (await readdir(PROJECTS_DIR, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory()).map((entry) => join(PROJECTS_DIR, entry.name)).sort();
  const found = folders.find(isProject);
  if (found) return found;
  const dir = join(PROJECTS_DIR, "my-project");
  await createProject(dir, "My Project");
  console.log(`rive3d server: made a first project in ${dir}`);
  return dir;
}

// A folder named on the command line or in RIVE3D_PROJECT wins. Otherwise
// the server starts where the editor last was, or in the projects folder.
const named = process.argv[2] ?? process.env.RIVE3D_PROJECT;
let projectDir = resolve(named ?? (await recentProjects()).find((p) => isProject(p.dir))?.dir ?? (await defaultProject()));
if (!isProject(projectDir)) {
  console.error(`No ${PROJECT_FILE} in ${projectDir}`);
  process.exit(1);
}

let project: Project = await loadProject(projectDir);
// The preview's Rive project, and the build's own, so that a build never
// disturbs the preview. Builds that are kept go to the Build folder.
let buildDir = join(projectDir, ".rive3d", "build");
let exportDir = join(projectDir, ".rive3d", "export");
let outputDir = join(projectDir, "Build");
await remember(projectDir, project.manifest.name);
const frameDir = await mkdtemp(join(tmpdir(), "rive3d-"));
const framePath = join(frameDir, "frame.png");

// ------------------------------------------------------------------- preview

const clients = new Set<WebSocket>();
let rive: RiveSession | null = null;
/** The document open in the editor, as it stands there, and the asset it is. */
interface OpenDoc {
  doc: SceneDoc;
  guid: string | null;
}
let pendingScene: OpenDoc | null = null;
let liveScene: OpenDoc | null = null;
let playing = false;
let wantFrame = false;
/** The frame loop is in the middle of a compile or a frame. */
let loopBusy = false;

function broadcast(data: string | Buffer): void {
  for (const ws of clients) {
    if (ws.readyState !== ws.OPEN) continue;
    // A slow client loses frames rather than queueing them.
    if (typeof data !== "string" && ws.bufferedAmount > 2_000_000) continue;
    ws.send(data);
  }
}

/**
 * The scenes of a riv: the build list read from disk, except that the open
 * document stands in for its own file. With `openFirst`, as in the preview,
 * the open one leads whether the list has it or not, so the riv starts in it.
 */
async function sceneInputs(open: OpenDoc | null, openFirst: boolean, warnings: string[]): Promise<SceneInput[]> {
  const openAsset = open?.guid ? project.assets.get(open.guid) : undefined;
  const inputs: SceneInput[] = [];
  // A prefab being edited is previewed alone.
  if (open && openFirst) inputs.push({ name: openAsset?.name ?? "Scene", doc: open.doc });
  if (open && openFirst && openAsset?.type !== "scene") return inputs;
  for (const asset of buildScenes(project)) {
    if (open && asset.guid === open.guid) {
      if (!openFirst) inputs.push({ name: asset.name, doc: open.doc });
      continue;
    }
    try {
      inputs.push({ name: asset.name, doc: await readJson(asset.file, SceneDoc) });
    } catch (error) {
      warnings.push(`${asset.name} is left out: ${(error as Error).message}`);
    }
  }
  return inputs;
}

/** Compiles the scene and loads it into the Rive process, starting one if needed. */
async function applyScene(scene: OpenDoc): Promise<void> {
  const started = performance.now();
  let ok = false;
  let warnings: string[] = [];
  let errors: string[] = [];
  let stats: unknown = null;
  let scripts: string[] = [];
  let shaders: CompileResult["shaders"] = [];
  try {
    const skipped: string[] = [];
    const result = await compileScenes(project, await sceneInputs(scene, true, skipped), buildDir, { source: riveFolder(projectDir) });
    warnings = [...skipped, ...result.warnings];
    stats = result.stats;
    scripts = result.scripts;
    shaders = result.shaders;
    if (!rive || rive.exited) {
      rive = new RiveSession(buildDir, project.manifest.render);
      const mark = rive.mark();
      ok = (await rive.send("advance 0")).startsWith("ok");
      errors = rive.logSince(mark);
    } else {
      const mark = rive.mark();
      ok = (await rive.send("reload")).startsWith("ok");
      errors = rive.logSince(mark);
    }
    if (ok) {
      // Script console lines are worth showing even when the build is fine.
      warnings = [...warnings, ...errors];
      errors = [];
    }
  } catch (error) {
    errors = [(error as Error).message];
  }
  liveScene = scene;
  warnings = nameShaders(nameScripts(warnings, scripts), shaders);
  errors = nameShaders(nameScripts(errors, scripts), shaders);
  broadcast(JSON.stringify({ type: "compiled", ok, ms: performance.now() - started, warnings, errors, stats }));
}

/** Puts a component script's own file name where Rive's messages name its copy in the build. */
const nameScripts = (lines: string[], scripts: string[]) =>
  lines.map((line) => line.replace(/\b(?:rive3d\/)?components\/c(\d+)\b/g, (whole, n) => {
    const file = scripts[Number(n)];
    return file ? relative(projectDir, file) : whole;
  }));

/**
 * Puts a shader's own path and line where Rive's messages name its copy in
 * the build, which has the prelude ahead of it. The shader editor reads
 * `<path>:<line>:<column>` back out of these.
 */
const nameShaders = (lines: string[], shaders: CompileResult["shaders"]) =>
  lines.map((line) => line.replace(/\br3d_shader_([\w-]+)\.wgsl:(\d+):(\d+)/g, (whole, guid, row, column) => {
    const shader = shaders.find((s) => s.guid === guid);
    const own = Number(row) - (shader?.offset ?? 0);
    // A line of the prelude: the shader as a whole is what is wrong.
    return shader ? `${shader.path}:${Math.max(own, 1)}:${own >= 1 ? column : 1}` : whole;
  }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Rive's own preview window on the preview's build, for its status bar: frame
// rate, advance and record times, script heap and memory, which Rive draws
// only there and never into the frames this server streams. It watches the
// build folder, so it follows every compile by itself.
let riveWindow: ChildProcess | null = null;

function closeRiveWindow(): void {
  riveWindow?.kill();
  riveWindow = null;
}

function openRiveWindow(): void {
  if (!existsSync(join(buildDir, "rive.yaml"))) throw new HttpError(409, "There is no build to show yet");
  // A window that is already up is replaced, which also brings it to the front.
  closeRiveWindow();
  const { width, height } = project.manifest.render;
  const proc = spawn("rive", [buildDir, `--viewport=${width}x${height}`], { stdio: "ignore" });
  riveWindow = proc;
  const gone = () => {
    if (riveWindow === proc) riveWindow = null;
  };
  proc.on("error", gone);
  proc.on("exit", gone);
}

async function frameLoop(): Promise<never> {
  let last = performance.now();
  let stats = { frames: 0, capture: 0, since: performance.now() };
  for (;;) {
    if (clients.size === 0 || (!playing && !wantFrame && !pendingScene)) {
      await sleep(25);
      last = performance.now();
      continue;
    }
    const frameStart = performance.now();
    loopBusy = true;
    if (pendingScene) {
      const next = pendingScene;
      pendingScene = null;
      await applyScene(next);
    }
    wantFrame = false;
    if (rive && !rive.exited) {
      const elapsed = Math.min(100, Math.max(1, Math.round(frameStart - last)));
      last = frameStart;
      const t0 = performance.now();
      await rive.send(playing ? `advance ${elapsed}ms` : "advance 0");
      const shot = await rive.send(`screenshot ${framePath}`);
      if (shot.startsWith("ok")) {
        broadcast(await readFile(framePath));
        stats.frames++;
        stats.capture += performance.now() - t0;
      }
    }
    const now = performance.now();
    if (now - stats.since >= 1000) {
      if (stats.frames > 0) {
        broadcast(JSON.stringify({
          type: "stats", fps: (stats.frames * 1000) / (now - stats.since), captureMs: stats.capture / stats.frames,
        }));
      }
      stats = { frames: 0, capture: 0, since: now };
    }
    loopBusy = false;
    const spare = 1000 / 60 - (performance.now() - frameStart);
    await sleep(Math.max(spare, 0));
  }
}

// ------------------------------------------------------------------ projects

/** A folder as someone typed or pasted it: maybe quoted, maybe under `~`. */
function typedDir(value: unknown): string {
  let path = typeof value === "string" ? value.trim().replace(/^(["'])(.*)\1$/, "$2") : "";
  if (path === "~" || path.startsWith("~/")) path = join(homedir(), path.slice(1));
  if (!path || !isAbsolute(path)) throw new HttpError(400, "Give the folder's full path, starting from / or ~");
  return resolve(path);
}

/**
 * Makes another folder the open project. Everything of the old one goes:
 * its Rive process, the scene being previewed and play mode. Every editor
 * window is told, and loads the new project from scratch.
 */
async function switchProject(dir: string): Promise<void> {
  if (buildBusy) throw new HttpError(409, "A build is running. Try again when it is done.");
  const next = await loadProject(dir);
  // Not in the middle of a compile or a frame, which would end up half in each project.
  while (loopBusy) await sleep(5);
  rive?.quit();
  rive = null;
  closeRiveWindow();
  pendingScene = null;
  liveScene = null;
  playing = false;
  project = next;
  projectDir = dir;
  buildDir = join(dir, ".rive3d", "build");
  exportDir = join(dir, ".rive3d", "export");
  outputDir = join(dir, "Build");
  await remember(dir, next.manifest.name);
  console.log(`rive3d server: project: ${dir}`);
  for (const problem of next.problems) console.warn("warning:", problem);
  broadcast(JSON.stringify({ type: "project", dir }));
}

/** Whether this system has a folder dialog the server knows how to open. */
const CAN_CHOOSE_FOLDER = process.platform === "darwin";
let choosing = false;

/**
 * Asks for a folder in the system's own dialog, which a browser page cannot
 * do and learn the path. Null when the dialog is cancelled.
 */
function chooseFolder(prompt: string, start: string): Promise<string | null> {
  if (!CAN_CHOOSE_FOLDER) throw new HttpError(501, "There is no folder dialog on this system yet. Type the path instead.");
  if (choosing) throw new HttpError(409, "A folder dialog is already open");
  choosing = true;
  // The prompt and the folder go in as arguments, never into the script's text.
  const script = [
    "on run argv",
    "activate",
    "POSIX path of (choose folder with prompt (item 1 of argv) default location (POSIX file (item 2 of argv)))",
    "end run",
  ];
  return new Promise((resolveChoice, reject) => {
    const proc = spawn("osascript", [...script.flatMap((line) => ["-e", line]), prompt, existsSync(start) ? start : homedir()]);
    let out = "";
    let err = "";
    proc.stdout.on("data", (d) => (out += d));
    proc.stderr.on("data", (d) => (err += d));
    const done = (finish: () => void) => {
      choosing = false;
      finish();
    };
    proc.on("error", (error) => done(() => reject(new HttpError(500, `Could not open the folder dialog: ${error.message}`))));
    proc.on("exit", (code) => done(() => {
      const path = out.trim();
      if (code === 0 && path) resolveChoice(resolve(path));
      // -128 is the dialog being cancelled.
      else if (/-128/.test(err)) resolveChoice(null);
      else reject(new HttpError(500, `The folder dialog failed: ${err.trim() || `exit ${code}`}`));
    }));
  });
}

/** A new project folder: the manifest and a first scene with a camera and a light. */
async function createProject(dir: string, name: string): Promise<void> {
  if (isProject(dir)) throw new HttpError(409, `There is already a project in ${dir}. Open it instead.`);
  const guid = randomUUID();
  const scene = join(dir, ASSETS_DIR, "scenes", "Main.scene.json");
  await mkdir(dirname(scene), { recursive: true });
  if (!existsSync(scene)) {
    await writeJson(scene, SceneDoc.parse({
      entities: [
        { id: "camera", name: "Camera", transform: { position: [0, 1.5, 6] }, components: [{ type: CAMERA, props: { main: true } }] },
        { id: "light", name: "Directional Light", transform: { position: [3, 5, 3], rotation: [-50, 35, 0] }, components: [{ type: LIGHT, props: { type: "directional" } }] },
      ],
    }));
    await writeJson(scene + META_SUFFIX, { guid } satisfies AssetMeta);
  }
  await writeJson(join(dir, PROJECT_FILE), ProjectManifest.parse({ name, scenes: existsSync(scene + META_SUFFIX) ? [(await readJson(scene + META_SUFFIX, AssetMeta)).guid] : [] }));
}

// ---------------------------------------------------------------------- http

function projectPayload() {
  return {
    name: project.manifest.name,
    dir: project.dir,
    manifest: project.manifest,
    packages: project.packages.map(({ dir, ...rest }) => ({ ...rest, dir })),
    assets: [...project.assets.values()].map(({ file, ...record }) => record),
    components: Object.fromEntries(project.components),
    problems: project.problems,
  };
}

const CONTENT_TYPES: Record<string, string> = {
  json: "application/json", glb: "model/gltf-binary", wgsl: "text/plain; charset=utf-8",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
};

async function body(req: IncomingMessage, limit = 256 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "Upload is too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function send(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}

/** Validates the JSON kinds of asset before they are written. */
function checkedContent(fileName: string, bytes: Buffer): Buffer {
  const type = assetTypeOf(fileName);
  const schema = type === "scene" ? SceneDoc : type === "material" ? MaterialDoc : type === "prefab" ? PrefabDoc : type === "lens" ? LensDoc : null;
  if (!schema) return bytes;
  return Buffer.from(JSON.stringify(schema.parse(JSON.parse(bytes.toString("utf8"))), null, 2) + "\n");
}

/** A path checked to stay inside the project's Assets folder and to name a known kind of asset. */
function assetsPath(path: string): string {
  const clean = normalize(path).replace(/\\/g, "/");
  if (clean.startsWith("..") || clean.startsWith("/") || clean.includes("/../") || clean.split("/").some((p) => p.startsWith("."))) {
    throw new HttpError(400, "Path must stay inside Assets");
  }
  if (!assetTypeOf(clean)) throw new HttpError(400, "Not a kind of asset this editor knows");
  return clean;
}

function runRive(args: string[]): Promise<{ code: number; output: string }> {
  return new Promise((resolveRun) => {
    // Nothing here can answer a prompt or draw the CLI's file browser.
    const proc = spawn("rive", args, { env: { ...process.env, RIVE_NO_TUI: "1" } });
    let output = "";
    proc.stdout.on("data", (d) => (output += d));
    proc.stderr.on("data", (d) => (output += d));
    proc.on("error", (error) => resolveRun({ code: 1, output: error.message }));
    proc.on("exit", (code) => resolveRun({ code: code ?? 1, output }));
  });
}

// --------------------------------------------------------------------- build
//
// A .riv that runs outside the CLI has its scripts compiled and signed by
// Rive, which takes a signed-in session. Everything short of that, the
// check, runs without one.

let buildBusy = false;

const cleanLines = (output: string) =>
  output.split("\n").map((l) => l.replace(/^\[[\d:.]+\]\s*/, "").trimEnd()).filter(Boolean);

async function riveAccount(): Promise<{ signedIn: boolean; account: string | null }> {
  const { code, output } = await runRive(["whoami"]);
  return { signedIn: code === 0, account: code === 0 ? cleanLines(output).join(" ") : null };
}

interface Workspace {
  id: number;
  name: string;
  /** False where the account can only view, so cannot publish. */
  writable: boolean;
  current: boolean;
}

/**
 * The Workspaces of the signed-in account. A build counts against the
 * current one, and its plan decides the watermark. The choice is the
 * CLI's, shared by every project on this machine.
 */
async function riveWorkspaces(): Promise<Workspace[]> {
  const { output } = await runRive(["workspace", "--json"]);
  const out: Workspace[] = [];
  for (const line of output.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const row = JSON.parse(line);
      if (row.kind !== "workspace") continue;
      out.push({ id: Number(row.workspaceId), name: String(row.name), writable: row.writable === true, current: row.current === true });
    } catch {
      // Not a row.
    }
  }
  return out;
}

/** Whether a build knows which Workspace it counts against. */
const workspaceSettled = (all: Workspace[]) =>
  all.some((w) => w.current) || all.filter((w) => w.writable).length === 1;

async function builtFiles(): Promise<Array<{ name: string; bytes: number; modified: number }>> {
  if (!existsSync(outputDir)) return [];
  const out = [];
  for (const name of await readdir(outputDir)) {
    if (!name.endsWith(".riv")) continue;
    const info = await stat(join(outputDir, name));
    out.push({ name, bytes: info.size, modified: info.mtimeMs });
  }
  return out.sort((a, b) => b.modified - a.modified);
}

/** The web runtime release the example page loads; GPU canvas support in it is still marked experimental. */
const WEB_RUNTIME = "2.57.1";

/**
 * A page that plays a built riv: the smallest working embed, written beside
 * the file as something to copy from. It has to be served over http, since
 * a page opened from disk cannot fetch the riv.
 */
function examplePage(fileName: string, title: string, properties: HostProperty[]): string {
  const example = properties.find((p) => p.direction === "in" && p.kind === "number");
  const event = properties.find((p) => p.direction === "out");
  const kinds = { number: "number", boolean: "boolean", string: "string", color: "color", trigger: "trigger" };
  const surface = properties.map((p) => `  //   ${p.name}: ${kinds[p.kind]}${
    p.direction === "out" ? ", fired by the scene" : p.direction === "both" ? ", the current scene; set it to change scene" : ""}`);
  const { width, height } = project.manifest.render;
  const escaped = title.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escaped}</title>
<style>
  html, body { height: 100%; margin: 0; background: #111; }
  body { display: grid; place-items: center; }
  canvas { width: min(100vw, calc(100vh * ${width} / ${height})); aspect-ratio: ${width} / ${height}; outline: none; }
</style>
<canvas id="scene" width="${width}" height="${height}" tabindex="0"></canvas>
<script src="https://unpkg.com/@rive-app/webgl2@${WEB_RUNTIME}"></script>
<script>
  const canvas = document.getElementById("scene");
  const scene = new rive.Rive({
    src: ${JSON.stringify(fileName)},
    canvas,
    autoplay: true,
    stateMachine: "Scene",
    // The scene is 3D drawn by script on a GPU canvas. Without this the
    // file loads and shows only its background.
    enableGPUCanvas: true,
    // Binds the file's view model, which is how this page reaches into the
    // scene. Its properties:
${surface.join("\n")}
    autoBind: true,
    onLoad: () => {
      scene.resizeDrawingSurfaceToCanvas();
      const data = scene.viewModelInstance;
      // data.string("scene").value = "Another Scene";${example ? `
      // data.number(${JSON.stringify(example.name)}).value = 1;` : ""}${event ? `
      // data.trigger(${JSON.stringify(event.name)}).on(() => console.log(${JSON.stringify(event.name)}));` : ""}
      window.sceneData = data;
    },
  });
  addEventListener("resize", () => scene.resizeDrawingSurfaceToCanvas());
  // Keys go to the scene while the canvas has focus; a click gives it.
  canvas.focus();
</script>
</html>
`;
}

/**
 * What a build request asks for, and the file it is written to: the whole
 * project, which is every scene of its build list in one riv, or the one
 * scene named, alone in a riv called after it.
 */
function buildTarget(sceneGuid: unknown, whole: boolean): { title: string; name: string; scene: string | null } {
  const base = riveName(project.manifest.name);
  if (whole) return { title: project.manifest.name, name: base, scene: null };
  const asset = typeof sceneGuid === "string" ? project.assets.get(sceneGuid) : undefined;
  if (!asset || asset.type !== "scene") throw new HttpError(400, "No such scene");
  return { title: `${project.manifest.name}: ${asset.name}`, name: `${base}_${riveName(asset.name)}`, scene: asset.guid };
}

/** Writes the build list as guids, which survive a file being renamed. */
async function writeBuildScenes(guids: string[]): Promise<void> {
  const manifestFile = join(projectDir, PROJECT_FILE);
  const manifest = await readJson(manifestFile, ProjectManifest);
  if (JSON.stringify(manifest.scenes) === JSON.stringify(guids)) return;
  await writeJson(manifestFile, { ...manifest, scenes: guids });
}

/** The extensions that make a file the kind of asset it is: `.scene.json`, `.glb`. */
const assetExtension = (fileName: string) => /(\.(scene|material|prefab|component|lens)\.json|\.[^.]+)$/i.exec(fileName)?.[0] ?? "";

function checkedName(name: unknown): string {
  const clean = typeof name === "string" ? name.trim() : "";
  if (!clean || clean.startsWith(".") || /[\/\\:*?"<>|\x00-\x1f]/.test(clean) || clean.length > 120) {
    throw new HttpError(400, "That is not a name a file can have");
  }
  return clean;
}

// `rive login` prints an address and a code and waits for the browser; the
// editor shows what it prints.
const login: { proc: ChildProcess | null; lines: string[]; running: boolean } = { proc: null, lines: [], running: false };

function startLogin(): void {
  if (login.running) return;
  const proc = spawn("rive", ["login"], { stdio: ["ignore", "pipe", "pipe"] });
  login.proc = proc;
  login.lines = [];
  login.running = true;
  const take = (data: Buffer) => {
    login.lines.push(...cleanLines(data.toString().replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")));
    login.lines = login.lines.slice(-40);
  };
  proc.stdout!.on("data", take);
  proc.stderr!.on("data", take);
  const timeout = setTimeout(() => proc.kill(), 10 * 60 * 1000);
  const done = (line?: string) => {
    if (login.proc !== proc) return;
    clearTimeout(timeout);
    if (line) login.lines.push(line);
    login.running = false;
    login.proc = null;
  };
  proc.on("error", (error) => done(`Could not run rive: ${error.message}`));
  proc.on("exit", () => done());
}

// --------------------------------------------------------------- rive editor
//
// The project's Rive folder is a Rive project linked to a file in the user's
// Rive account. A push sends the compiled scenes there, to have UI, animation
// and state machines made around them in the Rive editor; a pull brings that
// work back into the folder, from where every preview and build includes it.

async function linkedFile(): Promise<{ projectId: number; fileId: number } | null> {
  const yaml = join(riveFolder(projectDir), "rive.yaml");
  return existsSync(yaml) ? riveLink(await readFile(yaml, "utf8")) : null;
}

/** The projects of the current Workspace that a new file can be made in. */
async function riveProjects(): Promise<Array<{ id: number; name: string }>> {
  const { output } = await runRive(["ls", "--json"]);
  const out: Array<{ id: number; name: string }> = [];
  for (const line of output.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const row = JSON.parse(line);
      if (row.kind === "project" && row.writable === true) out.push({ id: Number(row.projectId), name: String(row.name) });
    } catch {
      // Not a row.
    }
  }
  return out;
}

async function riveStatus() {
  const account = await riveAccount();
  const linked = await linkedFile();
  return {
    ...account,
    login: { running: login.running, lines: login.lines },
    folder: riveFolder(projectDir),
    linked,
    projects: account.signedIn && !linked ? await riveProjects() : [],
  };
}

/**
 * What the Rive folder holds, read from the markup the last pull or push
 * left there, and what the saved scenes of the build list connect to it.
 */
async function riveOutlinePayload() {
  const file = join(riveFolder(projectDir), "scene.rml");
  let outline: RiveOutline | null = null;
  let problem: string | null = null;
  try {
    outline = await readRiveOutline(projectDir);
  } catch (error) {
    problem = (error as Error).message;
  }
  const connections: SceneConnections = { exposures: [], emissions: [] };
  const sources = await prefabSources(project);
  for (const asset of buildScenes(project)) {
    try {
      const { scene } = expandScene(await readJson(asset.file, SceneDoc), sources);
      const found = sceneConnections(asset, scene, (type) => project.components.get(type));
      connections.exposures.push(...found.exposures);
      connections.emissions.push(...found.emissions);
    } catch {
      // A scene that does not read is reported where it is opened and built.
    }
  }
  return {
    outline, problem, connections,
    linked: await linkedFile(),
    /** When the markup last changed: the last pull, or the push that followed it. */
    syncedAt: existsSync(file) ? (await stat(file)).mtimeMs : null,
  };
}

const sceneSizeOnDisk = async () => {
  const file = join(riveFolder(projectDir), "scene.rml");
  return existsSync(file) ? markupArtboardSize(await readFile(file, "utf8")) : null;
};

/**
 * Brings the Rive file's content into the Rive folder. What the file holds
 * wins there, which loses nothing: the folder's own content is either made
 * in Rive or written again by the next compile. Returns what to tell the user.
 */
async function pullRive(): Promise<{ ok: boolean; log: string[]; notes: string[] }> {
  const dir = riveFolder(projectDir);
  const before = await sceneSizeOnDisk();
  const { code, output } = await runRive(["pull", dir, "--yes"]);
  const log = cleanLines(output);
  if (code !== 0) return { ok: false, log, notes: [] };
  const notes: string[] = [];
  // A file the compiler writes that came back different was edited in Rive,
  // and the next compile writes it over.
  for (const line of log) {
    const changed = /^\s*(\S.*?)\s+updated$/.exec(line)?.[1];
    if (changed && isOwnedFile(changed)) {
      notes.push(`${changed} was changed in the Rive editor. It is generated from this project, so that change is not kept: make it in the project instead.`);
    }
  }
  // An artboard resized in Rive is the project's render size from then on.
  const after = await sceneSizeOnDisk();
  const render = project.manifest.render;
  if (after && before && (after.width !== before.width || after.height !== before.height) && (after.width !== render.width || after.height !== render.height)) {
    const manifestFile = join(projectDir, PROJECT_FILE);
    await writeJson(manifestFile, ProjectManifest.parse({ ...(await readJson(manifestFile, ProjectManifest)), render: { ...render, ...after } }));
    project = await loadProject(projectDir);
    notes.push(`The artboard is ${after.width} × ${after.height} in Rive, so the project's render size now is too.`);
  }
  if (liveScene) pendingScene ??= liveScene;
  return { ok: true, log, notes };
}

/** Compiles the saved scenes of the build list into the Rive folder, keeping what was made in Rive. */
async function compileRiveFolder(): Promise<string[]> {
  const skipped: string[] = [];
  const inputs = await sceneInputs(null, false, skipped);
  if (skipped.length > 0) throw new HttpError(400, skipped.join("; "));
  if (inputs.length === 0) throw new HttpError(400, "The project lists no scenes to build. Add one to the build list first.");
  const dir = riveFolder(projectDir);
  return (await compileScenes(project, inputs, dir, { source: dir })).warnings;
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] !== "api") throw new HttpError(404, "Not found");

  if (req.method === "GET" && parts[1] === "project") {
    return send(res, 200, projectPayload());
  }

  if (parts[1] === "projects") {
    if (req.method === "GET" && !parts[2]) {
      return send(res, 200, {
        current: projectDir, projectsDir: PROJECTS_DIR,
        recent: (await recentProjects()).filter((p) => isProject(p.dir)), canChoose: CAN_CHOOSE_FOLDER,
      });
    }
    // Answers when the dialog is closed, however long that takes.
    if (req.method === "POST" && parts[2] === "choose") {
      const request = JSON.parse((await body(req, 4096)).toString() || "{}");
      const prompt = request.for === "new" ? "Choose where to keep the new project's folder" : "Choose a project's folder";
      return send(res, 200, { dir: await chooseFolder(prompt, PROJECTS_DIR) });
    }
    if (req.method === "POST" && (parts[2] === "open" || parts[2] === "create")) {
      const request = JSON.parse((await body(req, 4096)).toString() || "{}");
      const dir = typedDir(request.dir);
      if (parts[2] === "create") {
        const name = typeof request.name === "string" ? request.name.trim() : "";
        if (!name || name.length > 120) throw new HttpError(400, "Give the project a name");
        await createProject(dir, name);
      } else if (!isProject(dir)) {
        throw new HttpError(404, `No ${PROJECT_FILE} in ${dir}`);
      }
      await switchProject(dir);
      return send(res, 200, projectPayload());
    }
    throw new HttpError(405, "Method not allowed");
  }

  if (req.method === "POST" && parts[1] === "rescan") {
    project = await loadProject(projectDir);
    return send(res, 200, projectPayload());
  }

  if (parts[1] === "asset" && parts[2]) {
    const asset = project.assets.get(parts[2]);
    if (!asset) throw new HttpError(404, "No such asset");
    if (req.method === "GET") {
      const ext = asset.file.split(".").pop()!.toLowerCase();
      res.writeHead(200, { "content-type": CONTENT_TYPES[ext] ?? "application/octet-stream", "cache-control": "no-cache" });
      res.end(await readFile(asset.file));
      return;
    }
    if (req.method === "PUT" && !parts[3]) {
      if (asset.package !== PROJECT_PACKAGE) throw new HttpError(403, "Package assets are read-only");
      await writeFile(asset.file, checkedContent(asset.file, await body(req)));
      // The preview is built from files too: a prefab, a material or a lens it uses.
      if (liveScene && asset.guid !== liveScene.guid) pendingScene ??= liveScene;
      return send(res, 200, { ok: true });
    }

    // Renaming, copying and deleting a file of the project's own. The guid
    // stays with a renamed file, so whatever refers to it still does.
    const action = req.method === "DELETE" && !parts[3] ? "delete" : req.method === "POST" ? parts[3] : undefined;
    if (action === "rename" || action === "duplicate" || action === "delete") {
      if (asset.package !== PROJECT_PACKAGE) throw new HttpError(403, "Package assets are read-only");
      if (asset.type === "component") throw new HttpError(400, "Components are edited as files");
      const listed = buildScenes(project).map((a) => a.guid);
      const fileName = asset.file.split(/[\\/]/).pop()!;
      const extension = assetExtension(fileName);
      let guid: string | null = asset.guid;
      if (action === "delete") {
        await rm(asset.file, { force: true });
        await rm(asset.file + META_SUFFIX, { force: true });
        await writeBuildScenes(listed.filter((g) => g !== asset.guid));
        guid = null;
      } else if (action === "rename") {
        const { name } = JSON.parse((await body(req, 4096)).toString() || "{}");
        const target = join(dirname(asset.file), checkedName(name) + extension);
        if (target !== asset.file) {
          // On a file system that ignores case, a change of case alone is the same file.
          if (existsSync(target) && target.toLowerCase() !== asset.file.toLowerCase()) {
            throw new HttpError(409, `There is already a ${checkedName(name)}${extension} there`);
          }
          await rename(asset.file, target);
          await rename(asset.file + META_SUFFIX, target + META_SUFFIX);
        }
        await writeBuildScenes(listed);
      } else {
        const stem = fileName.slice(0, fileName.length - extension.length);
        let target = "";
        for (let n = 1; ; n++) {
          target = join(dirname(asset.file), `${stem} Copy${n > 1 ? ` ${n}` : ""}${extension}`);
          if (!existsSync(target)) break;
        }
        await copyFile(asset.file, target);
        guid = randomUUID();
        await writeJson(target + META_SUFFIX, { guid, ...(asset.source ? { source: asset.source } : {}) } satisfies AssetMeta);
      }
      project = await loadProject(projectDir);
      if (liveScene) pendingScene ??= liveScene;
      return send(res, 200, { guid, project: projectPayload() });
    }
  }

  // Creates a file in the project's Assets folder. An importer passes the
  // format and name of the file it converted, which the .meta records.
  if (req.method === "POST" && parts[1] === "assets") {
    const path = assetsPath(url.searchParams.get("path") ?? "");
    const file = join(projectDir, ASSETS_DIR, path);
    if (existsSync(file) && url.searchParams.get("overwrite") !== "1") {
      throw new HttpError(409, `${path} already exists`);
    }
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, checkedContent(file, await body(req)));
    const metaFile = file + META_SUFFIX;
    const meta: AssetMeta = existsSync(metaFile) ? await readJson(metaFile, AssetMeta) : { guid: randomUUID() };
    const format = url.searchParams.get("sourceFormat");
    if (format) meta.source = { format, fileName: url.searchParams.get("sourceName") ?? "" };
    await writeJson(metaFile, meta);
    project = await loadProject(projectDir);
    return send(res, 200, { guid: meta.guid, project: projectPayload() });
  }

  // Adds, changes or (with a null source) removes a package of the project.
  if (req.method === "POST" && parts[1] === "packages") {
    const { name, source } = JSON.parse((await body(req)).toString("utf8")) as { name: string; source: string | null };
    const manifestFile = join(projectDir, PROJECT_FILE);
    const manifest = await readJson(manifestFile, ProjectManifest);
    if (source === null) delete manifest.packages[name];
    else manifest.packages[name] = source;
    await writeJson(manifestFile, manifest);
    project = await loadProject(projectDir);
    if (liveScene) pendingScene = liveScene;
    return send(res, 200, projectPayload());
  }

  if (req.method === "POST" && parts[1] === "manifest") {
    const manifestFile = join(projectDir, PROJECT_FILE);
    const patch = JSON.parse((await body(req)).toString("utf8"));
    if (Array.isArray(patch.scenes)) {
      // Kept as guids, each scene once, and only scenes that exist.
      const guids = patch.scenes.map((ref: unknown) => resolveAssetRef(project, ref)).filter((a: { type: string } | undefined) => a?.type === "scene").map((a: { guid: string }) => a.guid);
      patch.scenes = [...new Set(guids)];
    }
    await writeJson(manifestFile, ProjectManifest.parse({ ...(await readJson(manifestFile, ProjectManifest)), ...patch }));
    project = await loadProject(projectDir);
    if (liveScene) pendingScene ??= liveScene;
    return send(res, 200, projectPayload());
  }

  if (parts[1] === "build" && parts[2] === "login") {
    if (req.method === "POST") startLogin();
    else if (req.method === "DELETE") login.proc?.kill();
    else throw new HttpError(405, "Method not allowed");
    return send(res, 200, { running: login.running });
  }

  if (req.method === "POST" && parts[1] === "build" && parts[2] === "workspace") {
    const { id } = JSON.parse((await body(req, 4096)).toString() || "{}");
    const workspace = (await riveWorkspaces()).find((w) => w.id === id);
    if (!workspace) throw new HttpError(404, "No such Workspace");
    if (!workspace.writable) throw new HttpError(403, `You can only view ${workspace.name}, not publish from it`);
    const { code, output } = await runRive(["workspace", String(workspace.id)]);
    if (code !== 0) throw new HttpError(502, cleanLines(output).join(" ") || "Rive did not switch Workspace");
    return send(res, 200, { workspaces: await riveWorkspaces() });
  }

  // The Build folder over http, for trying the example page in a browser.
  if (req.method === "GET" && parts[1] === "build" && parts[2] === "page" && parts[3]) {
    const match = /^[\w.-]+\.(riv|html)$/.exec(parts[3]);
    const file = join(outputDir, parts[3]);
    if (!match || parts[3].includes("..") || !existsSync(file)) throw new HttpError(404, "No such file");
    res.writeHead(200, {
      "content-type": match[1] === "html" ? "text/html; charset=utf-8" : "application/octet-stream",
      "cache-control": "no-cache",
    });
    res.end(await readFile(file));
    return;
  }

  // A built file in the test page: a container to resize, and everything an
  // app could reach in it.
  // Without a name it is the newest build, so the page can be opened at any time.
  if (req.method === "GET" && parts[1] === "build" && parts[2] === "test") {
    const files = (await builtFiles()).filter((f) => /^[\w.-]+\.riv$/.test(f.name));
    const file = parts[3] ? files.find((f) => f.name === parts[3]) : files[0];
    if (parts[3] && !file) throw new HttpError(404, "No such build");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" });
    if (!file) {
      res.end(emptyTestPage());
      return;
    }
    res.end(testPage({
      built: file.modified,
      files: files.map((f) => f.name),
      fileName: file.name,
      fileUrl: `/api/build/page/${encodeURIComponent(file.name)}`,
      runtime: WEB_RUNTIME,
      ...project.manifest.render,
      scenes: buildScenes(project).map((a) => a.name),
    }));
    return;
  }

  if (req.method === "GET" && parts[1] === "build" && parts[2] === "file" && parts[3]) {
    const file = (await builtFiles()).find((f) => f.name === parts[3]);
    if (!file) throw new HttpError(404, "No such build");
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${file.name}"`,
    });
    res.end(await readFile(join(outputDir, file.name)));
    return;
  }

  // Opens the preview's build in Rive's own window, status bar and all.
  if (req.method === "POST" && parts[1] === "preview" && parts[2] === "window") {
    openRiveWindow();
    return send(res, 200, { ok: true });
  }

  // Shows a built file in the system's file manager.
  if (req.method === "POST" && parts[1] === "build" && parts[2] === "reveal") {
    const { name } = JSON.parse((await body(req, 4096)).toString() || "{}");
    const file = (await builtFiles()).find((f) => f.name === name);
    if (!file) throw new HttpError(404, "No such build");
    if (process.platform === "darwin") spawn("open", ["-R", join(outputDir, file.name)], { stdio: "ignore" });
    else if (process.platform === "win32") spawn("explorer", [outputDir], { stdio: "ignore" });
    else spawn("xdg-open", [outputDir], { stdio: "ignore" });
    return send(res, 200, { ok: true });
  }

  if (req.method === "GET" && parts[1] === "build" && !parts[2]) {
    const target = url.searchParams.has("scene") || url.searchParams.has("project")
      ? buildTarget(url.searchParams.get("scene"), url.searchParams.has("project")) : null;
    const account = await riveAccount();
    return send(res, 200, {
      ...account,
      workspaces: account.signedIn ? await riveWorkspaces() : [],
      outputDir,
      fileName: target ? `${target.name}.riv` : null,
      files: await builtFiles(),
      login: { running: login.running, lines: login.lines },
    });
  }

  // Builds the scene the editor sends, as it stands there, saved or not.
  // `check` stops after the local build, which needs no account.
  if (req.method === "POST" && parts[1] === "build" && !parts[2]) {
    const request = JSON.parse((await body(req)).toString());
    const open: OpenDoc | null = request.scene ? { doc: SceneDoc.parse(request.scene), guid: String(request.sceneGuid ?? "") } : null;
    const target = buildTarget(request.sceneGuid, request.project === true);
    const skipped: string[] = [];
    const inputs = target.scene === null
      ? await sceneInputs(open, false, skipped)
      : [{ name: project.assets.get(target.scene)!.name, doc: open?.guid === target.scene ? open.doc : await readJson(project.assets.get(target.scene)!.file, SceneDoc) }];
    if (skipped.length > 0) throw new HttpError(400, skipped.join("; "));
    if (inputs.length === 0) throw new HttpError(400, "The project lists no scenes to build. Add one to the build list first.");
    if (buildBusy) throw new HttpError(409, "A build is already running");
    buildBusy = true;
    const started = performance.now();
    try {
      await rm(exportDir, { recursive: true, force: true });
      const compiled = await compileScenes(project, inputs, exportDir, { name: target.name, source: riveFolder(projectDir) });
      const fileName = `${target.name}.riv`;
      const result = (fields: Record<string, unknown>) => send(res, 200, {
        fileName, outputDir, warnings: compiled.warnings, stats: compiled.stats, properties: compiled.properties,
        scenes: inputs.map((input) => input.name),
        ms: Math.round(performance.now() - started), ...fields,
      });

      // A headless frame proves the riv builds, starts and draws, and
      // reports the size it will be.
      const shot = join(frameDir, "check.png");
      const check = await runRive([exportDir, `--screenshot=${shot}`, "--advance=1"]);
      const checkLines = nameShaders(nameScripts(cleanLines(check.output), compiled.scripts), compiled.shaders);
      const built = /built \((\d+) bytes/.exec(check.output);
      const failed = check.code !== 0 || !built || /\b[1-9]\d* errors\b/.test(check.output);
      if (failed) return result({ ok: false, stage: "check", log: checkLines.slice(-30) });
      const notes = checkLines.filter((l) => /^warning\b/i.test(l));
      if (request.check) return result({ ok: true, stage: "check", bytes: Number(built[1]), log: notes });

      if (!(await riveAccount()).signedIn) {
        return result({ ok: false, stage: "account", log: ["Not signed in to Rive."] });
      }
      if (!workspaceSettled(await riveWorkspaces())) {
        return result({ ok: false, stage: "workspace", log: ["No Workspace is chosen."] });
      }
      await mkdir(outputDir, { recursive: true });
      const publish = await runRive([exportDir, "--publish", `--output-dir=${relative(exportDir, outputDir)}`]);
      const publishLines = cleanLines(publish.output);
      const file = (await builtFiles()).find((f) => f.name === fileName);
      // A publish that goes wrong writes nothing, so an old file is no proof.
      // Exit 10: Rive could not tell which Workspace the build counts against.
      if (publish.code === 10) return result({ ok: false, stage: "workspace", log: publishLines.slice(-30) });
      if (publish.code !== 0 || !file || file.modified < Date.now() - (performance.now() - started) - 2000) {
        return result({ ok: false, stage: "publish", log: publishLines.slice(-30) });
      }
      const pageName = `${target.name}.html`;
      await writeFile(join(outputDir, pageName), examplePage(fileName, target.title, compiled.properties));
      return result({
        ok: true, stage: "publish", bytes: file.bytes, pageName,
        log: [...notes, ...publishLines.filter((l) => /^(warning|watermarked)\b/i.test(l))],
      });
    } finally {
      buildBusy = false;
    }
  }

  if (parts[1] === "rive") {
    if (req.method === "GET" && !parts[2]) return send(res, 200, await riveStatus());
    if (req.method === "GET" && parts[2] === "outline") return send(res, 200, await riveOutlinePayload());
    if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
    const linked = await linkedFile();

    if (parts[2] === "open") {
      if (!linked) throw new HttpError(400, "The project is not linked to a Rive file yet");
      const { code, output } = await runRive(["open", String(linked.fileId), "--print"]);
      const address = /https:\/\/\S+/.exec(output)?.[0];
      if (code !== 0 || !address) throw new HttpError(502, cleanLines(output).join(" ") || "Rive did not give the file's address");
      return send(res, 200, { url: address });
    }

    if (parts[2] !== "link" && parts[2] !== "pull" && parts[2] !== "push") throw new HttpError(404, "Not found");
    if (!(await riveAccount()).signedIn) throw new HttpError(401, "Not signed in to Rive");
    if (buildBusy) throw new HttpError(409, "A build is running. Try again when it is done.");
    buildBusy = true;
    try {
      const done = async (ok: boolean, log: string[], notes: string[] = []) =>
        send(res, 200, { ok, log: log.slice(-30), notes, status: await riveStatus(), project: projectPayload() });
      const dir = riveFolder(projectDir);

      // The first push makes the file, named after the project, and links the folder to it.
      if (parts[2] === "link") {
        if (linked) throw new HttpError(400, "The project is already linked to a Rive file");
        const { projectId } = JSON.parse((await body(req, 4096)).toString() || "{}");
        if (!(await riveProjects()).some((p) => p.id === projectId)) throw new HttpError(404, "No such Rive project");
        const notes = await compileRiveFolder();
        const { code, output } = await runRive(["push", dir, `--project=${projectId}`, "--name=rive3d: first push"]);
        if (liveScene) pendingScene ??= liveScene;
        return done(code === 0, cleanLines(output), notes);
      }

      if (!linked) throw new HttpError(400, "The project is not linked to a Rive file yet");
      const pulled = await pullRive();
      if (parts[2] === "pull" || !pulled.ok) return done(pulled.ok, pulled.log, pulled.notes);
      // A push replaces what the file holds, so it starts from what the file
      // holds now: whatever was made in Rive since the last pull is kept.
      const notes = [...pulled.notes, ...(await compileRiveFolder())];
      const { code, output } = await runRive(["push", dir, "--yes", "--name=rive3d push"]);
      return done(code === 0, cleanLines(output), notes);
    } finally {
      buildBusy = false;
    }
  }

  throw new HttpError(404, "Not found");
}

const http = createServer((req, res) => {
  route(req, res).catch((error: Error) => {
    const status = error instanceof HttpError ? error.status : error.name === "ZodError" ? 400 : 500;
    if (status === 500) console.error(error);
    send(res, status, { error: error.message });
  });
});

const wss = new WebSocketServer({ server: http, path: "/ws" });
wss.on("connection", (ws) => {
  clients.add(ws);
  ws.send(JSON.stringify({ type: "hello", playing, viewport: project.manifest.render }));
  ws.on("close", () => clients.delete(ws));
  ws.on("message", (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === "scene") {
        pendingScene = { doc: SceneDoc.parse(msg.scene), guid: typeof msg.guid === "string" ? msg.guid : null };
      } else if (msg.type === "play") {
        playing = Boolean(msg.on);
        // Stopping returns the scene to its starting state, as an engine does.
        if (!playing && liveScene) pendingScene = liveScene;
        broadcast(JSON.stringify({ type: "playing", on: playing }));
      } else if (msg.type === "pointer" && /^(down|move|up)$/.test(msg.kind)) {
        const x = Math.round(Number(msg.x)), y = Math.round(Number(msg.y));
        if (playing && rive && Number.isFinite(x) && Number.isFinite(y)) void rive.send(`pointer ${msg.kind}@${x},${y}`);
      } else if (msg.type === "key" && /^[A-Za-z0-9]{1,16}$/.test(msg.key) && /^(down|up)$/.test(msg.phase)) {
        if (playing && rive) void rive.send(`key ${msg.key}:${msg.phase}`);
      }
      wantFrame = true;
    } catch (error) {
      ws.send(JSON.stringify({ type: "compiled", ok: false, ms: 0, warnings: [], errors: [(error as Error).message], stats: null }));
    }
  });
});

http.listen(PORT, "127.0.0.1", () => {
  console.log(`rive3d server: http://localhost:${PORT}  project: ${projectDir}`);
  for (const problem of project.problems) console.warn("warning:", problem);
});
const shutdown = () => {
  rive?.quit();
  closeRiveWindow();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
void frameLoop();
