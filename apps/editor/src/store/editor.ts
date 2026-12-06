// The editor's state: the project, the open scene, the selection and the
// undo history. Every change to the scene goes through `edit`, which also
// sends the scene to the riv preview.
import {
  type AssetRecord, type AssetType, type ComponentDef, type Entity, MESH_RENDERER, MaterialDoc, PrefabDoc,
  SceneDoc, type Transform, instantiatePrefab,
} from "@rive3d/core";
import { create } from "zustand";
import { type ProjectPayload, api } from "@/lib/api";
import { pushScene } from "@/lib/preview";

export type GizmoMode = "translate" | "rotate" | "scale";

export interface LogEntry {
  level: "info" | "warning" | "error";
  text: string;
  time: number;
}

interface EditorState {
  project: ProjectPayload | null;
  /** Assets by guid and by `<package>:<path>`, the two ways a scene refers to one. */
  assetIndex: Map<string, AssetRecord>;
  materials: Record<string, MaterialDoc>;
  sceneGuid: string | null;
  scene: SceneDoc | null;
  selectedId: string | null;
  dirty: boolean;
  gizmo: GizmoMode;
  past: SceneDoc[];
  future: SceneDoc[];
  log: LogEntry[];
  error: string | null;
}

const HISTORY_LIMIT = 100;
let lastEditKey: string | null = null;
let lastEditTime = 0;

export const useEditor = create<EditorState>(() => ({
  project: null, assetIndex: new Map(), materials: {}, sceneGuid: null, scene: null, selectedId: null,
  dirty: false, gizmo: "translate", past: [], future: [], log: [], error: null,
}));

const get = useEditor.getState;
const set = useEditor.setState;

export const newId = () => crypto.randomUUID().slice(0, 8);

export function logMessage(level: LogEntry["level"], text: string): void {
  set((s) => ({ log: [...s.log.slice(-199), { level, text, time: Date.now() }] }));
}

function indexAssets(project: ProjectPayload): Map<string, AssetRecord> {
  const index = new Map<string, AssetRecord>();
  for (const asset of project.assets) {
    index.set(asset.guid, asset);
    index.set(`${asset.package}:${asset.path}`, asset);
  }
  return index;
}

export function setProject(project: ProjectPayload): void {
  set({ project, assetIndex: indexAssets(project) });
}

export function resolveAsset(ref: unknown): AssetRecord | undefined {
  return typeof ref === "string" ? get().assetIndex.get(ref) : undefined;
}

export function assetsOfType(type: AssetType): AssetRecord[] {
  return (get().project?.assets ?? []).filter((a) => a.type === type);
}

export function componentDef(type: string): ComponentDef | undefined {
  return get().project?.components[type];
}

/** Loads a material's document into the cache the scene view and inspector read. */
export async function loadMaterial(guid: string, force = false): Promise<void> {
  if (!force && get().materials[guid]) return;
  try {
    const doc = MaterialDoc.parse(await api.assetJson(guid));
    set((s) => ({ materials: { ...s.materials, [guid]: doc } }));
  } catch (error) {
    logMessage("error", `Material ${guid}: ${(error as Error).message}`);
  }
}

export async function saveMaterial(guid: string, doc: MaterialDoc): Promise<void> {
  set((s) => ({ materials: { ...s.materials, [guid]: doc } }));
  await api.saveAsset(guid, doc);
  // The compiler reads materials from disk, so the preview needs a recompile.
  const scene = get().scene;
  if (scene) pushScene(scene);
}

export async function loadProject(): Promise<void> {
  try {
    const project = await api.project();
    setProject(project);
    for (const problem of project.problems) logMessage("warning", problem);
    const scenes = project.assets.filter((a) => a.type === "scene");
    const main = resolveAsset(project.manifest.mainScene) ?? scenes[0];
    if (main) await openScene(main.guid);
  } catch (error) {
    set({ error: `Could not reach the editor server: ${(error as Error).message}` });
  }
}

export async function openScene(guid: string): Promise<void> {
  // Parsing fills in everything a hand-written file may leave out.
  const scene = SceneDoc.parse(await api.assetJson(guid));
  set({ sceneGuid: guid, scene, selectedId: null, dirty: false, past: [], future: [] });
  pushScene(scene);
}

export async function saveScene(): Promise<void> {
  const { sceneGuid, scene, assetIndex } = get();
  if (!sceneGuid || !scene) return;
  try {
    await api.saveAsset(sceneGuid, scene);
    set({ dirty: false });
    logMessage("info", `Saved ${assetIndex.get(sceneGuid)?.name ?? "scene"}`);
  } catch (error) {
    logMessage("error", `Save failed: ${(error as Error).message}`);
  }
}

/**
 * Applies a change to the scene. Edits that share a `key` and follow each
 * other closely, such as the steps of one drag, undo as a single step.
 */
