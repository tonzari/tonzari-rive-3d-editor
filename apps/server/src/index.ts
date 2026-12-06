// The editor's local server. It owns what a browser cannot: the project's
// files, the compiler, and the headless Rive process that renders the riv
// view. HTTP serves the project and its assets; the WebSocket carries live
// scene edits one way and rendered frames the other.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, normalize, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { type WebSocket, WebSocketServer } from "ws";
import { compileScene } from "@rive3d/compiler";
import {
  ASSETS_DIR, AssetMeta, META_SUFFIX, MaterialDoc, PROJECT_FILE, PROJECT_PACKAGE, PrefabDoc, ProjectManifest,
  SceneDoc, assetTypeOf,
} from "@rive3d/core";
import { type Project, loadProject, readJson, writeJson } from "@rive3d/core/project";
import { RiveSession } from "./rive.ts";

const PORT = Number(process.env.PORT ?? 5174);
const projectDir = resolve(process.argv[2] ?? process.env.RIVE3D_PROJECT ?? "../../examples/demo-project");
if (!existsSync(join(projectDir, PROJECT_FILE))) {
  console.error(`No ${PROJECT_FILE} in ${projectDir}`);
  process.exit(1);
}

let project: Project = await loadProject(projectDir);
const buildDir = join(projectDir, ".rive3d", "build");
const frameDir = await mkdtemp(join(tmpdir(), "rive3d-"));
const framePath = join(frameDir, "frame.png");

// ------------------------------------------------------------------- preview

const clients = new Set<WebSocket>();
let rive: RiveSession | null = null;
let pendingScene: SceneDoc | null = null;
let liveScene: SceneDoc | null = null;
let playing = false;
let wantFrame = false;

function broadcast(data: string | Buffer): void {
  for (const ws of clients) {
    if (ws.readyState !== ws.OPEN) continue;
    // A slow client loses frames rather than queueing them.
    if (typeof data !== "string" && ws.bufferedAmount > 2_000_000) continue;
    ws.send(data);
  }
}

/** Compiles the scene and loads it into the Rive process, starting one if needed. */
async function applyScene(scene: SceneDoc): Promise<void> {
  const started = performance.now();
  let ok = false;
  let warnings: string[] = [];
  let errors: string[] = [];
  let stats: unknown = null;
  try {
    const result = await compileScene(project, scene, buildDir);
    warnings = result.warnings;
    stats = result.stats;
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
  broadcast(JSON.stringify({ type: "compiled", ok, ms: performance.now() - started, warnings, errors, stats }));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
    const spare = 1000 / 60 - (performance.now() - frameStart);
    await sleep(Math.max(spare, 0));
  }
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
  const schema = type === "scene" ? SceneDoc : type === "material" ? MaterialDoc : type === "prefab" ? PrefabDoc : null;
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
    const proc = spawn("rive", args);
    let output = "";
    proc.stdout.on("data", (d) => (output += d));
    proc.stderr.on("data", (d) => (output += d));
    proc.on("error", (error) => resolveRun({ code: 1, output: error.message }));
    proc.on("exit", (code) => resolveRun({ code: code ?? 1, output }));
  });
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] !== "api") throw new HttpError(404, "Not found");

  if (req.method === "GET" && parts[1] === "project") {
    return send(res, 200, projectPayload());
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
    if (req.method === "PUT") {
      if (asset.package !== PROJECT_PACKAGE) throw new HttpError(403, "Package assets are read-only");
      await writeFile(asset.file, checkedContent(asset.file, await body(req)));
      return send(res, 200, { ok: true });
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
    await writeJson(manifestFile, ProjectManifest.parse({ ...(await readJson(manifestFile, ProjectManifest)), ...patch }));
    project = await loadProject(projectDir);
    return send(res, 200, projectPayload());
  }

  // Ships the scene that is live in the preview as a signed .riv.
  if (req.method === "POST" && parts[1] === "build") {
    if (!liveScene) throw new HttpError(409, "No scene is open");
    const out = join(projectDir, "Build");
    await compileScene(project, liveScene, buildDir);
    const { code, output } = await runRive([buildDir, "--publish", `--output-dir=${out}`]);
    const lines = output.split("\n").map((l) => l.replace(/^\[[\d:.]+\]\s*/, "")).filter(Boolean);
    return send(res, 200, { ok: code === 0, outputDir: out, log: lines.slice(-12) });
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
        pendingScene = SceneDoc.parse(msg.scene);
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
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
void frameLoop();
