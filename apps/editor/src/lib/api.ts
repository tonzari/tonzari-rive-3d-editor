// Calls to the local server.
import type { AssetRecord, ComponentDef, ProjectManifest } from "@rive3d/core";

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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error ?? `${response.status} ${response.statusText}`);
  return data as T;
}

export const assetUrl = (guid: string) => `/api/asset/${guid}`;

export const api = {
  project: () => request<ProjectPayload>("/api/project"),
  rescan: () => request<ProjectPayload>("/api/rescan", { method: "POST" }),
  assetJson: <T>(guid: string) => request<T>(assetUrl(guid)),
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
  build: () => request<{ ok: boolean; outputDir: string; log: string[] }>("/api/build", { method: "POST" }),
};
