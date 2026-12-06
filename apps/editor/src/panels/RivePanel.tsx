// What the project's Rive file holds: the artboards, UI, state machines
// and view models made in the Rive editor, as of the last pull. It is read
// here, not edited: selecting a row describes it in the inspector. A view
// model property that a scene drives or fires carries a mark, since that is
// where the two sides meet.
import type { RiveNode, RiveNodeKind } from "@rive3d/core";
import {
  ArrowDownToLine, Box, ChevronDown, ChevronRight, Circle, Component, Copy, Database, ExternalLink, File, FileCode, Film, Frame,
  Hash, Image, Layers, LayoutGrid, List, LoaderCircle, type LucideIcon, MousePointerClick, Palette, Radio, Rows3, Shapes, Square,
  ToggleLeft, Type, Workflow, Zap,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type RiveView, ago, connectionsTo, openInRive, pullFromRive, useRive } from "@/lib/rive";
import { cn } from "@/lib/utils";
import { selectRive, useEditor } from "@/store/editor";

const ICONS: Record<RiveNodeKind, LucideIcon> = {
  group: Square, artboard: Frame, component: Component, layout: LayoutGrid, scene3d: Box, script: FileCode, nested: Copy, text: Type,
  shape: Shapes, image: Image, node: Square, stateMachine: Workflow, layer: Layers, state: Circle, listener: MousePointerClick,
  animation: Film, viewModel: Database, property: Hash, instance: Rows3, asset: File,
};
const PROPERTY_ICONS: Record<string, LucideIcon> = {
  number: Hash, boolean: ToggleLeft, string: Type, color: Palette, trigger: Zap, list: List, enum: List, image: Image,
};

export function RiveIcon({ node, className }: { node: RiveNode; className?: string }) {
  const viewModel = node.kind === "property" && node.facts.some((f) => f.label === "Holds");
  const Icon = node.kind === "property" ? (viewModel ? Database : PROPERTY_ICONS[node.detail ?? ""] ?? Hash) : ICONS[node.kind];
  return <Icon className={cn("size-3.5 shrink-0 opacity-70", className)} />;
}

/** A state machine starts closed: its insides are for when one goes looking. */
const startsOpen = (node: RiveNode) => node.kind !== "stateMachine";

