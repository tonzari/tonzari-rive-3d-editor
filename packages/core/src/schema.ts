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
export const ProjectManifest = z.object({
  name: z.string(),
  version: z.string().default("0.1.0"),
  /** Guid of the scene that opens first and that a build ships. */
  mainScene: z.string().nullable().default(null),
  /** Package name to source. A source is `file:<path relative to the project>`. */
  packages: z.record(z.string()).default({}),
  render: z
    .object({ width: z.number().int().positive(), height: z.number().int().positive() })
    .default({ width: 960, height: 540 }),
});
export type ProjectManifest = z.infer<typeof ProjectManifest>;

export const AssetType = z.enum(["scene", "model", "material", "shader", "prefab", "component", "texture"]);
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
  if (lower.endsWith(".glb")) return "model";
  if (lower.endsWith(".wgsl")) return "shader";
  if (/\.(png|jpe?g|webp)$/.test(lower)) return "texture";
  return null;
}

export function assetDisplayName(fileName: string): string {
  return fileName.replace(/\.(scene|material|prefab|component)\.json$/i, "").replace(/\.[^.]+$/, "");
}

// ---------------------------------------------------------------- components

export const FieldDef = z.object({
  key: z.string(),
  label: z.string().optional(),
  type: z.enum(["number", "boolean", "color", "select", "asset"]),
  default: z.unknown(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  unit: z.string().optional(),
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
   * `Behaviour` from "rive3d", with a field per number, boolean, select
   * (string) or color (`Vector`) field below.
   */
  script: z.string().optional(),
  fields: z.array(FieldDef).default([]),
});
export type ComponentDef = z.infer<typeof ComponentDef>;

/** A component is addressed as `<package>/<name>`. */
export const componentId = (pkg: string, name: string) => `${pkg}/${name}`;
export const MESH_RENDERER = componentId(CORE_PACKAGE, "MeshRenderer");
export const CAMERA = componentId(CORE_PACKAGE, "Camera");
export const LIGHT = componentId(CORE_PACKAGE, "Light");

// --------------------------------------------------------------------- scene

export const ComponentInstance = z.object({
  type: z.string(),
  props: z.record(z.unknown()).default({}),
});
export type ComponentInstance = z.infer<typeof ComponentInstance>;

export const Transform = z.object({
  position: Vec3.default([0, 0, 0]),
  /** Euler angles in degrees, applied in XYZ order as three.js does. */
  rotation: Vec3.default([0, 0, 0]),
  scale: Vec3.default([1, 1, 1]),
});
export type Transform = z.infer<typeof Transform>;

export const Entity = z.object({
  id: z.string(),
  name: z.string(),
  parent: z.string().nullable().default(null),
  enabled: z.boolean().default(true),
  transform: Transform.default({}),
  components: z.array(ComponentInstance).default([]),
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

/** `*.prefab.json`: entities to drop into a scene. Parents are within the prefab. */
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
});
export type MaterialDoc = z.infer<typeof MaterialDoc>;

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

/** Vertical field of view in degrees for a lens on a sensor, both in mm. */
export function fovFromLens(focalLength: number, sensorHeight: number): number {
  return (2 * Math.atan(sensorHeight / (2 * Math.max(focalLength, 0.001))) * 180) / Math.PI;
}

/** Copies a prefab's entities with fresh ids, ready to append to a scene. */
export function instantiatePrefab(prefab: PrefabDoc, newId: () => string, parent: string | null = null): Entity[] {
  const ids = new Map(prefab.entities.map((e) => [e.id, newId()]));
  return prefab.entities.map((e) => ({
    ...structuredClone(e),
    id: ids.get(e.id)!,
    parent: e.parent && ids.has(e.parent) ? ids.get(e.parent)! : parent,
  }));
}
