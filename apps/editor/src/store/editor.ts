// The editor's state: the project, the open scene, the selection and the
// undo history. Every change to the scene goes through `edit`, which also
// sends the scene to the riv preview.
//
// `scene` is the document as saved, in which a prefab instance is a single
// entity. `view` is the same scene with every instance expanded into the
// entities it stands for, which is what the panels show. A change to an
// entity that exists only in the view is recorded on its instance as an
// override.
import {
  type ActionRule, type AssetRecord, type AssetType, CAMERA, type ComponentDef, type Entity, type EntityOrigin, LENS_KEYS, LensDoc,
  MESH_RENDERER, MaterialDoc, PrefabDoc, type PrefabOverride, SceneDoc, type Transform, type Vec3, expandScene,
  prefabInstance, remapEntityRefs,
} from "@rive3d/core";
import { create } from "zustand";
import { type ProjectPayload, type RiveOutlinePayload, api } from "@/lib/api";
import { showShader } from "@/lib/dock";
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
  lenses: Record<string, LensDoc>;
  /** The source of each shader that has been asked for, by guid. */
  shaders: Record<string, string>;
  /** Every prefab of the project by guid, for expanding instances. */
  prefabs: Record<string, PrefabDoc>;
  sceneGuid: string | null;
  /** A prefab is opened and edited as a scene of its own entities. */
  docType: "scene" | "prefab";
  scene: SceneDoc | null;
  /** `scene` with prefab instances expanded; see the top of this file. */
  view: SceneDoc | null;
  /** Where each entity of `view` that came from a prefab came from. */
  origins: Map<string, EntityOrigin>;
  selectedId: string | null;
  /** What the project's Rive file holds, as of the last pull; see `loadRive`. */
  rive: RiveOutlinePayload | null;
  /** The node of the Rive outline that is selected instead of an entity. */
  riveSelected: string | null;
  dirty: boolean;
  gizmo: GizmoMode;
  /** The scene view flies with the right mouse button held, where it would pan. */
  fly: boolean;
  past: SceneDoc[];
  future: SceneDoc[];
  log: LogEntry[];
  error: string | null;
  /** The package whose assets the project panel shows. */
  browsing: string;
  /** Files are on their way into the project. */
  importing: boolean;
}

const HISTORY_LIMIT = 100;
const FLY_KEY = "rive3d.sceneView.fly";
let lastEditKey: string | null = null;
let lastEditTime = 0;

