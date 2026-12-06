// Editor messages and the latest compile's warnings and errors.
import { useEffect, useRef } from "react";
import { usePreview } from "@/lib/preview";
import { cn } from "@/lib/utils";
import { useEditor } from "@/store/editor";

const COLORS = { info: "text-foreground", warning: "text-amber-300", error: "text-destructive" };

export function Console() {
  const log = useEditor((s) => s.log);
  const compiled = usePreview((s) => s.compiled);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Newer browsers return a promise here, which an effect must not return.
    end.current?.scrollIntoView();
  }, [log.length]);
  const live = [
    ...(compiled?.errors ?? []).map((text) => ({ level: "error" as const, text })),
    ...(compiled?.warnings ?? []).map((text) => ({ level: "warning" as const, text })),
  ];
  return (
    <div className="h-full overflow-auto p-2 font-mono text-[11px] leading-relaxed select-text">
      {live.length > 0 && (
        <div className="mb-2 border-b pb-2">
          <div className="pb-0.5 font-sans text-muted-foreground">Current scene</div>
          {live.map((entry, i) => <div key={i} className={cn("whitespace-pre-wrap", COLORS[entry.level])}>{entry.text}</div>)}
        </div>
      )}
      {log.map((entry, i) => (
        <div key={i} className={cn("whitespace-pre-wrap", COLORS[entry.level])}>
          <span className="text-muted-foreground">{new Date(entry.time).toLocaleTimeString()} </span>
          {entry.text}
        </div>
      ))}
      {log.length === 0 && live.length === 0 && <div className="font-sans text-muted-foreground">No messages.</div>}
      <div ref={end} />
    </div>
  );
}
