// What the .riv actually draws: frames streamed from the headless Rive
// process, which recompiles on every edit. While playing, pointer input over
// the picture goes to the riv.
import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { onFrame, riveKey, sendKey, sendPointer, usePreview } from "@/lib/preview";

export function RenderView() {
  const canvas = useRef<HTMLCanvasElement>(null);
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
  return (
    <div className="flex h-full w-full flex-col bg-background">
      <div className="flex h-6 shrink-0 items-center gap-3 overflow-hidden border-b px-2 text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
        <span className={connected ? "text-emerald-400" : "text-destructive"}>{connected ? "● live" : "● offline"}</span>
        <span>{viewport.width}×{viewport.height}</span>
        {compiled && <span>compile {compiled.ms.toFixed(0)} ms</span>}
        {compiled?.stats && <span>{compiled.stats.draws} draws · {compiled.stats.lights} lights · {compiled.stats.shaders} shaders · {compiled.stats.textures} textures · {compiled.stats.behaviours} scripts</span>}
        {playing && fps > 0 && <span className="ml-auto">{fps.toFixed(0)} fps · {captureMs.toFixed(0)} ms/frame</span>}
        {!playing && <span className="ml-auto">stopped: scripts run in Play</span>}
      </div>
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
        {failed && (
          <div className="absolute inset-x-4 bottom-4 max-h-[50%] overflow-auto rounded-md border border-destructive/50 bg-background/95 p-2 font-mono text-[11px] whitespace-pre-wrap text-destructive select-text">
            {compiled.errors.join("\n") || "The riv failed to build."}
          </div>
        )}
      </div>
    </div>
  );
}
