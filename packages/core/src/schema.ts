// The on-disk formats shared by the editor, the server and the compiler.
// Nothing here touches the filesystem, so the browser can import it.
import { z } from "zod";

export const PROJECT_FILE = "rive3d.project.json";
export const PACKAGE_FILE = "rive3d.package.json";
export const ASSETS_DIR = "Assets";
export const META_SUFFIX = ".meta";
/** The name the project's own Assets folder goes by among the packages. */
export const PROJECT_PACKAGE = "project";
export const CORE_PACKAGE = "rive3d.core";

const Vec3 = z.tuple([z.number(), z.number(), z.number()]);
export type Vec3 = z.infer<typeof Vec3>;

/** rive3d.package.json: a folder of reusable content. */
export const PackageManifest = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/),
  displayName: z.string().optional(),
  version: z.string().default("0.0.0"),
  description: z.string().optional(),
  /** Other packages this one needs, name to source, as in a project. */
  dependencies: z.record(z.string()).default({}),
});
export type PackageManifest = z.infer<typeof PackageManifest>;

/** rive3d.project.json: the project and the packages it uses. */
export const ProjectManifest = z.preprocess(
  // Before there was a list, a project named one main scene.
  (raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
    const { mainScene, ...rest } = raw as Record<string, unknown>;
    return rest.scenes === undefined && typeof mainScene === "string" ? { ...rest, scenes: [mainScene] } : rest;
  },
  z.object({
  name: z.string(),
  version: z.string().default("0.1.0"),
  /**
   * The scenes a build of the project ships, as asset references, in order.
   * The first is the one the riv starts in and the editor opens.
   */
  scenes: z.array(z.string()).default([]),
  /** Package name to source. A source is `file:<path relative to the project>`. */
  packages: z.record(z.string()).default({}),
  render: z
    .object({ width: z.number().int().positive(), height: z.number().int().positive() })
    .default({ width: 960, height: 540 }),
  }),
);
export type ProjectManifest = z.infer<typeof ProjectManifest>;

export const AssetType = z.enum(["scene", "model", "material", "shader", "prefab", "component", "texture", "lens"]);
export type AssetType = z.infer<typeof AssetType>;

/** `<file>.meta`: the stable id that scenes refer to an asset by. */
export const AssetMeta = z.object({
  guid: z.string(),
  /** Set by an importer: the file this asset was converted from. */
  source: z.object({ format: z.string(), fileName: z.string() }).optional(),
});
export type AssetMeta = z.infer<typeof AssetMeta>;

/** What the editor and compiler know about one asset file. */
export interface AssetRecord {
  guid: string;
  type: AssetType;
  /** Display name: the file name without its extensions. */
  name: string;
  package: string;
  /** Path within its package, with forward slashes. */
  path: string;
  source?: { format: string; fileName: string };
}

export function assetTypeOf(fileName: string): AssetType | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".scene.json")) return "scene";
  if (lower.endsWith(".material.json")) return "material";
  if (lower.endsWith(".prefab.json")) return "prefab";
  if (lower.endsWith(".component.json")) return "component";
  if (lower.endsWith(".lens.json")) return "lens";
  if (lower.endsWith(".glb")) return "model";
  if (lower.endsWith(".wgsl")) return "shader";
  if (/\.(png|jpe?g|webp)$/.test(lower)) return "texture";
  return null;
}

export function assetDisplayName(fileName: string): string {
  return fileName.replace(/\.(scene|material|prefab|component|lens)\.json$/i, "").replace(/\.[^.]+$/, "");
}

// ---------------------------------------------------------------- components

