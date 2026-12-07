// Ways to set a number: a box to type in, a label to drag sideways, and a
// slider, plain or with stops.
import { useRef, useState } from "react";
import { cn } from "@/lib/utils";

export const inputClass =
  "h-[22px] w-full min-w-0 rounded-sm border border-input bg-background px-1.5 text-xs tabular-nums outline-none focus:border-ring";

const tidy = (n: number) => Math.round(n * 10000) / 10000;

export interface NumberLimits {
  step?: number;
  min?: number;
  max?: number;
}

export interface Scrub extends NumberLimits {
  value: number;
  onChange: (value: number) => void;
}

/** How many pixels of dragging make one step. */
const SCRUB_PIXELS = 2;
/** A press that moves less than this is a click, not a drag. */
const SCRUB_SLACK = 3;

/**
 * Handlers that make an element change a number when dragged sideways: one
 * step for every two pixels, ten with Shift held and a tenth with Alt.
 */
export function useScrub({ value, onChange, step = 0.1, min, max }: Scrub) {
  const drag = useRef<{ x: number; value: number; sent: number; moved: boolean } | null>(null);
  // The click that ends a drag is not a click on the label.
  const dragged = useRef(false);
  const clamp = (n: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
  return {
    onPointerDown(event: React.PointerEvent<HTMLElement>) {
      if (event.button !== 0) return;
      dragged.current = false;
      drag.current = { x: event.clientX, value, sent: value, moved: false };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event: React.PointerEvent<HTMLElement>) {
      const state = drag.current;
      if (!state) return;
      const dx = event.clientX - state.x;
      if (!state.moved && Math.abs(dx) < SCRUB_SLACK) return;
      state.moved = true;
      dragged.current = true;
      state.x = event.clientX;
      const grain = step * (event.shiftKey ? 10 : event.altKey ? 0.1 : 1);
      // Clamped as it goes, so that dragging past a limit leaves nothing to drag back through.
      state.value = clamp(state.value + (dx / SCRUB_PIXELS) * grain);
      const next = clamp(tidy(Math.round(state.value / grain) * grain));
      if (next !== state.sent) {
        state.sent = next;
        onChange(next);
      }
    },
    onPointerUp(event: React.PointerEvent<HTMLElement>) {
      drag.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    },
    onPointerCancel() {
      drag.current = null;
    },
    onClick(event: React.MouseEvent) {
      if (dragged.current) event.preventDefault();
    },
  };
}

/** A label that changes its number when dragged sideways. */
export function ScrubLabel({ scrub, className, title, children }: {
  scrub: Scrub; className?: string; title?: string; children: React.ReactNode;
}) {
  return (
    <span
      {...useScrub(scrub)}
      className={cn("cursor-ew-resize touch-none select-none", className)}
      title={`${title ? `${title}\n` : ""}Drag to change. Shift: faster, Alt: finer.`}
    >
      {children}
    </span>
  );
}

/** A number box that commits on Enter or blur and steps with the arrow keys. Its label, if it has one, drags. */
export function NumberInput({ value, onChange, step = 0.1, min, max, label, className }: NumberLimits & {
  value: number; onChange: (value: number) => void; label?: string; className?: string;
}) {
  const [text, setText] = useState<string | null>(null);
  const clamp = (n: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
  const commit = () => {
    if (text !== null) {
      const parsed = Number(text);
      if (text.trim() !== "" && Number.isFinite(parsed)) onChange(clamp(parsed));
      setText(null);
    }
  };
  return (
    <label className={cn("flex min-w-0 flex-1 items-center gap-1", className)}>
      {label && (
        <ScrubLabel scrub={{ value, onChange, step, min, max }} className="w-2.5 shrink-0 text-[10px] text-muted-foreground uppercase">
          {label}
        </ScrubLabel>
      )}
      <input
        className={inputClass}
        inputMode="decimal"
        value={text ?? String(Math.round(value * 1000) / 1000)}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") setText(null);
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const delta = (event.key === "ArrowUp" ? step : -step) * (event.shiftKey ? 10 : 1);
            onChange(clamp(Math.round((value + delta) * 1000) / 1000));
            setText(null);
          }
        }}
      />
    </label>
  );
}

