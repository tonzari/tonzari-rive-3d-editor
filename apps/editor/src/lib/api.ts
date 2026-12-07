// Calls to the local server.
import type { AssetRecord, ComponentDef, ProjectManifest, RiveOutline, SceneConnections } from "@rive3d/core";

export interface PackageInfo {
  name: string;
  displayName: string;
  version: string;
  description?: string;
  dir: string;
  source: string;
  readOnly: boolean;
}

export interface ProjectPayload {
  name: string;
  dir: string;
  manifest: ProjectManifest;
  packages: PackageInfo[];
  assets: AssetRecord[];
  components: Record<string, ComponentDef>;
  problems: string[];
}

export interface BuildStatus {
  signedIn: boolean;
  /** What `rive whoami` says when signed in. */
  account: string | null;
  workspaces: Array<{ id: number; name: string; writable: boolean; current: boolean }>;
  outputDir: string;
  fileName: string | null;
  files: Array<{ name: string; bytes: number; modified: number }>;
  login: { running: boolean; lines: string[] };
}

export interface BuildResult {
  ok: boolean;
  /** How far it got: the local check, the account, or the signed build. */
  stage: "check" | "account" | "workspace" | "publish";
  fileName: string;
  outputDir: string;
  bytes?: number;
  /** An example web page written beside the built file. */
  pageName?: string;
  ms: number;
  warnings: string[];
  log: string[];
  /** The scenes in the file, first the one it starts in. */
  scenes?: string[];
  /** The view model properties the app around the riv drives and listens to. */
  properties?: Array<{ name: string; kind: string; direction: "in" | "out" | "both" }>;
}

export interface RiveStatus {
  signedIn: boolean;
  account: string | null;
  login: { running: boolean; lines: string[] };
  /** The project's Rive folder, which holds what is made in the Rive editor. */
  folder: string;
  /** The Rive file the project is linked to, once it has been pushed. */
  linked: { projectId: number; fileId: number } | null;
  /** Where a new file can be made; listed only while there is no link. */
  projects: Array<{ id: number; name: string }>;
}

export interface RiveOutlinePayload {
  /** What the project's Rive folder holds; null before the first push or pull. */
  outline: RiveOutline | null;
  /** Why the markup could not be read, when it could not. */
  problem: string | null;
  /** What the saved scenes of the build list connect to the view model. */
  connections: SceneConnections;
  linked: { projectId: number; fileId: number } | null;
  /** When the folder last took in the Rive file, in ms since the epoch. */
  syncedAt: number | null;
}

export interface RiveSyncResult {
  ok: boolean;
  /** What the Rive CLI printed. */
  log: string[];
  /** What the user should know: compile warnings, edits that are not kept. */
  notes: string[];
  status: RiveStatus;
  project: ProjectPayload;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error ?? `${response.status} ${response.statusText}`);
  return data as T;
}

export const assetUrl = (guid: string) => `/api/asset/${guid}`;