export const FieldDef = z.object({
  key: z.string(),
  label: z.string().optional(),
  /**
   * `entity` holds the id of another entity of the scene, which the script
   * gets as an `Entity?` field. `trigger` holds nothing: it is an action, a
   * method of the script that takes no arguments, which runs when its
   * causes happen. They are chosen per instance; see `ActionRule`.
   */
  type: z.enum(["number", "boolean", "color", "select", "asset", "entity", "trigger"]),
  default: z.unknown(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  unit: z.string().optional(),
  /** For `number` fields with a `min` and a `max`: shows a slider between them. One with `stops` has a slider anyway. */
  slider: z.boolean().optional(),
  /**
   * For `number` fields: values a slider has marks at, in rising order.
   * They sit at even distances along it whatever lies between them, as the
   * f-numbers of a lens ring do.
   */
  stops: z.array(z.number()).optional(),
  /**
   * Whether the slider lands only on its `stops`: true unless said
   * otherwise. Holding Alt while dragging does the opposite, and the number
   * box takes any value either way.
   */
  snap: z.boolean().optional(),
  options: z.array(z.string()).optional(),
  /** For `asset` fields: which kind of asset the field holds. */
  assetType: AssetType.optional(),
});
export type FieldDef = z.infer<typeof FieldDef>;

/**
 * `*.component.json`: a kind of data an entity can carry. `preview` picks the
 * built-in editor primitive that stands in for it in the scene view, and
 * names the role the runtime gives it.
 */
export const ComponentDef = z.object({
  /** Also the name of the class its script exports, so an identifier. */
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  displayName: z.string().optional(),
  description: z.string().optional(),
  preview: z.enum(["mesh", "camera", "light", "none"]).default("none"),
  /**
   * An AnimaScript file beside this one that gives the component behaviour
   * in the riv. It exports a class named like the component, extending
   * `Behaviour` from "rive3d", with a field per number (`f32`), boolean,
   * select (`string`), color (`Vector`), entity (`Entity?`) or scene asset
   * (`string`, its name) field below, and a method per trigger.
   */
  script: z.string().optional(),
  fields: z.array(FieldDef).default([]),
  /**
   * Names the script may pass to `emit`. Each becomes a trigger property of
   * the riv's view model, which the host listens to.
   */
  events: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).default([]),
});
export type ComponentDef = z.infer<typeof ComponentDef>;

/** A component is addressed as `<package>/<name>`. */
export const componentId = (pkg: string, name: string) => `${pkg}/${name}`;
export const MESH_RENDERER = componentId(CORE_PACKAGE, "MeshRenderer");
export const CAMERA = componentId(CORE_PACKAGE, "Camera");
export const LIGHT = componentId(CORE_PACKAGE, "Light");
export const CAMERA_CONTROL = componentId(CORE_PACKAGE, "CameraControl");

// --------------------------------------------------------------------- scene

/** Something that has to hold, at the moment an action's cause happens, for the action to run. */
export const Condition = z.object({
  /**
   * What is looked at: the path of a view model property, as `menuOpen` or
   * `btnPlay/isHover`, or a key that is held, as `@key:space`.
   */
  subject: z.string(),
  op: z.enum(["is", "isNot", "below", "atMost", "above", "atLeast"]).default("is"),
  /** What it is compared with. Its type says what kind of property the subject is. */
  value: z.union([z.boolean(), z.number(), z.string()]).default(true),
});
export type Condition = z.infer<typeof Condition>;

/**
 * When an action of a component runs: as any one of `when` happens, if
 * all of `onlyIf` hold then. A cause is a moment: input to the scene, as
 * `@click`, or the path of a view model property, a trigger firing or a
 * boolean turning true. A name that is no property yet becomes a trigger
 * for the app around the riv to fire.
 */
export const ActionRule = z.object({
  when: z.array(z.string()).default([]),
  onlyIf: z.array(Condition).default([]),
});
export type ActionRule = z.infer<typeof ActionRule>;

export const ComponentInstance = z.object({
  type: z.string(),
  props: z.record(z.unknown()).default({}),
  /**
   * Field key to the property of the riv's view model that drives the
   * field: a name, or the path to one in a nested view model, as
   * `settings/volume`.
   */
  exposed: z.record(z.string()).optional(),
  /** Key of a `trigger` field to when that action runs. */
  actions: z.record(ActionRule).optional(),
});
export type ComponentInstance = z.infer<typeof ComponentInstance>;

export const Transform = z.object({
  position: Vec3.default([0, 0, 0]),
  /** Euler angles in degrees, applied in XYZ order as three.js does. */
  rotation: Vec3.default([0, 0, 0]),
  scale: Vec3.default([1, 1, 1]),
});
export type Transform = z.infer<typeof Transform>;

