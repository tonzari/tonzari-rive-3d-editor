import { DockviewReact, type DockviewReadyEvent, type IDockviewPanelProps } from "dockview-react";
import { FlaskConical, Hammer, Move3d, Play, Redo2, Rotate3d, Save, Scaling, Square, Undo2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { BuildDialog } from "@/BuildDialog";
import { api } from "@/lib/api";
import { connectPreview, setPlaying, usePreview } from "@/lib/preview";
import { cn } from "@/lib/utils";
import { Console } from "@/panels/Console";
import { Hierarchy } from "@/panels/Hierarchy";
import { Inspector } from "@/panels/Inspector";
import { ProjectPanel } from "@/panels/ProjectPanel";
import { RenderView } from "@/panels/RenderView";
import { SceneView } from "@/panels/SceneView";
import {
  type GizmoMode, deleteEntity, duplicateEntity, loadProject, redo, saveScene, setGizmo, switchTo, undo,
  useEditor,
} from "@/store/editor";

const panels: Record<string, React.FunctionComponent<IDockviewPanelProps>> = {
  hierarchy: () => <Hierarchy />,
  scene: () => <SceneView />,
  render: () => <RenderView />,
  inspector: () => <Inspector />,
  project: () => <ProjectPanel />,
  console: () => <Console />,
};

function layout(event: DockviewReadyEvent): void {
  const { api: dock } = event;
  dock.addPanel({ id: "scene", component: "scene", title: "Scene" });
  dock.addPanel({ id: "render", component: "render", title: "Riv Render", position: { referencePanel: "scene", direction: "right" } });
  dock.addPanel({ id: "project", component: "project", title: "Project", position: { direction: "below" }, initialHeight: 230 });
  dock.addPanel({ id: "console", component: "console", title: "Console", position: { referencePanel: "project" }, inactive: true });
  dock.addPanel({ id: "hierarchy", component: "hierarchy", title: "Hierarchy", position: { direction: "left" }, initialWidth: 230 });
  dock.addPanel({ id: "inspector", component: "inspector", title: "Inspector", position: { direction: "right" }, initialWidth: 310 });
  // Sizes given while panels are still being added get redistributed, so
  // set them once the whole layout exists.
  requestAnimationFrame(() => {
    dock.getPanel("hierarchy")?.group.api.setSize({ width: 240 });
    dock.getPanel("inspector")?.group.api.setSize({ width: 320 });
    dock.getPanel("project")?.group.api.setSize({ height: 240 });
    const scene = dock.getPanel("scene")?.group;
    const render = dock.getPanel("render")?.group;
    if (scene && render) {
      const half = (scene.api.width + render.api.width) / 2;
      scene.api.setSize({ width: half });
    }
    dock.getPanel("scene")?.api.setActive();
  });
}

const GIZMOS: Array<{ mode: GizmoMode; icon: typeof Move3d; label: string; key: string }> = [
  { mode: "translate", icon: Move3d, label: "Move", key: "W" },
  { mode: "rotate", icon: Rotate3d, label: "Rotate", key: "E" },
  { mode: "scale", icon: Scaling, label: "Scale", key: "R" },
];

function Toolbar() {
  const project = useEditor((s) => s.project);
  const sceneGuid = useEditor((s) => s.sceneGuid);
  const dirty = useEditor((s) => s.dirty);
  const gizmo = useEditor((s) => s.gizmo);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const playing = usePreview((s) => s.playing);
  const [buildOpen, setBuildOpen] = useState(false);
  const scenes = (project?.assets ?? []).filter((a) => a.type === "scene");
  // A prefab open for editing sits in the list beside the scenes, to get back from.
  const openPrefab = (project?.assets ?? []).find((a) => a.guid === sceneGuid && a.type === "prefab");

  return (
    <header className="flex h-9 shrink-0 items-center gap-1 border-b bg-panel px-2">
      <span className="pr-1 font-semibold">{project?.name ?? "Rive 3D"}</span>
      <select
        aria-label="Scene"
        className="h-6 max-w-44 cursor-pointer rounded-sm border border-input bg-background px-1.5 text-xs outline-none"
        value={sceneGuid ?? ""}
        onChange={(event) => void switchTo(event.target.value)}
      >
        {openPrefab && <option value={openPrefab.guid}>{openPrefab.name} (prefab)</option>}
        {scenes.map((scene) => <option key={scene.guid} value={scene.guid}>{scene.name}</option>)}
      </select>
      <Button variant="ghost" size="sm" disabled={!dirty} onClick={() => void saveScene()} title={openPrefab ? "Save the prefab, which changes every scene that uses it (⌘S)" : "Save scene (⌘S)"}>
        <Save /> Save{dirty && <span className="size-1.5 rounded-full bg-amber-400" />}
      </Button>
      <div className="mx-1 h-4 w-px bg-input" />
      <Button variant="ghost" size="icon-sm" disabled={!canUndo} onClick={undo} aria-label="Undo" title="Undo (⌘Z)"><Undo2 /></Button>
      <Button variant="ghost" size="icon-sm" disabled={!canRedo} onClick={redo} aria-label="Redo" title="Redo (⇧⌘Z)"><Redo2 /></Button>
      <div className="mx-1 h-4 w-px bg-input" />
      {GIZMOS.map(({ mode, icon: Icon, label, key }) => (
        <Button
          key={mode}
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-pressed={gizmo === mode}
          title={`${label} (${key})`}
          className={cn(gizmo === mode && "bg-accent text-foreground")}
          onClick={() => setGizmo(mode)}
        >
          <Icon />
        </Button>
      ))}
      <div className="mx-auto flex items-center gap-1">
        <Button variant={playing ? "default" : "secondary"} size="sm" onClick={() => setPlaying(!playing)} title="Run the riv in real time in Riv Render">
          {playing ? <><Square /> Stop</> : <><Play /> Play</>}
        </Button>
      </div>
      <Button
        variant="ghost"
        size="sm"
        title="Open the newest built .riv in the test page: a container to resize, and what an app can reach in the file"
        render={<a href={api.buildTestUrl()} target="_blank" rel="noreferrer" />}
      >
        <FlaskConical /> Test page
      </Button>
      <Button variant="secondary" size="sm" disabled={!project} onClick={() => setBuildOpen(true)} title="Build the project, or the open scene, into a .riv file">
        <Hammer /> Build .riv
      </Button>
      {buildOpen && <BuildDialog onClose={() => setBuildOpen(false)} />}
    </header>
  );
}

function useShortcuts(): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable]")) return;
      // Keys typed into the playing riv are the riv's, not editor shortcuts.
      if (target.closest("[data-riv-input]") && usePreview.getState().playing && !event.metaKey && !event.ctrlKey) return;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      const { selectedId } = useEditor.getState();
      if (mod && key === "s") { event.preventDefault(); void saveScene(); }
      else if (mod && key === "z") { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
      else if (mod && key === "d" && selectedId) { event.preventDefault(); duplicateEntity(selectedId); }
      else if ((key === "delete" || key === "backspace") && selectedId) { event.preventDefault(); deleteEntity(selectedId); }
      else if (!mod && key === "w") setGizmo("translate");
      else if (!mod && key === "e") setGizmo("rotate");
      else if (!mod && key === "r") setGizmo("scale");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

export function App() {
  const error = useEditor((s) => s.error);
  const ready = useEditor((s) => s.project !== null);
  useShortcuts();
  useEffect(() => {
    void loadProject();
    connectPreview();
  }, []);

  if (error) {
    return (
      <div className="grid h-full place-items-center p-8 text-center">
        <div className="max-w-md space-y-2">
          <p className="text-sm font-medium">The editor server is not answering</p>
          <p className="text-muted-foreground select-text">{error}</p>
          <p className="text-muted-foreground">Start it with <code className="rounded-sm bg-muted px-1">pnpm dev</code> in the repository root, then reload.</p>
        </div>
      </div>
    );
  }
  if (!ready) return <div className="grid h-full place-items-center text-muted-foreground">Loading project…</div>;
  return (
    <div className="flex h-full flex-col">
      <Toolbar />
      <div className="min-h-0 flex-1">
        <DockviewReact className="dockview-theme-rive3d" components={panels} onReady={layout} />
      </div>
    </div>
  );
}