export function edit(change: (scene: SceneDoc) => void, key?: string): void {
  const { scene, past } = get();
  if (!scene) return;
  const next = structuredClone(scene);
  change(next);
  const now = performance.now();
  const coalesce = key !== undefined && key === lastEditKey && now - lastEditTime < 800;
  lastEditKey = key ?? null;
  lastEditTime = now;
  set({
    scene: next,
    dirty: true,
    past: coalesce ? past : [...past.slice(-HISTORY_LIMIT + 1), scene],
    future: [],
  });
  pushScene(next);
}

export function undo(): void {
  const { past, future, scene } = get();
  if (!scene || past.length === 0) return;
  const previous = past[past.length - 1];
  lastEditKey = null;
  set({ scene: previous, past: past.slice(0, -1), future: [scene, ...future], dirty: true });
  pushScene(previous);
}

export function redo(): void {
  const { past, future, scene } = get();
  if (!scene || future.length === 0) return;
  const next = future[0];
  lastEditKey = null;
  set({ scene: next, past: [...past, scene], future: future.slice(1), dirty: true });
  pushScene(next);
}

export const select = (id: string | null) => set({ selectedId: id });

// Undo, redo or opening a scene can take the selected entity away.
useEditor.subscribe((state) => {
  if (state.selectedId && !state.scene?.entities.some((e) => e.id === state.selectedId)) {
    set({ selectedId: null });
  }
});
export const setGizmo = (gizmo: GizmoMode) => set({ gizmo });

const emptyTransform = (): Transform => ({ position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });

export function addEntity(partial: Partial<Entity> = {}): string {
  const id = newId();
  edit((scene) => {
    scene.entities.push({
      id, name: "Empty", parent: null, enabled: true, transform: emptyTransform(), components: [], ...partial,
    });
  });
  select(id);
  return id;
}

/** The ids of an entity and everything under it. */
export function subtree(scene: SceneDoc, id: string): Set<string> {
  const ids = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const e of scene.entities) {
      if (e.parent && ids.has(e.parent) && !ids.has(e.id)) {
        ids.add(e.id);
        grew = true;
      }
    }
  }
  return ids;
}

export function deleteEntity(id: string): void {
  edit((scene) => {
    const ids = subtree(scene, id);
    scene.entities = scene.entities.filter((e) => !ids.has(e.id));
  });
  if (get().selectedId === id) select(null);
}

export function duplicateEntity(id: string): void {
  const scene = get().scene;
  if (!scene) return;
  const ids = subtree(scene, id);
  const mapping = new Map([...ids].map((old) => [old, newId()]));
  const copies = scene.entities.filter((e) => ids.has(e.id)).map((e) => ({
    ...structuredClone(e),
    id: mapping.get(e.id)!,
    parent: e.id === id ? e.parent : mapping.get(e.parent!)!,
    name: e.id === id ? `${e.name} Copy` : e.name,
  }));
  edit((next) => {
    next.entities.push(...copies);
  });
  select(mapping.get(id)!);
}

/** Moves an entity under a new parent, refusing a move into its own subtree. */
export function reparent(id: string, parent: string | null): void {
  const scene = get().scene;
  if (!scene || id === parent || (parent && subtree(scene, id).has(parent))) return;
  edit((next) => {
    const entity = next.entities.find((e) => e.id === id);
    if (entity) entity.parent = parent;
  });
}

export function updateEntity(id: string, change: (entity: Entity) => void, key?: string): void {
  edit((scene) => {
    const entity = scene.entities.find((e) => e.id === id);
    if (entity) change(entity);
  }, key ? `${id}:${key}` : undefined);
}

export async function fetchPrefab(guid: string): Promise<PrefabDoc> {
  return PrefabDoc.parse(await api.assetJson(guid));
}

/** What dropping or double-clicking an asset does to the scene. */
export async function applyAsset(guid: string): Promise<void> {
  const asset = resolveAsset(guid);
  const { selectedId, scene } = get();
  if (!asset) return;
  try {
    if (asset.type === "scene") {
      if (get().dirty && !window.confirm("Discard unsaved changes to the open scene?")) return;
      await openScene(asset.guid);
    } else if (asset.type === "prefab") {
      const entities = instantiatePrefab(await fetchPrefab(asset.guid), newId);
      edit((next) => {
        next.entities.push(...entities);
      });
      select(entities[0].id);
    } else if (asset.type === "model") {
      addEntity({ name: asset.name, components: [{ type: MESH_RENDERER, props: { mesh: asset.guid, material: null } }] });
    } else if (asset.type === "material") {
      const target = scene?.entities.find((e) => e.id === selectedId);
      if (!target?.components.some((c) => c.type === MESH_RENDERER)) {
        logMessage("info", "Select an entity with a Mesh Renderer to give it a material");
        return;
      }
      updateEntity(target.id, (e) => {
        const renderer = e.components.find((c) => c.type === MESH_RENDERER)!;
        renderer.props.material = asset.guid;
      });
    }
  } catch (error) {
    logMessage("error", `${asset.name}: ${(error as Error).message}`);
  }
}

export const ASSET_DRAG_TYPE = "application/x-rive3d-asset";
export const ENTITY_DRAG_TYPE = "application/x-rive3d-entity";