function Row({ node, depth, rive, open, toggle }: {
  node: RiveNode; depth: number; rive: RiveView; open: (node: RiveNode) => boolean; toggle: (node: RiveNode) => void;
}) {
  const selected = useEditor((s) => s.riveSelected === node.id);
  const isOpen = open(node);
  if (node.kind === "group") {
    return (
      <>
        <button
          type="button"
          className="flex h-6 w-full items-center gap-1 px-1 text-left text-[10px] font-medium tracking-wide text-muted-foreground uppercase hover:text-foreground"
          onClick={() => toggle(node)}
        >
          {isOpen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          {node.name}
          <span className="font-normal opacity-60">{node.children.length}</span>
        </button>
        {isOpen && node.children.map((child) => <Row key={child.id} node={child} depth={depth} rive={rive} open={open} toggle={toggle} />)}
      </>
    );
  }
  const linked = node.kind === "property" ? connectionsTo(rive, node.id) : null;
  const links = linked ? linked.exposures.length + linked.emissions.length : 0;
  return (
    <>
      <div
        role="treeitem"
        aria-selected={selected}
        data-rive-node={node.id}
        onClick={() => selectRive(node.id)}
        className={cn(
          "flex h-[22px] cursor-default items-center gap-1 pr-2 text-xs",
          selected ? "bg-selection text-white" : node.origin === "scene" ? "text-sky-300 hover:bg-accent/60" : "hover:bg-accent/60",
        )}
        style={{ paddingLeft: 4 + depth * 14 }}
      >
        <button
          type="button"
          className={cn("grid size-4 shrink-0 place-items-center", node.children.length === 0 && "invisible")}
          onClick={(event) => {
            event.stopPropagation();
            toggle(node);
          }}
          aria-label={isOpen ? "Collapse" : "Expand"}
        >
          {isOpen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </button>
        <RiveIcon node={node} />
        <span className="truncate">{node.name}</span>
        {node.detail && <span className={cn("min-w-0 shrink-[999] truncate text-[11px]", selected ? "text-white/70" : "text-muted-foreground")}>{node.detail}</span>}
        {links > 0 && (
          <span
            className="ml-auto flex shrink-0 items-center gap-0.5 text-[10px] text-emerald-400"
            title={[
              ...linked!.exposures.map((e) => (e.use === "value"
                ? `Drives ${e.entityName}'s ${e.componentName}, ${e.fieldLabel} (${e.sceneName})`
                : `${e.use === "cause" ? "Causes" : "Is a condition of"} ${e.entityName}'s ${e.componentName} (${e.sceneName})`)),
              ...linked!.emissions.map((e) => `Fired by ${e.entityName}'s ${e.componentName} (${e.sceneName})`),
            ].join("\n")}
          >
            <Radio className="size-3" />{links}
          </span>
        )}
      </div>
      {isOpen && node.children.map((child) => <Row key={child.id} node={child} depth={depth + 1} rive={rive} open={open} toggle={toggle} />)}
    </>
  );
}

export function RivePanel() {
  const payload = useEditor((s) => s.rive);
  const selected = useEditor((s) => s.riveSelected);
  const rive = useRive();
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [pulling, setPulling] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const open = (node: RiveNode) => toggled[node.id] ?? startsOpen(node);
  const toggle = (node: RiveNode) => setToggled((t) => ({ ...t, [node.id]: !(t[node.id] ?? startsOpen(node)) }));

  // A selection made elsewhere, as by a link in the inspector, is opened up to and scrolled to.
  useEffect(() => {
    if (!selected) return;
    const above: Record<string, boolean> = {};
    for (let at = rive.parents.get(selected); at; at = rive.parents.get(at)) above[at] = true;
    setToggled((t) => (Object.keys(above).every((id) => t[id] === true) ? t : { ...t, ...above }));
    requestAnimationFrame(() => list.current?.querySelector(`[data-rive-node="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: "nearest" }));
  }, [selected, rive.parents]);

  if (!payload) return <div className="p-3 text-muted-foreground">Reading the Rive file…</div>;
  if (!payload.outline) {
    return (
      <div className="space-y-2 p-3 text-muted-foreground">
        <p className="text-foreground">{payload.problem ? "The Rive file could not be read" : "Nothing from Rive yet"}</p>
        {payload.problem ? <p className="select-text">{payload.problem}</p> : (
          <p>
            UI, animation and state machines are made around the 3D scenes in the Rive editor. Link the project to a Rive file
            with File, Rive editor…, and what is made there is listed here after a pull.
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-7 shrink-0 items-center gap-1 border-b pr-1 pl-2">
        <span
          className="min-w-0 flex-1 truncate text-muted-foreground"
          title={payload.syncedAt ? `As of ${new Date(payload.syncedAt).toLocaleString()}. What is made in Rive after that shows up with the next pull.` : undefined}
        >
          {payload.linked ? `Synced ${payload.syncedAt ? ago(payload.syncedAt) : "never"}` : "Not linked to a Rive file"}
        </span>
        {payload.linked && (
          <>
            <Button
              variant="ghost" size="icon-xs" aria-label="Pull from Rive" title="Pull from Rive: bring in what was made there since" disabled={pulling}
              onClick={async () => {
                setPulling(true);
                await pullFromRive();
                setPulling(false);
              }}
            >
              {pulling ? <LoaderCircle className="animate-spin" /> : <ArrowDownToLine />}
            </Button>
            <Button variant="ghost" size="icon-xs" aria-label="Open in Rive" title="Open the file in the Rive editor, to change any of this" onClick={() => void openInRive()}>
              <ExternalLink />
            </Button>
          </>
        )}
      </div>
      <div
        ref={list}
        role="tree"
        className="min-h-0 flex-1 overflow-auto py-1"
        onClick={(event) => {
          if (event.target === event.currentTarget) selectRive(null);
        }}
      >
        {rive.roots.map((root) => <Row key={root.id} node={root} depth={0} rive={rive} open={open} toggle={toggle} />)}
      </div>
    </div>
  );
}