/** The fields of an entity itself that an instance of a prefab can override. */
export const ENTITY_OVERRIDE_KEYS = ["name", "enabled", "tags", "position", "rotation", "scale"] as const;

/** One value an instance of a prefab sets differently from the prefab. */
export const PrefabOverride = z.object({
  /**
   * Which entity of the prefab, by its id there, "" being the root. One
   * inside a prefab nested in it goes by `<id of the nested instance>/<id>`.
   */
  entity: z.string().default(""),
  /** The component the value is a prop of. Without it, `key` is a field of the entity. */
  component: z.string().optional(),
  /** A prop key, or one of `ENTITY_OVERRIDE_KEYS`. */
  key: z.string(),
  value: z.unknown(),
});
export type PrefabOverride = z.infer<typeof PrefabOverride>;

export const Entity = z.object({
  id: z.string(),
  name: z.string(),
  parent: z.string().nullable().default(null),
  enabled: z.boolean().default(true),
  tags: z.array(z.string()).default([]),
  transform: Transform.default({}),
  components: z.array(ComponentInstance).default([]),
  /**
   * Makes the entity an instance of a prefab: it stands for the prefab's
   * root, and the rest of the prefab hangs under it. Name, parent, enabled,
   * tags and transform are the instance's own; `components` are ones added
   * to it on top of the prefab's. Everything else follows the prefab file
   * except where `overrides` says otherwise.
   */
  prefab: z.object({ asset: z.string(), overrides: z.array(PrefabOverride).default([]) }).optional(),
});
export type Entity = z.infer<typeof Entity>;

export const SceneDoc = z.object({
  version: z.literal(1).default(1),
  settings: z
    .object({
      background: Vec3.default([0.08, 0.086, 0.1]),
      ambient: Vec3.default([0.25, 0.25, 0.28]),
    })
    .default({}),
  /** Flat, in hierarchy order; `parent` gives the tree. */
  entities: z.array(Entity).default([]),
});
export type SceneDoc = z.infer<typeof SceneDoc>;

/**
 * `*.prefab.json`: entities to use in a scene. The first is the root, and
 * any other without a parent in the prefab hangs under it.
 */
export const PrefabDoc = z.object({
  version: z.literal(1).default(1),
  description: z.string().optional(),
  entities: z.array(Entity).min(1),
});
export type PrefabDoc = z.infer<typeof PrefabDoc>;

/** `*.material.json`. A null shader is the standard lit surface. */
export const MaterialDoc = z.object({
  version: z.literal(1).default(1),
  /** Guid of a `.wgsl` surface shader, or null for the standard one. */
  shader: z.string().nullable().default(null),
  color: Vec3.default([1, 1, 1]),
  /** Guid of a base colour texture, multiplied by `color`. Replaces the model's own. */
  texture: z.string().nullable().default(null),
  /**
   * Values for the properties its shader declares, by name. One that is
   * absent has the shader's default.
   */
  props: z.record(z.union([z.number(), z.boolean(), z.array(z.number())])).default({}),
});
export type MaterialDoc = z.infer<typeof MaterialDoc>;

/**
 * `*.lens.json`: a preset for a camera's optics, kept apart from any one
 * camera so that many can start from it. A camera follows its lens in each
 * value until it is given one of its own.
 */
export const LensDoc = z.object({
  version: z.literal(1).default(1),
  /** In mm, on a full-frame sensor. */
  focalLength: z.number().min(1).max(2000).default(35),
  /** The f-number: the lower, the more a camera blurs what is out of focus. */
  aperture: z.number().min(0.5).max(64).default(2.8),
});
export type LensDoc = z.infer<typeof LensDoc>;

/** What a camera with no lens asset looks through. */
export const DEFAULT_LENS: LensDoc = LensDoc.parse({});

/** Every lens sits on a full-frame sensor, 36 by 24 mm. */
export const SENSOR_HEIGHT = 24;

// ------------------------------------------------------------------- helpers

export function componentOf(entity: Entity, type: string): ComponentInstance | undefined {
  return entity.components.find((c) => c.type === type);
}

