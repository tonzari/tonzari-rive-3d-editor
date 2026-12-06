// Loading a project from disk: its manifest, the packages it uses, and every
// asset in them. Node only.
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { z } from "zod";
import {
  ASSETS_DIR, AssetMeta, type AssetRecord, CORE_PACKAGE, ComponentDef, META_SUFFIX, PACKAGE_FILE,
  PROJECT_FILE, PROJECT_PACKAGE, PackageManifest, PrefabDoc, ProjectManifest, assetDisplayName, assetTypeOf,
  componentId, type ExpandSources,
} from "./schema.ts";

/** The content that ships with the editor, itself a package. */
export const BUILTIN_CORE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../builtin/rive3d.core");

export interface PackageInfo {
  name: string;
  displayName: string;
  version: string;
  description?: string;
  dir: string;
  /** Where it came from: `project`, `builtin`, or the source string. */
  source: string;
  /** Only the project's own assets are edited in place. */
  readOnly: boolean;
}

export interface LoadedAsset extends AssetRecord {
  file: string;
}

export interface Project {
  dir: string;
  manifest: ProjectManifest;
  packages: PackageInfo[];
  assets: Map<string, LoadedAsset>;
  components: Map<string, ComponentDef>;
  /** Where each component's definition file is, for finding its script. */
  componentFiles: Map<string, string>;
  /** Problems found while loading, such as a package that is not there. */
  problems: string[];
}

export async function readJson<T extends z.ZodTypeAny>(file: string, schema: T): Promise<z.infer<T>> {
  return schema.parse(JSON.parse(await readFile(file, "utf8")));
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2) + "\n");
}

function resolveSource(source: string, fromDir: string): string | null {
  if (source.startsWith("file:")) return resolve(fromDir, source.slice(5));
  return null;
}

async function walk(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full, base)));
    else out.push(relative(base, full).split(sep).join("/"));
  }
  return out.sort();
}

/**
 * The guid of an asset. A `.meta` beside the file wins. Without one, the
 * project's own assets get a random guid written to a new `.meta`, so they
 * can be renamed; a package's get one derived from the package name and
 * path, so a package folder is never written to.
 */
async function metaFor(file: string, pkg: PackageInfo, path: string): Promise<AssetMeta> {
  const metaFile = file + META_SUFFIX;
  if (existsSync(metaFile)) return readJson(metaFile, AssetMeta);
  if (pkg.readOnly) {
    const hash = createHash("sha1").update(`${pkg.name}:${path}`).digest("hex");
    return { guid: `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}` };
  }
  const meta: AssetMeta = { guid: randomUUID() };
  await writeJson(metaFile, meta);
  return meta;
}

