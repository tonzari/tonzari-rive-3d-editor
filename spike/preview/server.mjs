// Preview spike server: keeps one headless `rive --commands` process alive,
// streams its frames to the browser over a WebSocket, forwards pointer input,
// and rebuilds the scene blob + `reload`s when the browser edits the scene.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { defaultScene, packScene } from "./scene.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const projectDir = join(here, "rive-project");
const PORT = Number(process.env.PORT ?? 5175);
const VIEWPORT = { width: 960, height: 540 };
const TARGET_FRAME_MS = 1000 / 60;

/** One `rive --commands` process: write a line, get its one-line answer. */
class RiveSession {
  constructor(dir, viewport) {
    this.waiting = [];
    this.log = [];
    this.proc = spawn("rive", [dir, "--commands", `--viewport=${viewport.width}x${viewport.height}`], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    createInterface({ input: this.proc.stdout }).on("line", (line) => {
      const next = this.waiting.shift();
      if (next) next(line);
    });
    createInterface({ input: this.proc.stderr }).on("line", (line) => {
      this.log.push(line);
      if (this.log.length > 200) this.log.shift();
    });
    this.proc.on("exit", (code) => {
      console.error(`rive exited (${code})\n${this.log.slice(-15).join("\n")}`);
      process.exit(1);
    });
  }

  send(line) {
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      this.proc.stdin.write(line + "\n");
    });
  }

  quit() {
    this.proc.removeAllListeners("exit");
    this.proc.stdin.end("quit\n");
  }
}

let scene = defaultScene();
await writeFile(join(projectDir, "scene.bin"), packScene(scene));

const frameDir = await mkdtemp(join(tmpdir(), "rive3d-spike-"));
const framePath = join(frameDir, "frame.png");
const rive = new RiveSession(projectDir, VIEWPORT);

const indexHtml = join(here, "public", "index.html");
const http = createServer(async (req, res) => {
  if (req.url === "/" || req.url === "/index.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(await readFile(indexHtml));
  } else {
    res.writeHead(404).end();
  }
});
const wss = new WebSocketServer({ server: http });
const clients = new Set();

function broadcast(data) {
  for (const ws of clients) {
    // Drop frames for a client that is not keeping up rather than queueing.
    if (ws.readyState === ws.OPEN && (typeof data === "string" || ws.bufferedAmount < 1_000_000)) {
      ws.send(data);
    }
  }
}

let pendingScene = null;
let playing = true;
let wantFrame = true;

async function applyScene(next) {
  const started = performance.now();
  await writeFile(join(projectDir, "scene.bin"), packScene(next));
  const answer = await rive.send("reload");
  const ok = answer.startsWith("ok");
  if (ok) scene = next;
  broadcast(JSON.stringify({
    type: "reload",
    ok,
    ms: performance.now() - started,
    error: ok ? null : rive.log.slice(-8).join("\n"),
  }));
}

wss.on("connection", (ws) => {
  clients.add(ws);
  ws.send(JSON.stringify({ type: "hello", scene, viewport: VIEWPORT, playing }));
  wantFrame = true;
  ws.on("close", () => clients.delete(ws));
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.type === "scene") {
      pendingScene = msg.scene;
    } else if (msg.type === "pointer" && /^(down|move|up)$/.test(msg.kind)) {
      const x = Math.round(Number(msg.x));
      const y = Math.round(Number(msg.y));
      if (Number.isFinite(x) && Number.isFinite(y)) rive.send(`pointer ${msg.kind}@${x},${y}`);
    } else if (msg.type === "play") {
      playing = Boolean(msg.on);
    }
    wantFrame = true;
  });
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function frameLoop() {
  let last = performance.now();
  let stats = { frames: 0, capture: 0, read: 0, bytes: 0, since: performance.now() };
  for (;;) {
    if (clients.size === 0 || (!playing && !wantFrame && !pendingScene)) {
      await sleep(30);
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

    // Step by the wall-clock time since the last frame so the scene runs in
    // real time whatever the capture rate turns out to be. Paused still
    // draws a frame, with no time passing, so edits and orbits show.
    const elapsed = Math.min(100, Math.max(1, Math.round(frameStart - last)));
    last = frameStart;
    const t0 = performance.now();
    await rive.send(playing ? `advance ${elapsed}ms` : "advance 0");
    const shot = await rive.send(`screenshot ${framePath}`);
    const t1 = performance.now();
    if (shot.startsWith("ok")) {
      const png = await readFile(framePath);
      const t2 = performance.now();
      broadcast(png);
      stats.frames++;
      stats.capture += t1 - t0;
      stats.read += t2 - t1;
      stats.bytes += png.length;
    }

    const now = performance.now();
    if (now - stats.since >= 1000 && stats.frames > 0) {
      broadcast(JSON.stringify({
        type: "stats",
        fps: (stats.frames * 1000) / (now - stats.since),
        captureMs: stats.capture / stats.frames,
        readMs: stats.read / stats.frames,
        kb: stats.bytes / stats.frames / 1024,
      }));
      stats = { frames: 0, capture: 0, read: 0, bytes: 0, since: now };
    }
    const spare = TARGET_FRAME_MS - (performance.now() - frameStart);
    if (spare > 1) await sleep(spare);
  }
}

http.listen(PORT, "127.0.0.1", () => {
  console.log(`preview spike: http://localhost:${PORT}`);
});
process.on("SIGINT", () => {
  rive.quit();
  process.exit(0);
});
frameLoop();
