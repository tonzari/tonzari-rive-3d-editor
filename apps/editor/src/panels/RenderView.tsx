// What the .riv actually draws: frames streamed from the headless Rive
// process, which recompiles on every edit. While playing, pointer input over
// the picture goes to the riv.
import { useEffect, useRef, useState } from "react";
import { ChevronDown, ExternalLink } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { onFrame, riveKey, sendKey, sendPointer, usePreview } from "@/lib/preview";

const STATS_KEY = "rive3d.renderView.stats";

export function RenderView() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [showStats, setShowStats] = useState(() => localStorage.getItem(STATS_KEY) === "1");
  const toggleStats = () => {
    localStorage.setItem(STATS_KEY, showStats ? "0" : "1");
    setShowStats(!showStats);
  };
  // Rive draws its status bar only in its own window, never into the frames shown here.
  const [windowError, setWindowError] = useState<string | null>(null);
  const openWindow = () => {
    setWindowError(null);
    api.riveWindow().catch((error: Error) => setWindowError(error.message));
  };
  const { connected, playing, fps, captureMs, viewport, compiled } = usePreview();

  useEffect(() => onFrame((frame) => {
    const el = canvas.current;
    if (!el) return;
    if (el.width !== frame.width || el.height !== frame.height) {
      el.width = frame.width;
      el.height = frame.height;
    }
    el.getContext("2d")!.drawImage(frame, 0, 0);
  }), []);

  const pointer = (kind: "down" | "move" | "up") => (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!playing || (kind === "move" && event.buttons === 0)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (kind === "down") {
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.focus();
    }
    sendPointer(kind, ((event.clientX - rect.left) / rect.width) * viewport.width, ((event.clientY - rect.top) / rect.height) * viewport.height);
  };

  // While playing, the focused picture takes the keyboard for the riv.
  const key = (phase: "down" | "up") => (event: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!playing || event.metaKey || event.repeat) return;
    const name = riveKey(event.code);
    if (!name) return;
    event.preventDefault();
    event.stopPropagation();
    sendKey(name, phase);
  };

  const failed = compiled && !compiled.ok;
  const stats: Array<[string, string]> = [["Size", `${viewport.width}×${viewport.height}`]];
  if (compiled) stats.push(["Compile", `${compiled.ms.toFixed(0)} ms`]);
  if (compiled?.stats) {
    const { draws, lights, shaders, textures, behaviours } = compiled.stats;
    stats.push(["Draws", `${draws}`], ["Lights", `${lights}`], ["Shaders", `${shaders}`], ["Textures", `${textures}`], ["Scripts", `${behaviours}`]);
  }
  // Scripts only run in Play, so there is no frame rate to show while stopped.
  if (playing && fps > 0) stats.push(["Frame rate", `${fps.toFixed(0)} fps`], ["Frame time", `${captureMs.toFixed(0)} ms`]);
  else if (!playing) stats.push(["Playback", "stopped"]);
  return (
    <div className="flex h-full w-full flex-col bg-background">
      <div className="relative grid min-h-0 flex-1 place-items-center p-2">
        <canvas
          ref={canvas}
          width={viewport.width}
          height={viewport.height}
          tabIndex={0}
          data-riv-input
          aria-label="Riv render. While playing, click it to send it the pointer and keyboard."
          className={cn("max-h-full max-w-full border bg-black outline-none", playing && "focus:border-primary")}
          onKeyDown={key("down")}
          onKeyUp={key("up")}
          style={{ aspectRatio: `${viewport.width} / ${viewport.height}` }}
          onPointerDown={pointer("down")}
          onPointerMove={pointer("move")}
          onPointerUp={pointer("up")}
        />
        <div className="absolute top-2 right-2 z-10 flex items-start gap-1.5 text-[11px]">
          {/* Only while the server's preview socket is down; it retries every second. */}
          {!connected && (
            <div role="status" className="flex h-6 items-center gap-1.5 rounded-md bg-black/10 px-2 text-destructive">
              <span className="size-1.5 rounded-full bg-destructive" />
              Offline
            </div>
          )}
          {windowError && <div role="alert" className="flex h-6 items-center rounded-md bg-black/10 px-2 text-destructive">{windowError}</div>}
          <button
            type="button"
            disabled={!compiled?.ok}
            title="Open this riv in Rive's own window, which plays it with Rive's status bar: frame rate, advance and record times, script heap, memory"
            className="flex h-6 cursor-default items-center gap-1.5 rounded-md bg-black/10 px-2 text-white/70 outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
            onClick={openWindow}
          >
            Rive window
            <ExternalLink className="size-3" />
          </button>
          <div className="rounded-md bg-black/10 text-white/70">
          <button
            type="button"
            aria-expanded={showStats}
            title={showStats ? "Hide stats" : "Show stats"}
            className="flex h-6 w-full cursor-default items-center justify-end gap-1.5 rounded-md px-2 outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-ring/50"
            onClick={toggleStats}
          >
            Stats
            <ChevronDown className={cn("size-3 transition-transform", showStats && "rotate-180")} />
          </button>
          {showStats && (
            <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 border-t border-white/10 px-2 py-1.5 whitespace-nowrap tabular-nums">
              {stats.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt>{label}</dt>
                  <dd className="text-right text-white">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          </div>
        </div>
        {failed && (
          <div className="absolute inset-x-4 bottom-4 max-h-[50%] overflow-auto rounded-md border border-destructive/50 bg-background/95 p-2 font-mono text-[11px] whitespace-pre-wrap text-destructive select-text">
            {compiled.errors.join("\n") || "The riv failed to build."}
          </div>
        )}
      </div>
    </div>
  );
}