export const api = {
  project: () => request<ProjectPayload>("/api/project"),
  /** The folder of the open project, the one projects are kept in, and those opened lately, newest first. */
  projects: () =>
    request<{ current: string; projectsDir: string; recent: Array<{ dir: string; name: string }>; canChoose: boolean }>("/api/projects"),
  /** Has the server show the system's folder dialog. Null when it is cancelled. */
  chooseFolder: (purpose: "new" | "open") =>
    request<{ dir: string | null }>("/api/projects/choose", { method: "POST", body: JSON.stringify({ for: purpose }) }),
  /** Either makes the server change project; the editor then has to load again. */
  openProject: (dir: string) =>
    request<ProjectPayload>("/api/projects/open", { method: "POST", body: JSON.stringify({ dir }) }),
  createProject: (dir: string, name: string) =>
    request<ProjectPayload>("/api/projects/create", { method: "POST", body: JSON.stringify({ dir, name }) }),
  rescan: () => request<ProjectPayload>("/api/rescan", { method: "POST" }),
  assetJson: <T>(guid: string) => request<T>(assetUrl(guid)),
  /** The asset's file as text, for the kinds that are: a shader. */
  assetText: async (guid: string) => {
    const response = await fetch(assetUrl(guid));
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    return response.text();
  },
  saveAssetText: (guid: string, text: string) => request<{ ok: true }>(assetUrl(guid), { method: "PUT", body: text }),
  saveAsset: (guid: string, value: unknown) =>
    request<{ ok: true }>(assetUrl(guid), { method: "PUT", body: JSON.stringify(value) }),
  createAsset: (path: string, content: BodyInit, source?: { format: string; fileName: string }, overwrite = false) => {
    const query = new URLSearchParams({ path });
    if (source) {
      query.set("sourceFormat", source.format);
      query.set("sourceName", source.fileName);
    }
    if (overwrite) query.set("overwrite", "1");
    return request<{ guid: string; project: ProjectPayload }>(`/api/assets?${query}`, { method: "POST", body: content });
  },
  setPackage: (name: string, source: string | null) =>
    request<ProjectPayload>("/api/packages", { method: "POST", body: JSON.stringify({ name, source }) }),
  setManifest: (patch: Partial<ProjectManifest>) =>
    request<ProjectPayload>("/api/manifest", { method: "POST", body: JSON.stringify(patch) }),
  renameAsset: (guid: string, name: string) =>
    request<{ guid: string; project: ProjectPayload }>(`${assetUrl(guid)}/rename`, { method: "POST", body: JSON.stringify({ name }) }),
  duplicateAsset: (guid: string) =>
    request<{ guid: string; project: ProjectPayload }>(`${assetUrl(guid)}/duplicate`, { method: "POST" }),
  deleteAsset: (guid: string) => request<{ project: ProjectPayload }>(assetUrl(guid), { method: "DELETE" }),
  /** `project` asks about the riv of the whole build list rather than of one scene. */
  buildStatus: (sceneGuid: string | null, project: boolean) =>
    request<BuildStatus>(`/api/build?${project ? "project=1" : `scene=${encodeURIComponent(sceneGuid ?? "")}`}`),
  /** The open scene goes along as it stands, so a build has its unsaved changes. */
  build: (sceneGuid: string | null, scene: unknown, check: boolean, project: boolean) =>
    request<BuildResult>("/api/build", { method: "POST", body: JSON.stringify({ sceneGuid, scene, check, project }) }),
  buildFileUrl: (name: string) => `/api/build/file/${encodeURIComponent(name)}`,
  buildPageUrl: (name: string) => `/api/build/page/${encodeURIComponent(name)}`,
  /** The page that plays a built file in a resizable container, beside what an app can reach in it. */
  /** Without a name, the newest build. */
  buildTestUrl: (name?: string) => `/api/build/test${name ? `/${encodeURIComponent(name)}` : ""}`,
  revealBuild: (name: string) =>
    request<{ ok: true }>("/api/build/reveal", { method: "POST", body: JSON.stringify({ name }) }),
  setWorkspace: (id: number) =>
    request<{ workspaces: BuildStatus["workspaces"] }>("/api/build/workspace", { method: "POST", body: JSON.stringify({ id }) }),
  riveStatus: () => request<RiveStatus>("/api/rive"),
  riveOutline: () => request<RiveOutlinePayload>("/api/rive/outline"),
  /** Makes a file in the user's Rive account from the saved scenes and links the project to it. */
  riveLink: (projectId: number) =>
    request<RiveSyncResult>("/api/rive/link", { method: "POST", body: JSON.stringify({ projectId }) }),
  rivePull: () => request<RiveSyncResult>("/api/rive/pull", { method: "POST" }),
  /** Pulls first, so that what was made in Rive since is not lost. */
  rivePush: () => request<RiveSyncResult>("/api/rive/push", { method: "POST" }),
  /** Opens the preview's build in Rive's own window, for the status bar it draws only there. */
  riveWindow: () => request<{ ok: boolean }>("/api/preview/window", { method: "POST" }),
  riveOpen: () => request<{ url: string }>("/api/rive/open", { method: "POST" }),
  startLogin: () => request<{ running: boolean }>("/api/build/login", { method: "POST" }),
  cancelLogin: () => request<{ running: boolean }>("/api/build/login", { method: "DELETE" }),
};
