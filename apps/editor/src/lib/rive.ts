// The Rive outline as the panels read it: nodes by id, and for each view
// model property what the scenes connect to it.
import {
  FIELD_PROPERTY_KIND, type RiveNode, type RiveProperty, type RivePropertyKind, type SceneConnections, type SceneEmission,
  type SceneExposure, sceneConnections,
} from "@rive3d/core";
import { useMemo } from "react";
import { api } from "@/lib/api";
import { showPanel } from "@/lib/dock";
import { logMessage, select, selectRive, setProject, switchTo, useEditor } from "@/store/editor";

/** Ids of rows for properties the scenes expose which the Rive file does not have yet. */
export const PENDING = "pending:";

export interface RiveView {
  /** The outline's groups, with a row added for each property a push would add. */
  roots: RiveNode[];
  nodes: Map<string, RiveNode>;
  parents: Map<string, string>;
  /** Properties a script can reach from the main view model, by path. */
  byPath: Map<string, RiveProperty>;
  /** The paths that lead to each property node. One of a component's has a path per place the component is used. */
  pathsOf: Map<string, string[]>;
  connections: SceneConnections;
}

/**
 * What the scenes connect to the view model: the saved scenes of the build
 * list, with the open scene as it stands in the editor, saved or not.
 */
function useConnections(): SceneConnections {
  const saved = useEditor((s) => s.rive?.connections);
  const view = useEditor((s) => (s.docType === "scene" ? s.view : null));
  const guid = useEditor((s) => s.sceneGuid);
  const name = useEditor((s) => (s.sceneGuid ? s.assetIndex.get(s.sceneGuid)?.name : undefined));
  const components = useEditor((s) => s.project?.components);
  return useMemo(() => {
    const open = view && guid ? sceneConnections({ guid, name: name ?? "Scene" }, view, (type) => components?.[type]) : null;
    const others = <T extends { scene: string }>(list: T[] | undefined) => (list ?? []).filter((c) => !open || c.scene !== guid);
    return {
      exposures: [...others<SceneExposure>(saved?.exposures), ...(open?.exposures ?? [])],
      emissions: [...others<SceneEmission>(saved?.emissions), ...(open?.emissions ?? [])],
    };
  }, [saved, view, guid, name, components]);
}

export function useRive(): RiveView {
  const outline = useEditor((s) => s.rive?.outline ?? null);
  const connections = useConnections();
  return useMemo(() => {
    const out: RiveView = { roots: [], nodes: new Map(), parents: new Map(), byPath: new Map(), pathsOf: new Map(), connections };
    if (!outline) return out;
    for (const property of outline.properties) {
      if (!out.byPath.has(property.path)) out.byPath.set(property.path, property);
      out.pathsOf.set(property.node, [...(out.pathsOf.get(property.node) ?? []), property.path]);
    }

    // Names the scenes use that the file lacks: the next push adds them.
    const pending = new Map<string, RivePropertyKind>();
    // A condition adds nothing: what it looks at has to be there already.
    for (const e of connections.exposures) {
      if (e.use !== "condition" && !e.property.includes("/") && !out.byPath.has(e.property)) pending.set(e.property, FIELD_PROPERTY_KIND[e.fieldType] ?? "other");
    }
    for (const e of connections.emissions) if (!out.byPath.has(e.event) && !pending.has(e.event)) pending.set(e.event, "trigger");
    const added: RiveNode[] = [...pending].map(([name, kind]) => ({
      id: PENDING + name, kind: "property", type: "", name, detail: kind, origin: "scene", children: [],
      facts: [{ label: "Status", value: "Not in the Rive file yet. The next push adds it, and then it can be used in the Rive editor." }],
    }));
    for (const node of added) out.pathsOf.set(node.id, [node.name]);
    const withPending = (node: RiveNode): RiveNode => {
      if (node.id === outline.mainViewModel && added.length > 0) {
        const last = node.children.findLastIndex((c) => c.kind === "property");
        return { ...node, children: [...node.children.slice(0, last + 1), ...added, ...node.children.slice(last + 1)] };
      }
      return node.kind === "group" ? { ...node, children: node.children.map(withPending) } : node;
    };
    out.roots = outline.roots.map(withPending);

    const visit = (node: RiveNode, parent: string | null) => {
      out.nodes.set(node.id, node);
      if (parent) out.parents.set(node.id, parent);
      for (const child of node.children) visit(child, node.id);
    };
    for (const root of out.roots) visit(root, null);
    return out;
  }, [outline, connections]);
}

/** The exposures and emissions that reach a property node, by any of its paths. */
export function connectionsTo(rive: RiveView, node: string): SceneConnections {
  const paths = rive.pathsOf.get(node) ?? [];
  return {
    exposures: rive.connections.exposures.filter((e) => paths.includes(e.property)),
    emissions: rive.connections.emissions.filter((e) => paths.includes(e.event)),
  };
}

/** Selects a node of the outline and brings the panel that lists it forward. */
export function showRiveNode(id: string): void {
  selectRive(id);
  showPanel("rive");
}

/** Selects an entity, opening the scene it is in first. */
export async function showEntity(scene: string, entity: string): Promise<void> {
  await switchTo(scene);
  if (useEditor.getState().sceneGuid !== scene) return;
  select(entity);
  showPanel("hierarchy");
}

export async function openInRive(): Promise<void> {
  try {
    window.open((await api.riveOpen()).url, "_blank", "noreferrer");
  } catch (error) {
    logMessage("error", `Could not open the Rive file: ${(error as Error).message}`);
  }
}

/** Brings what was made in Rive since into the project, and the outline with it. */
export async function pullFromRive(): Promise<boolean> {
  try {
    const result = await api.rivePull();
    setProject(result.project);
    if (result.ok) logMessage("info", "Pulled from Rive.");
    else logMessage("error", `The pull did not go through. Nothing in the project changed.\n${result.log.join("\n")}`);
    for (const note of result.notes) logMessage("warning", note);
    return result.ok;
  } catch (error) {
    logMessage("error", `The pull did not go through: ${(error as Error).message}`);
    return false;
  }
}

/** "3 h ago", for when the Rive folder last took in the file. */
export function ago(time: number, now = Date.now()): string {
  const minutes = Math.round((now - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}
