// The live link to the Rive process on the server: scene edits go up, frames
// and compile results come back.
import type { SceneDoc } from "@rive3d/core";
import { create } from "zustand";

export interface Compiled {
  ok: boolean;
  ms: number;
  warnings: string[];
  errors: string[];
  stats: { scenes: number; draws: number; meshes: number; shaders: number; lights: number; behaviours: number; textures: number } | null;
}

interface PreviewState {
  connected: boolean;
  playing: boolean;
  fps: number;
  captureMs: number;
  viewport: { width: number; height: number };
  compiled: Compiled | null;
}

export const usePreview = create<PreviewState>(() => ({
  connected: false, playing: false, fps: 0, captureMs: 0, viewport: { width: 960, height: 540 }, compiled: null,
}));

type FrameListener = (frame: ImageBitmap) => void;
const listeners = new Set<FrameListener>();
let socket: WebSocket | null = null;
let lastScene: SceneDoc | null = null;
let lastGuid: string | null = null;
let sendQueued = false;
let decoding = false;
let queuedFrame: Blob | null = null;
let latest: ImageBitmap | null = null;

async function decode(blob: Blob): Promise<void> {
  if (decoding) {
    queuedFrame = blob;
    return;
  }
  decoding = true;
  try {
    const bitmap = await createImageBitmap(blob);
    latest?.close();
    latest = bitmap;
    for (const listener of listeners) listener(bitmap);
  } finally {
    decoding = false;
    if (queuedFrame) {
      const next = queuedFrame;
      queuedFrame = null;
      void decode(next);
    }
  }
}

function send(message: unknown): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

export function connectPreview(): void {
  if (socket) return;
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  socket = ws;
  ws.binaryType = "blob";
  ws.onopen = () => {
    usePreview.setState({ connected: true });
    if (lastScene) send({ type: "scene", scene: lastScene, guid: lastGuid });
  };
  ws.onclose = () => {
    usePreview.setState({ connected: false, fps: 0 });
    socket = null;
    setTimeout(connectPreview, 1000);
  };
  ws.onmessage = (event) => {
    if (typeof event.data !== "string") {
      void decode(event.data as Blob);
      return;
    }
    const msg = JSON.parse(event.data);
    if (msg.type === "hello") usePreview.setState({ playing: msg.playing, viewport: msg.viewport });
    else if (msg.type === "stats") usePreview.setState({ fps: msg.fps, captureMs: msg.captureMs });
    else if (msg.type === "playing") usePreview.setState({ playing: msg.on, fps: msg.on ? usePreview.getState().fps : 0 });
    else if (msg.type === "compiled") usePreview.setState({ compiled: msg });
    // The server has changed project, from this window or another: start over in it.
    else if (msg.type === "project") window.location.reload();
  };
}

/**
 * Sends the open document to be compiled and shown, at most once per
 * animation frame. `guid` says which asset it is, so the server can put the
 * project's other scenes beside it for scripts that change scene.
 */
export function pushScene(scene: SceneDoc, guid: string | null): void {
  lastScene = scene;
  lastGuid = guid;
  if (sendQueued) return;
  sendQueued = true;
  requestAnimationFrame(() => {
    sendQueued = false;
    if (lastScene) send({ type: "scene", scene: lastScene, guid: lastGuid });
  });
}

export const setPlaying = (on: boolean) => send({ type: "play", on });
export const sendPointer = (kind: "down" | "move" | "up", x: number, y: number) => send({ type: "pointer", kind, x, y });


/** Browser `KeyboardEvent.code` to the key name the Rive CLI takes, or null. */
export function riveKey(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit\d$/.test(code)) return `key${code.slice(5)}`;
  const named: Record<string, string> = {
    ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down", Space: "space", Enter: "enter",
    Escape: "escape", Tab: "tab", Backspace: "backspace", ShiftLeft: "leftShift", ShiftRight: "rightShift",
    ControlLeft: "leftControl", ControlRight: "rightControl", AltLeft: "leftAlt", AltRight: "rightAlt",
  };
  return named[code] ?? null;
}

export const sendKey = (key: string, phase: "down" | "up") => send({ type: "key", key, phase });

export function onFrame(listener: FrameListener): () => void {
  listeners.add(listener);
  if (latest) listener(latest);
  return () => listeners.delete(listener);
}