export const useEditor = create<EditorState>(() => ({
  project: null, assetIndex: new Map(), materials: {}, lenses: {}, shaders: {}, prefabs: {}, sceneGuid: null, docType: "scene",
  scene: null, view: null, origins: new Map(), selectedId: null, rive: null, riveSelected: null,
  dirty: false, gizmo: "translate", fly: localStorage.getItem(FLY_KEY) === "1", past: [], future: [], log: [], error: null,
  browsing: "project", importing: false,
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
  void loadPrefabs();
  void loadRive();
}

/**
 * Reads what the project's Rive folder holds, and what the saved scenes
 * connect to it. Called whenever either may have changed: a project is
 * opened, a scene is saved, the folder is pulled or pushed.
 */
export async function loadRive(): Promise<void> {
  try {
    const rive = await api.riveOutline();
    set({ rive });
    if (rive.problem) logMessage("warning", `The Rive file could not be read: ${rive.problem}`);
  } catch (error) {
    logMessage("warning", `The Rive file could not be read: ${(error as Error).message}`);
  }
}

/** Reads every prefab of the project again, as after one was saved or added. */
export async function loadPrefabs(): Promise<void> {
  const prefabs: Record<string, PrefabDoc> = {};
  await Promise.all(assetsOfType("prefab").map(async (asset) => {
    try {
      prefabs[asset.guid] = PrefabDoc.parse(await api.assetJson(asset.guid));
    } catch (error) {
      logMessage("warning", `${asset.name}: ${(error as Error).message}`);
    }
  }));
  set({ prefabs });
}

// Keeps `view` in step with what it is made from.
let viewOf: { scene: SceneDoc | null; prefabs: unknown; project: unknown } = { scene: null, prefabs: null, project: null };
let lastProblems = "";
useEditor.subscribe((state) => {
  if (state.scene === viewOf.scene && state.prefabs === viewOf.prefabs && state.project === viewOf.project) return;
  viewOf = { scene: state.scene, prefabs: state.prefabs, project: state.project };
  if (!state.scene) {
    set({ view: null, origins: new Map() });
    return;
  }
  const expanded = expandScene(state.scene, {
    prefab: (ref) => {
      const asset = state.assetIndex.get(ref);
      const doc = asset && state.prefabs[asset.guid];
      return doc ? { key: asset.guid, doc } : undefined;
    },
    component: (type) => state.project?.components[type],
  });
  set({ view: expanded.scene, origins: expanded.origins });
  // Prefabs load after the scene, so a problem is only worth saying once they have.
  const problems = Object.keys(state.prefabs).length > 0 ? expanded.problems.join("\n") : "";
  if (problems && problems !== lastProblems) logMessage("warning", problems);
  lastProblems = problems;
});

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

// A slider sends many values in a row: one write at a time per material,
// and of what is waiting only the newest.
const materialWrites = new Map<string, { next: MaterialDoc | null }>();

export async function saveMaterial(guid: string, doc: MaterialDoc): Promise<void> {
  set((s) => ({ materials: { ...s.materials, [guid]: doc } }));
  const writing = materialWrites.get(guid);
  if (writing) {
    writing.next = doc;
    return;
  }
  const state: { next: MaterialDoc | null } = { next: doc };
  materialWrites.set(guid, state);
  try {
    while (state.next) {
      const current = state.next;
      state.next = null;
      await api.saveAsset(guid, current);
      // The compiler reads materials from disk, so the preview needs a recompile.
      push();
    }
  } catch (error) {
    logMessage("error", `Could not save the material: ${(error as Error).message}`);
  } finally {
    materialWrites.delete(guid);
  }
}

/** Loads a shader's source into the cache the inspector and the shader editor read. */
export async function loadShader(guid: string, force = false): Promise<void> {
  if (!force && get().shaders[guid] !== undefined) return;
  try {
    const source = await api.assetText(guid);
    set((s) => ({ shaders: { ...s.shaders, [guid]: source } }));
  } catch (error) {
    logMessage("error", `Shader ${guid}: ${(error as Error).message}`);
  }
}

/** Writes a shader of the project. True when it is saved. */
export async function saveShader(guid: string, source: string): Promise<boolean> {
  try {
    await api.saveAssetText(guid, source);
    set((s) => ({ shaders: { ...s.shaders, [guid]: source } }));
    // The compiler reads shaders from disk, so the preview needs a recompile.
    push();
    return true;
  } catch (error) {
    logMessage("error", `Could not save the shader: ${(error as Error).message}`);
    return false;
  }
}

/**
 * Copies a material or a shader of a package into the project, where it can
 * be changed. Gives the guid of the copy, or null when it failed.
 */
export async function copyToProject(guid: string): Promise<string | null> {
  const asset = resolveAsset(guid);
  if (!asset || (asset.type !== "material" && asset.type !== "shader")) return null;
  const extension = asset.type === "material" ? ".material.json" : ".wgsl";
  const folder = asset.type === "material" ? "materials" : "shaders";
  const taken = new Set(assetsOfType(asset.type).filter((a) => a.package === "project").map((a) => a.path.toLowerCase()));
  let path = "";
  for (let n = 1; ; n++) {
    path = `${folder}/${asset.name}${n > 1 ? ` ${n}` : ""}${extension}`;
    if (!taken.has(path.toLowerCase())) break;
  }
  try {
    const result = await api.createAsset(path, await api.assetText(asset.guid));
    setProject(result.project);
    logMessage("info", `Copied ${asset.name} into the project: ${path}`);
    return result.guid;
  } catch (error) {
    logMessage("error", `Could not copy ${asset.name}: ${(error as Error).message}`);
    return null;
  }
}

/** Loads a lens's document into the cache the scene view and inspector read. */
export async function loadLens(guid: string, force = false): Promise<void> {
  if (!force && get().lenses[guid]) return;
  try {
    const doc = LensDoc.parse(await api.assetJson(guid));
    set((s) => ({ lenses: { ...s.lenses, [guid]: doc } }));
  } catch (error) {
    logMessage("error", `Lens ${guid}: ${(error as Error).message}`);
  }
}

/** The lens being written for each guid, and the one to write after it. */
const lensWrites = new Map<string, { next: LensDoc | null }>();

/** Saves a lens. Dragging a value saves many times over: one write at a time, the latest last. */
export async function saveLens(guid: string, doc: LensDoc): Promise<void> {
  set((s) => ({ lenses: { ...s.lenses, [guid]: doc } }));
  const writing = lensWrites.get(guid);
  if (writing) {
    writing.next = doc;
    return;
  }
  const state: { next: LensDoc | null } = { next: doc };
  lensWrites.set(guid, state);
  try {
    while (state.next) {
      const current = state.next;
      state.next = null;
      await api.saveAsset(guid, current);
      // Every camera that looks through it changes, in the preview too.
      push();
    }
  } catch (error) {
    logMessage("error", `Could not save the lens: ${(error as Error).message}`);
  } finally {
    lensWrites.delete(guid);
  }
}

/** Sends the open document to the preview. */
function push(scene: SceneDoc | null = get().scene): void {
  if (scene) pushScene(scene, get().sceneGuid);
}

export async function loadProject(): Promise<void> {
  try {
    const project = await api.project();
    setProject(project);
    for (const problem of project.problems) logMessage("warning", problem);
    const scenes = project.assets.filter((a) => a.type === "scene");
    const main = project.manifest.scenes.map(resolveAsset).find((a) => a?.type === "scene") ?? scenes[0];
    if (main) await openScene(main.guid);
  } catch (error) {
    set({ error: `Could not reach the editor server: ${(error as Error).message}` });
  }
}

/** Opens a scene, or a prefab to edit as though it were one. */
export async function openScene(guid: string): Promise<void> {
  const prefab = resolveAsset(guid)?.type === "prefab";
  const json = await api.assetJson(guid);
  // Parsing fills in everything a hand-written file may leave out.
  const scene = SceneDoc.parse(prefab ? { entities: PrefabDoc.parse(json).entities } : json);
  set({ sceneGuid: guid, docType: prefab ? "prefab" : "scene", scene, selectedId: null, dirty: false, past: [], future: [] });
  push(scene);
}

export async function saveScene(): Promise<void> {
  const { sceneGuid, scene, assetIndex, docType, prefabs } = get();
  if (!sceneGuid || !scene) return;
  const name = assetIndex.get(sceneGuid)?.name ?? "scene";
  try {
    if (docType === "prefab") {
      const ids = new Set(scene.entities.map((e) => e.id));
      const roots = scene.entities.filter((e) => !e.parent || !ids.has(e.parent));
      if (roots.length === 0) throw new Error("a prefab needs at least one entity");
      if (roots.length > 1) logMessage("warning", `${name} has ${roots.length} entities at the top. In a scene the others hang under ${roots[0].name}.`);
      // The root goes first in the file, whatever order they were made in.
      const entities = [roots[0], ...scene.entities.filter((e) => e !== roots[0])];
      const doc = PrefabDoc.parse({ version: 1, description: prefabs[sceneGuid]?.description, entities });
      await api.saveAsset(sceneGuid, doc);
      set((s) => ({ prefabs: { ...s.prefabs, [sceneGuid]: doc } }));
    } else {
      await api.saveAsset(sceneGuid, scene);
    }
    set({ dirty: false });
    logMessage("info", `Saved ${name}`);
    void loadRive();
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
  push(next);
}

export function undo(): void {
  const { past, future, scene } = get();
  if (!scene || past.length === 0) return;
  const previous = past[past.length - 1];
  lastEditKey = null;
  set({ scene: previous, past: past.slice(0, -1), future: [scene, ...future], dirty: true });
  push(previous);
}

export function redo(): void {
  const { past, future, scene } = get();
  if (!scene || future.length === 0) return;
  const next = future[0];
  lastEditKey = null;
  set({ scene: next, past: [...past, scene], future: future.slice(1), dirty: true });
  push(next);
}

/** Selects an entity. A selection in the Rive outline gives way to it. */
export const select = (id: string | null) => set(id === null ? { selectedId: null } : { selectedId: id, riveSelected: null });
/** Selects a node of the Rive outline, which the inspector then describes. */
export const selectRive = (id: string | null) => set(id === null ? { riveSelected: null } : { riveSelected: id, selectedId: null });

// Undo, redo or opening a scene can take the selected entity away.
useEditor.subscribe(() => {
  // Read afresh: the listener above may have just replaced the view.
  const state = get();
  if (state.selectedId && !state.view?.entities.some((e) => e.id === state.selectedId)) {
    set({ selectedId: null });
  }
});
export const browsePackage = (name: string) => set({ browsing: name });

export const setGizmo = (gizmo: GizmoMode) => set({ gizmo });
export const setFly = (fly: boolean) => {
  localStorage.setItem(FLY_KEY, fly ? "1" : "0");
  set({ fly });
};

const emptyTransform = (): Transform => ({ position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });

export function addEntity(partial: Partial<Entity> = {}): string {
  const id = newId();
  edit((scene) => {
    scene.entities.push({
      id, name: "Empty", parent: null, enabled: true, tags: [], transform: emptyTransform(), components: [], ...partial,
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

/** True for an entity that a prefab instance brings with it, below the instance itself. */
export function isPrefabChild(id: string): boolean {
  const origin = get().origins.get(id);
  return origin !== undefined && origin.rel !== "";
}

const lookupComponent = (type: string) => componentDef(type);

function refuseForPrefabChild(id: string, what: string): boolean {
  if (!isPrefabChild(id)) return false;
  logMessage("info", `That entity is part of a prefab, so it cannot be ${what} here. Edit the prefab, or unpack the instance.`);
  return true;
}

export function deleteEntity(id: string): void {
  const view = get().view;
  if (!view || refuseForPrefabChild(id, "deleted")) return;
  // Through the view, so what was added under a prefab's entities goes too.
  const ids = subtree(view, id);
  edit((scene) => {
    scene.entities = scene.entities.filter((e) => !ids.has(e.id));
  });
  if (get().selectedId === id) select(null);
}

export function duplicateEntity(id: string): void {
  const { scene, view } = get();
  if (!scene || !view || refuseForPrefabChild(id, "duplicated")) return;
  const ids = subtree(view, id);
  const originals = scene.entities.filter((e) => ids.has(e.id));
  const mapping = new Map(originals.map((e) => [e.id, newId()]));
  const copies = originals.map((e) => ({
    ...structuredClone(e),
    id: mapping.get(e.id)!,
    name: e.id === id ? `${e.name} Copy` : e.name,
  }));
  // Inside the copy, what pointed at an original points at its copy.
  const root = copies.find((e) => e.id === mapping.get(id))!;
  const parent = root.parent;
  remapEntityRefs(copies, mapping, lookupComponent);
  root.parent = parent;
  edit((next) => {
    next.entities.push(...copies);
  });
  select(mapping.get(id)!);
}

/** Moves an entity under a new parent, refusing a move into its own subtree. */
export function reparent(id: string, parent: string | null): void {
  const view = get().view;
  if (!view || id === parent || (parent && subtree(view, id).has(parent)) || refuseForPrefabChild(id, "moved")) return;
  edit((next) => {
    const entity = next.entities.find((e) => e.id === id);
    if (entity) entity.parent = parent;
  });
}

// ------------------------------------------------- changing one entity
//
// Each of these takes the id of an entity of the view. Where that entity is
// the document's own, the document changes; where a prefab brought it, the
// instance gets an override.

function setOverride(instance: Entity, entity: string, component: string | undefined, key: string, value: unknown): void {
  const overrides = instance.prefab!.overrides;
  const existing = overrides.find((o) => o.entity === entity && o.component === component && o.key === key);
  if (existing) existing.value = value;
  else overrides.push({ entity, component, key, value } as PrefabOverride);
}

export type EntityField = "name" | "enabled" | "tags" | "position" | "rotation" | "scale";

function assignField(entity: Entity, field: EntityField, value: unknown): void {
  if (field === "position" || field === "rotation" || field === "scale") entity.transform[field] = value as Vec3;
  else if (field === "name") entity.name = value as string;
  else if (field === "enabled") entity.enabled = value as boolean;
  else entity.tags = value as string[];
}

function writeField(scene: SceneDoc, origins: Map<string, EntityOrigin>, id: string, field: EntityField, value: unknown): void {
  const own = scene.entities.find((e) => e.id === id);
  if (own) return assignField(own, field, value);
  const origin = origins.get(id);
  const instance = origin && scene.entities.find((e) => e.id === origin.instance);
  if (instance?.prefab) setOverride(instance, origin!.rel, undefined, field, value);
}

export function setEntityField(id: string, field: EntityField, value: unknown, key?: string): void {
  const origins = get().origins;
  edit((scene) => writeField(scene, origins, id, field, value), key ? `${id}:${key}` : undefined);
}

/** Sets the whole transform, as the gizmo does, touching only what changed. */
export function setTransform(id: string, transform: Transform, key?: string): void {
  const { origins, view } = get();
  const current = view?.entities.find((e) => e.id === id)?.transform;
  if (!current) return;
  const changed = (["position", "rotation", "scale"] as const).filter((f) => current[f].some((n, i) => n !== transform[f][i]));
  if (changed.length === 0) return;
  edit((scene) => {
    for (const field of changed) writeField(scene, origins, id, field, transform[field]);
  }, key ? `${id}:${key}` : undefined);
}

/** Whether a component of an entity is the document's own to add to, remove and expose. */
export function ownsComponent(id: string, type: string): boolean {
  return get().scene?.entities.find((e) => e.id === id)?.components.some((c) => c.type === type) ?? false;
}

export function setComponentProp(id: string, type: string, prop: string, value: unknown): void {
  const origins = get().origins;
  // Putting a lens on a camera sets what the lens sets: the camera's own
  // focal length and aperture give way to it.
  const changes: [string, unknown][] = type === CAMERA && prop === "lens"
    ? [[prop, value], ...LENS_KEYS.map((key): [string, unknown] => [key, null])]
    : [[prop, value]];
  edit((scene) => {
    const own = scene.entities.find((e) => e.id === id);
    const component = own?.components.find((c) => c.type === type);
    const origin = origins.get(id);
    const instance = origin && scene.entities.find((e) => e.id === origin.instance);
    for (const [key, next] of changes) {
      if (component) component.props[key] = next;
      else if (instance?.prefab) setOverride(instance, origin!.rel, type, key, next);
    }
  }, `${id}:${type}.${prop}`);
}

/** Drops an override, so the value follows the prefab again. */
export function revertOverride(id: string, component: string | undefined, key: string): void {
  const origin = get().origins.get(id);
  if (!origin) return;
  edit((scene) => {
    const instance = scene.entities.find((e) => e.id === origin.instance);
    if (!instance?.prefab) return;
    instance.prefab.overrides = instance.prefab.overrides.filter((o) => !(o.entity === origin.rel && o.component === component && o.key === key));
  });
}

/** Drops every override of an instance. */
export function revertAllOverrides(instanceId: string): void {
  edit((scene) => {
    const instance = scene.entities.find((e) => e.id === instanceId);
    if (instance?.prefab) instance.prefab.overrides = [];
  });
}

export function addComponent(id: string, type: string): void {
  if (refuseForPrefabChild(id, "given a component")) return;
  edit((scene) => {
    scene.entities.find((e) => e.id === id)?.components.push({ type, props: {} });
  });
}

export function removeComponent(id: string, type: string): void {
  edit((scene) => {
    const entity = scene.entities.find((e) => e.id === id);
    if (entity) entity.components = entity.components.filter((c) => c.type !== type);
  });
}

/** Names the view model property that drives a field, or with null stops exposing it. */
export function setExposed(id: string, type: string, field: string, property: string | null): void {
  edit((scene) => {
    const component = scene.entities.find((e) => e.id === id)?.components.find((c) => c.type === type);
    if (!component) return;
    const exposed = { ...component.exposed };
    if (property === null) delete exposed[field];
    else exposed[field] = property;
    if (Object.keys(exposed).length > 0) component.exposed = exposed;
    else delete component.exposed;
  }, `${id}:${type}.${field}:exposed`);
}

/** Says when an action of a component runs. A rule with no causes and no conditions is dropped. */
export function setActionRule(id: string, type: string, field: string, rule: ActionRule): void {
  edit((scene) => {
    const component = scene.entities.find((e) => e.id === id)?.components.find((c) => c.type === type);
    if (!component) return;
    const actions = { ...component.actions };
    if (rule.when.length === 0 && rule.onlyIf.length === 0) delete actions[field];
    else actions[field] = rule;
    if (Object.keys(actions).length > 0) component.actions = actions;
    else delete component.actions;
    // Where the one cause of an action was kept before it could have several.
    if (component.exposed && field in component.exposed) {
      const { [field]: _, ...rest } = component.exposed;
      if (Object.keys(rest).length > 0) component.exposed = rest;
      else delete component.exposed;
    }
  }, `${id}:${type}.${field}:action`);
}

// -------------------------------------------------------------- prefabs

/** Turns an instance into plain entities of the scene, which no longer follow the prefab. */
export function unpackPrefab(instanceId: string): void {
  const { view, origins } = get();
  if (!view) return;
  const parts = view.entities.filter((e) => origins.get(e.id)?.instance === instanceId);
  if (parts.length === 0) return;
  // The instance keeps its id; what hung under it gets ids of its own.
  const ids = new Map(parts.filter((e) => e.id !== instanceId).map((e) => [e.id, newId()]));
  const plain = structuredClone(parts).map((e) => ({ ...e, id: ids.get(e.id) ?? e.id }));
  edit((scene) => {
    const at = scene.entities.findIndex((e) => e.id === instanceId);
    if (at < 0) return;
    scene.entities.splice(at, 1, ...plain);
    remapEntityRefs(scene.entities, ids, lookupComponent);
  });
}

/**
 * Saves an entity and everything under it as a new prefab of the project,
 * and puts an instance of it in their place.
 */
export async function createPrefab(id: string, name: string): Promise<void> {
  const { scene, view } = get();
  if (!scene || !view || refuseForPrefabChild(id, "made into a prefab")) return;
  const ids = subtree(view, id);
  const entities = structuredClone(scene.entities.filter((e) => ids.has(e.id)));
  const root = entities.find((e) => e.id === id)!;
  const safe = name.trim().replace(/[^\w .-]+/g, "_");
  // A field that names an entity outside the prefab cannot go in its file,
  // where that id means nothing. It stays with this instance, as an override.
  const outside: PrefabOverride[] = [];
  for (const entity of entities) {
    for (const component of entity.components) {
      for (const field of componentDef(component.type)?.fields ?? []) {
        const value = component.props[field.key];
        if (field.type !== "entity" || typeof value !== "string" || ids.has(value)) continue;
        outside.push({ entity: entity === root ? "" : entity.id, component: component.type, key: field.key, value });
        component.props[field.key] = null;
      }
    }
  }
  try {
    const doc = PrefabDoc.parse({ version: 1, entities: [{ ...root, parent: null }, ...entities.filter((e) => e !== root)] });
    const result = await api.createAsset(`prefabs/${safe}.prefab.json`, JSON.stringify(doc));
    set((s) => ({ prefabs: { ...s.prefabs, [result.guid]: doc } }));
    setProject(result.project);
    // What pointed into the subtree from outside now points into the instance.
    const moved = new Map(entities.filter((e) => e !== root).map((e) => [e.id, `${id}/${e.id}`]));
    edit((next) => {
      const at = next.entities.findIndex((e) => e.id === id);
      const kept = next.entities.filter((e) => !ids.has(e.id));
      const instance: Entity = { ...prefabInstance(result.guid, doc, id, root.parent), prefab: { asset: result.guid, overrides: outside } };
      kept.splice(Math.min(at, kept.length), 0, instance);
      remapEntityRefs(kept, moved, lookupComponent);
      instance.parent = root.parent;
      next.entities = kept;
    });
    logMessage("info", `Saved ${safe} as a prefab; ${root.name} is now an instance of it`);
  } catch (error) {
    logMessage("error", `Could not make the prefab: ${(error as Error).message}`);
  }
}

/** Asks about unsaved changes, then opens another scene or prefab. */
export async function switchTo(guid: string): Promise<void> {
  if (guid === get().sceneGuid) return;
  if (get().dirty && !window.confirm("Discard unsaved changes to what is open?")) return;
  await openScene(guid);
}

/** What dropping or double-clicking an asset does to the scene. */
export async function applyAsset(guid: string): Promise<void> {
  const asset = resolveAsset(guid);
  const { selectedId, view } = get();
  if (!asset) return;
  try {
    if (asset.type === "scene") {
      await switchTo(asset.guid);
    } else if (asset.type === "prefab") {
      if (asset.guid === get().sceneGuid) {
        logMessage("info", "A prefab cannot contain itself");
        return;
      }
      const doc = get().prefabs[asset.guid] ?? PrefabDoc.parse(await api.assetJson(asset.guid));
      const instance = prefabInstance(asset.guid, doc, newId());
      edit((next) => {
        next.entities.push(instance);
      });
      select(instance.id);
    } else if (asset.type === "model") {
      addEntity({ name: asset.name, components: [{ type: MESH_RENDERER, props: { mesh: asset.guid, material: null } }] });
    } else if (asset.type === "material") {
      const target = view?.entities.find((e) => e.id === selectedId);
      if (!target?.components.some((c) => c.type === MESH_RENDERER)) {
        logMessage("info", "Select an entity with a Mesh Renderer to give it a material");
        return;
      }
      setComponentProp(target.id, MESH_RENDERER, "material", asset.guid);
    } else if (asset.type === "shader") {
      showShader(asset.guid, asset.name);
    } else if (asset.type === "lens") {
      const target = view?.entities.find((e) => e.id === selectedId);
      if (!target?.components.some((c) => c.type === CAMERA)) {
        logMessage("info", "Select an entity with a Camera to give it a lens");
        return;
      }
      setComponentProp(target.id, CAMERA, "lens", asset.guid);
    }
  } catch (error) {
    logMessage("error", `${asset.name}: ${(error as Error).message}`);
  }
}

// ---------------------------------------------------------- project files

/** The scenes a build of the project ships, in order, as guids. */
export function buildList(): string[] {
  const out: string[] = [];
  for (const ref of get().project?.manifest.scenes ?? []) {
    const asset = resolveAsset(ref);
    if (asset?.type === "scene" && !out.includes(asset.guid)) out.push(asset.guid);
  }
  return out;
}

export async function setBuildList(guids: string[]): Promise<void> {
  try {
    setProject(await api.setManifest({ scenes: guids }));
  } catch (error) {
    logMessage("error", `Could not change the build list: ${(error as Error).message}`);
  }
}

export async function renameAsset(guid: string, name: string): Promise<void> {
  try {
    setProject((await api.renameAsset(guid, name)).project);
  } catch (error) {
    logMessage("error", `Rename failed: ${(error as Error).message}`);
  }
}

export async function duplicateAsset(guid: string): Promise<void> {
  try {
    setProject((await api.duplicateAsset(guid)).project);
  } catch (error) {
    logMessage("error", `Duplicate failed: ${(error as Error).message}`);
  }
}

export async function deleteAsset(guid: string): Promise<void> {
  try {
    const result = await api.deleteAsset(guid);
    setProject(result.project);
    if (get().sceneGuid !== guid) return;
    // What was open is gone: open the next best thing, or nothing.
    const next = buildList()[0] ?? assetsOfType("scene")[0]?.guid;
    if (next) await openScene(next);
    else set({ sceneGuid: null, scene: null, selectedId: null, dirty: false, past: [], future: [] });
  } catch (error) {
    logMessage("error", `Delete failed: ${(error as Error).message}`);
  }
}

export const ASSET_DRAG_TYPE = "application/x-rive3d-asset";
export const ENTITY_DRAG_TYPE = "application/x-rive3d-entity";