/** A component's props with the definition's defaults filled in. */
export function resolvedProps(def: ComponentDef | undefined, instance: ComponentInstance): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const field of def?.fields ?? []) props[field.key] = field.default;
  return { ...props, ...instance.props };
}

/** The keys of a camera's props that its lens fills in while they are unset. */
export const LENS_KEYS = ["focalLength", "aperture"] as const;

/** The keys of a Camera Control's props that its camera fills in while they are unset. */
export const CAMERA_CONTROL_KEYS = [...LENS_KEYS, "focusDistance"] as const;

/** What a camera shoots with: each value its own where it has one, else its lens's. */
export function cameraOptics(lens: LensDoc, props: Record<string, unknown>): Pick<LensDoc, (typeof LENS_KEYS)[number]> {
  const own = (key: (typeof LENS_KEYS)[number]) => {
    const value = props[key];
    return typeof value === "number" && Number.isFinite(value) ? value : lens[key];
  };
  return { focalLength: own("focalLength"), aperture: own("aperture") };
}

/** Vertical field of view in degrees of a lens of this focal length, in mm. */
export function fovFromLens(focalLength: number): number {
  return (2 * Math.atan(SENSOR_HEIGHT / (2 * Math.max(focalLength, 0.001))) * 180) / Math.PI;
}

/** An entity that is an instance of a prefab, with nothing overridden. */
export function prefabInstance(asset: string, prefab: PrefabDoc, id: string, parent: string | null = null): Entity {
  const root = prefab.entities[0];
  return {
    id, name: root.name, parent, enabled: root.enabled, tags: [...root.tags],
    transform: structuredClone(root.transform), components: [], prefab: { asset, overrides: [] },
  };
}

/**
 * An id as `ids` renames it. An id below a renamed one, as the entities of
 * a prefab instance are below the instance (`<instance>/<id>`), follows it.
 */
export function mapEntityId(ids: ReadonlyMap<string, string>, id: string): string {
  const whole = ids.get(id);
  if (whole !== undefined) return whole;
  for (let slash = id.lastIndexOf("/"); slash > 0; slash = id.lastIndexOf("/", slash - 1)) {
    const head = ids.get(id.slice(0, slash));
    if (head !== undefined) return head + id.slice(slash);
  }
  return id;
}

type ComponentLookup = (type: string) => ComponentDef | undefined;

const isEntityField = (components: ComponentLookup | undefined, type: string | undefined, key: string) =>
  type !== undefined && components?.(type)?.fields.some((f) => f.key === key && f.type === "entity") === true;

/** Rewrites, in place, every entity field and parent that names a renamed entity. */
export function remapEntityRefs(entities: Entity[], ids: ReadonlyMap<string, string>, components?: ComponentLookup): void {
  for (const entity of entities) {
    if (entity.parent) entity.parent = mapEntityId(ids, entity.parent);
    for (const component of entity.components) {
      for (const [key, value] of Object.entries(component.props)) {
        if (typeof value === "string" && isEntityField(components, component.type, key)) component.props[key] = mapEntityId(ids, value);
      }
    }
    for (const override of entity.prefab?.overrides ?? []) {
      if (typeof override.value === "string" && isEntityField(components, override.component, override.key)) {
        override.value = mapEntityId(ids, override.value);
      }
    }
  }
}

/** Where an entity of an expanded scene came from, when it came from a prefab. */
export interface EntityOrigin {
  /** Id of the instance entity in the scene document. */
  instance: string;
  /** The entity's place in the prefab, as a `PrefabOverride` names it; "" is the root. */
  rel: string;
  /** The component types the prefab gave it. On the root, others were added to the instance. */
  inherited: string[];
  /** What the instance overrides on it; see `overrideKey`. */
  overridden: Set<string>;
}

/** How `EntityOrigin.overridden` names a prop of a component, or a field of the entity. */
export const overrideKey = (component: string | undefined, key: string) => (component ? `${component}:${key}` : key);

export interface ExpandSources {
  /** The prefab a reference names, with a key that is the same for every reference to it. */
  prefab(ref: string): { key: string; doc: PrefabDoc } | undefined;
  /** Component definitions, for telling which props hold entity ids. */
  component?: ComponentLookup;
}