export async function loadProject(projectDir: string): Promise<Project> {
  const dir = resolve(projectDir);
  const manifest = await readJson(join(dir, PROJECT_FILE), ProjectManifest);
  const problems: string[] = [];
  const packages: PackageInfo[] = [];

  const assetsDir = join(dir, ASSETS_DIR);
  await mkdir(assetsDir, { recursive: true });
  packages.push({
    name: PROJECT_PACKAGE, displayName: "Assets", version: manifest.version,
    dir: assetsDir, source: "project", readOnly: false,
  });

  // The core package is always there; the rest come from the manifest and,
  // through their own manifests, from each other.
  const queue: Array<{ name: string; dir: string | null; source: string }> = [
    { name: CORE_PACKAGE, dir: BUILTIN_CORE_DIR, source: "builtin" },
    ...Object.entries(manifest.packages).map(([name, source]) => ({ name, dir: resolveSource(source, dir), source })),
  ];
  const seen = new Set<string>([PROJECT_PACKAGE]);
  while (queue.length > 0) {
    const next = queue.shift()!;
    if (seen.has(next.name)) continue;
    seen.add(next.name);
    if (!next.dir) {
      problems.push(`Package ${next.name}: unsupported source "${next.source}" (only file: paths for now)`);
      continue;
    }
    const manifestFile = join(next.dir, PACKAGE_FILE);
    if (!existsSync(manifestFile)) {
      problems.push(`Package ${next.name}: no ${PACKAGE_FILE} in ${next.dir}`);
      continue;
    }
    try {
      const pkg = await readJson(manifestFile, PackageManifest);
      if (pkg.name !== next.name) {
        problems.push(`Package ${next.name}: its manifest names it ${pkg.name}`);
      }
      packages.push({
        name: next.name, displayName: pkg.displayName ?? pkg.name, version: pkg.version,
        description: pkg.description, dir: next.dir, source: next.source, readOnly: true,
      });
      for (const [name, source] of Object.entries(pkg.dependencies)) {
        queue.push({ name, dir: resolveSource(source, next.dir), source });
      }
    } catch (error) {
      problems.push(`Package ${next.name}: ${(error as Error).message}`);
    }
  }

  const assets = new Map<string, LoadedAsset>();
  const components = new Map<string, ComponentDef>();
  const componentFiles = new Map<string, string>();
  for (const pkg of packages) {
    for (const path of await walk(pkg.dir)) {
      const fileName = path.split("/").pop()!;
      const type = assetTypeOf(fileName);
      if (!type) continue;
      const file = join(pkg.dir, path);
      try {
        const meta = await metaFor(file, pkg, path);
        if (assets.has(meta.guid)) {
          problems.push(`${pkg.name}/${path}: guid already used by ${assets.get(meta.guid)!.path}`);
          continue;
        }
        assets.set(meta.guid, {
          guid: meta.guid, type, name: assetDisplayName(fileName), package: pkg.name, path, file,
          source: meta.source,
        });
        if (type === "component") {
          const def = await readJson(file, ComponentDef);
          components.set(componentId(pkg.name, def.name), def);
          componentFiles.set(componentId(pkg.name, def.name), file);
        }
      } catch (error) {
        problems.push(`${pkg.name}/${path}: ${(error as Error).message}`);
      }
    }
  }
  return { dir, manifest, packages, assets, components, componentFiles, problems };
}

export function findAsset(project: Project, pkg: string, path: string): LoadedAsset | undefined {
  for (const asset of project.assets.values()) {
    if (asset.package === pkg && asset.path === path) return asset;
  }
  return undefined;
}

/**
 * Finds the asset a reference names. A reference is a guid, or
 * `<package>:<path>` for files written by hand, such as a kit's prefabs.
 */
export function resolveAssetRef(project: Project, ref: unknown): LoadedAsset | undefined {
  if (typeof ref !== "string" || ref === "") return undefined;
  const byGuid = project.assets.get(ref);
  if (byGuid) return byGuid;
  const colon = ref.indexOf(":");
  return colon > 0 ? findAsset(project, ref.slice(0, colon), ref.slice(colon + 1)) : undefined;
}

/**
 * Reads every prefab of the project, for `expandScene`. A file that does not
 * parse is left out and named in `problems`.
 */
export async function prefabSources(project: Project, problems: string[] = []): Promise<ExpandSources> {
  const docs = new Map<string, PrefabDoc>();
  for (const asset of project.assets.values()) {
    if (asset.type !== "prefab") continue;
    try {
      docs.set(asset.guid, await readJson(asset.file, PrefabDoc));
    } catch (error) {
      problems.push(`${asset.package}/${asset.path}: ${(error as Error).message}`);
    }
  }
  return {
    prefab: (ref) => {
      const asset = resolveAssetRef(project, ref);
      const doc = asset && docs.get(asset.guid);
      return doc ? { key: asset.guid, doc } : undefined;
    },
    component: (type) => project.components.get(type),
  };
}

/** The scenes a build of the project ships, first the one it starts in. Missing ones are skipped. */
export function buildScenes(project: Project): LoadedAsset[] {
  const out: LoadedAsset[] = [];
  for (const ref of project.manifest.scenes) {
    const asset = resolveAssetRef(project, ref);
    if (asset?.type === "scene" && !out.includes(asset)) out.push(asset);
  }
  return out;
}