/** Whether a number with these settings gets a slider. */
export function hasSlider({ slider, stops, min, max }: NumberLimits & { slider?: boolean; stops?: number[] }): boolean {
  return (stops?.length ?? 0) >= 2 || (slider === true && min !== undefined && max !== undefined && max > min);
}

/**
 * A slider from `min` to `max`, or over `stops`: values marked along it at
 * even distances, whatever lies between them, so that f-numbers or focal
 * lengths spread out as a lens ring has them. With `snap` it lands only on
 * the stops, and holding Alt does the opposite of `snap`.
 */
export function NumberSlider({ value, onChange, min = 0, max = 1, step, stops, snap = true, label }: NumberLimits & {
  value: number; onChange: (value: number) => void; stops?: number[]; snap?: boolean; label?: string;
}) {
  const track = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const marks = stops && stops.length >= 2 ? stops : null;
  const last = marks ? marks.length - 1 : 1;
  const low = marks ? marks[0] : min;
  const high = marks ? marks[last] : max;

  /** Where a value sits along the slider, from 0 to 1. */
  const place = (n: number): number => {
    const v = Math.min(high, Math.max(low, n));
    if (!marks) return high > low ? (v - low) / (high - low) : 0;
    let i = 0;
    while (i < last - 1 && v > marks[i + 1]) i++;
    return (i + (v - marks[i]) / (marks[i + 1] - marks[i] || 1)) / last;
  };
  const valueAt = (t: number, snapped: boolean): number => {
    if (!marks) {
      const v = low + t * (high - low);
      return tidy(step ? Math.min(high, Math.max(low, low + Math.round((v - low) / step) * step)) : Math.round(v * 1000) / 1000);
    }
    if (snapped) return marks[Math.round(t * last)];
    const i = Math.min(last - 1, Math.floor(t * last));
    const v = marks[i] + (t * last - i) * (marks[i + 1] - marks[i]);
    // Fine enough for the narrowest gap between two stops of the pair.
    const grain = step ?? Math.pow(10, Math.floor(Math.log10(Math.max(marks[i + 1] - marks[i], 1e-6))) - 1);
    return tidy(Math.round(v / grain) * grain);
  };
  const send = (next: number) => {
    if (next !== value) onChange(next);
  };
  const fromPointer = (event: React.PointerEvent) => {
    const box = track.current!.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    send(valueAt(t, marks !== null && snap !== event.altKey));
  };
  const at = place(value);
  return (
    <div
      ref={track}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={low}
      aria-valuemax={high}
      aria-valuenow={value}
      title={marks ? `Hold Alt to ${snap ? "move freely between the marks" : "land on the marks"}` : undefined}
      className="group relative h-[22px] min-w-0 flex-[2] cursor-pointer touch-none outline-none select-none"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        dragging.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        fromPointer(event);
      }}
      onPointerMove={(event) => dragging.current && fromPointer(event)}
      onPointerUp={() => (dragging.current = false)}
      onPointerCancel={() => (dragging.current = false)}
      onKeyDown={(event) => {
        const way = event.key === "ArrowRight" || event.key === "ArrowUp" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowDown" ? -1 : 0;
        if (way === 0) return;
        event.preventDefault();
        event.stopPropagation();
        if (marks && snap !== event.altKey) {
          // The next stop that way, from wherever between two the value is.
          const index = way > 0 ? marks.findIndex((m) => m > value) : marks.findLastIndex((m) => m < value);
          if (index >= 0) send(marks[index]);
        } else {
          const stride = (step ?? (high - low) / 100) * (event.shiftKey ? 10 : 1);
          send(tidy(Math.min(high, Math.max(low, value + way * stride))));
        }
      }}
    >
      <div className="absolute inset-x-1.5 top-1/2 h-1 -translate-y-1/2 rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary/70" style={{ width: `${at * 100}%` }} />
        {marks?.map((mark, i) => (
          <span
            key={i}
            className={cn("absolute top-1/2 h-2 w-px -translate-x-1/2 -translate-y-1/2", mark <= value ? "bg-primary" : "bg-muted-foreground/50")}
            style={{ left: `${(i / last) * 100}%` }}
          />
        ))}
        <span
          className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-ring bg-white ring-ring/50 group-hover:ring-3 group-focus-visible:ring-3"
          style={{ left: `${at * 100}%` }}
        />
      </div>
    </div>
  );
}