export interface ExpandedScene {
  /** The scene with every prefab instance replaced by plain entities. */
  scene: SceneDoc;
  origins: Map<string, EntityOrigin>;
  problems: string[];
}

function applyOverride(target: Entity, override: PrefabOverride): boolean {
  const { component, key, value } = override;
  if (component !== undefined) {
    const instance = target.components.find((c) => c.type === component);
    if (!instance) return false;
    instance.props[key] = structuredClone(value);
    return true;
  }
  const vec3 = Vec3.safeParse(value);
  if (key === "name" && typeof value === "string") target.name = value;
  else if (key === "enabled" && typeof value === "boolean") target.enabled = value;
  else if (key === "tags" && Array.isArray(value)) target.tags = value.map(String);
  else if ((key === "position" || key === "rotation" || key === "scale") && vec3.success) target.transform[key] = vec3.data;
  else return false;
  return true;
}

/**
 * Replaces each prefab instance of a scene with the entities it stands for.
 * The instance keeps its id as the prefab's root; an entity under it gets
 * `<instance id>/<its id in the prefab>`, and so on down through prefabs
 * nested in prefabs. Entities that are not instances pass through as they
 * are, so the result must not be changed in place.
 */
export function expandScene(scene: SceneDoc, sources: ExpandSources): ExpandedScene {
  const origins = new Map<string, EntityOrigin>();
  const problems: string[] = [];

  const expand = (instance: Entity, stack: string[]): Entity[] => {
    const { prefab: link, ...plain } = instance;
    const found = sources.prefab(link!.asset);
    if (!found) {
      problems.push(`${instance.name}: its prefab ${link!.asset} is not in the project`);
      return [plain];
    }
    if (stack.includes(found.key) || stack.length >= 16) {
      problems.push(`${instance.name}: its prefab contains itself`);
      return [plain];
    }
    const [root] = found.doc.entities;
    const ids = new Map(found.doc.entities.map((e) => [e.id, e === root ? instance.id : `${instance.id}/${e.id}`]));
    const result: Entity[] = [];
    for (const local of found.doc.entities) {
      const copy = structuredClone(local);
      // Ids inside a prefab are its own; outside they are the instance's.
      remapEntityRefs([copy], ids, sources.component);
      const entity: Entity = local === root
        ? {
          ...copy, id: instance.id, name: instance.name, parent: instance.parent, enabled: instance.enabled,
          tags: instance.tags, transform: instance.transform,
          components: [...copy.components, ...structuredClone(instance.components)],
        }
        : { ...copy, id: ids.get(local.id)!, parent: local.parent && local.parent !== local.id && ids.has(local.parent) ? copy.parent : instance.id };
      if (entity.prefab) result.push(...expand(entity, [...stack, found.key]));
      else result.push(entity);
    }

    const byId = new Map(result.map((e) => [e.id, e]));
    if (stack.length === 0) {
      for (const entity of result) {
        const types = entity.components.map((c) => c.type);
        origins.set(entity.id, {
          instance: instance.id,
          rel: entity.id === instance.id ? "" : entity.id.slice(instance.id.length + 1),
          inherited: entity.id === instance.id ? types.slice(0, types.length - instance.components.length) : types,
          overridden: new Set(),
        });
      }
    }
    for (const override of link!.overrides) {
      const id = override.entity === "" ? instance.id : `${instance.id}/${override.entity}`;
      const target = byId.get(id);
      // The root's own fields are the instance's, never an override.
      if (!target || (override.entity === "" && override.component === undefined)) continue;
      if (applyOverride(target, override) && stack.length === 0) {
        origins.get(id)!.overridden.add(overrideKey(override.component, override.key));
      }
    }
    return result;
  };

  if (!scene.entities.some((e) => e.prefab)) return { scene, origins, problems };
  const entities: Entity[] = [];
  for (const entity of scene.entities) {
    if (entity.prefab) entities.push(...expand(entity, []));
    else entities.push(entity);
  }
  return { scene: { ...scene, entities }, origins, problems };
}

export * from "./outline.ts";
export * from "./shader.ts";
