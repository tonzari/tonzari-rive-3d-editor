import { DockviewReact, type DockviewReadyEvent, type IDockviewPanelHeaderProps, type IDockviewPanelProps } from "dockview-react";
import { Play, Square, X } from "lucide-react";
import { Suspense, lazy, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { BuildDialog } from "@/BuildDialog";
import { RiveDialog } from "@/RiveDialog";
import { MenuBar } from "@/MenuBar";
import { setDock } from "@/lib/dock";
import { connectPreview, setPlaying, usePreview } from "@/lib/preview";
import { Console } from "@/panels/Console";
import { Hierarchy } from "@/panels/Hierarchy";
import { Inspector } from "@/panels/Inspector";
import { ProjectPanel } from "@/panels/ProjectPanel";
import { RenderView } from "@/panels/RenderView";
import { RivePanel } from "@/panels/RivePanel";
import { SceneView } from "@/panels/SceneView";
import {
  deleteEntity, duplicateEntity, loadProject, redo, saveScene, setGizmo, switchTo, undo,
  useEditor,
} from "@/store/editor";

// Monaco comes with it, so it is fetched when the first shader is opened.
const ShaderPanel = lazy(() => import("@/panels/ShaderPanel"));

/** The tab of a panel that comes and goes, such as a shader's: its title and a close button. */
function ClosableTab({ api }: IDockviewPanelHeaderProps) {
  const [title, setTitle] = useState(api.title ?? "");
  useEffect(() => {
    const listening = api.onDidTitleChange((event) => setTitle(event.title));
    return () => listening.dispose();
  }, [api]);
  const close = () => {
    if (!title.endsWith("•") || window.confirm(`Close ${title.replace(/ •$/, "")} without saving its changes?`)) api.close();
  };
  return (
    <div className="flex h-full items-center gap-1.5">
      <span>{title}</span>
      <button
        type="button"
        aria-label={`Close ${title}`}
        className="grid size-4 place-items-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => { event.stopPropagation(); close(); }}
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

const tabs = { closable: ClosableTab };

const panels: Record<string, React.FunctionComponent<IDockviewPanelProps>> = {
  shader: (props) => (
    <Suspense fallback={<div className="grid h-full place-items-center text-muted-foreground">Loading the code editor…</div>}>
      <ShaderPanel {...props} />
    </Suspense>
  ),
  hierarchy: () => <Hierarchy />,
  rive: () => <RivePanel />,
  scene: () => <SceneView />,
  render: () => <RenderView />,
  inspector: () => <Inspector />,
  project: () => <ProjectPanel />,
  console: () => <Console />,
};

function layout(event: DockviewReadyEvent): void {
  const { api: dock } = event;
  setDock(dock);
  dock.addPanel({ id: "scene", component: "scene", title: "Scene" });
  dock.addPanel({ id: "render", component: "render", title: "Riv Render", position: { referencePanel: "scene", direction: "right" } });
  dock.addPanel({ id: "project", component: "project", title: "Project", position: { direction: "below" }, initialHeight: 230 });
  dock.addPanel({ id: "console", component: "console", title: "Console", position: { referencePanel: "project" }, inactive: true });
  dock.addPanel({ id: "hierarchy", component: "hierarchy", title: "Hierarchy", position: { direction: "left" }, initialWidth: 230 });
  dock.addPanel({ id: "rive", component: "rive", title: "Rive", position: { referencePanel: "hierarchy" }, inactive: true });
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

function Toolbar() {
  const project = useEditor((s) => s.project);
  const sceneGuid = useEditor((s) => s.sceneGuid);
  const dirty = useEditor((s) => s.dirty);
  const playing = usePreview((s) => s.playing);
  const [buildOpen, setBuildOpen] = useState(false);
  const [riveOpen, setRiveOpen] = useState(false);
  const scenes = (project?.assets ?? []).filter((a) => a.type === "scene");
  // A prefab open for editing sits in the list beside the scenes, to get back from.
  const openPrefab = (project?.assets ?? []).find((a) => a.guid === sceneGuid && a.type === "prefab");

  return (
    <header className="relative flex h-10 shrink-0 items-center gap-1 border-b bg-[oklch(0.11_0.004_260)] px-2.5">
      <MenuBar onBuild={() => setBuildOpen(true)} onRive={() => setRiveOpen(true)} />
      {/* What plays and the button that plays it, as one pair. */}
      <div className="absolute left-1/2 flex -translate-x-1/2 items-center gap-1">
        <select
          aria-label="Scene"
          className="h-7 max-w-44 cursor-pointer rounded-[min(var(--radius-md),12px)] border border-transparent bg-secondary px-2 text-[0.8rem] font-medium text-secondary-foreground outline-none hover:bg-secondary/80 focus-visible:border-ring"
          value={sceneGuid ?? ""}
          onChange={(event) => void switchTo(event.target.value)}
        >
          {openPrefab && <option value={openPrefab.guid}>{openPrefab.name} (prefab)</option>}
          {scenes.map((scene) => <option key={scene.guid} value={scene.guid}>{scene.name}</option>)}
        </select>
        {dirty && <span className="absolute -left-3 size-1.5 rounded-full bg-amber-400" role="status" aria-label="Unsaved changes" title="Unsaved changes: File, Save (⌘S)" />}
        <Button variant={playing ? "default" : "secondary"} size="sm" onClick={() => setPlaying(!playing)} title="Run the riv in real time in Riv Render">
          {playing ? <><Square /> Stop</> : <><Play /> Play</>}
        </Button>
      </div>
      {buildOpen && <BuildDialog onClose={() => setBuildOpen(false)} />}
      {riveOpen && <RiveDialog onClose={() => setRiveOpen(false)} />}
    </header>
  );
}

function useShortcuts(): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable], [data-shader-editor]")) return;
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
  const projectName = useEditor((s) => s.project?.name);
  useEffect(() => {
    document.title = projectName ? `${projectName} · Rive 3D Editor` : "Rive 3D Editor";
  }, [projectName]);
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
        <DockviewReact className="dockview-theme-rive3d" components={panels} tabComponents={tabs} onReady={layout} />
      </div>
    </div>
  );
}
