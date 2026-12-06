// The project's packages on the left, the assets of the chosen one on the
// right. Double-click or drag an asset to use it in the scene; right-click
// one of the project's own to rename, copy or delete it.
import type { AssetRecord, AssetType } from "@rive3d/core";
import {
  Box, Clapperboard, Code2, FolderOpen, Image as ImageIcon, Package, PackagePlus, Palette, Puzzle, Shapes,
  Trash2, Upload,
} from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, assetUrl } from "@/lib/api";
import { IMPORT_EXTENSIONS, importModel } from "@/lib/importModel";
import { cn } from "@/lib/utils";
import {
  ASSET_DRAG_TYPE, applyAsset, buildList, deleteAsset, duplicateAsset, logMessage, renameAsset, setBuildList,
  setProject, switchTo, useEditor,
} from "@/store/editor";

const TYPE_ICONS: Record<AssetType, typeof Box> = {
  scene: Clapperboard, model: Box, material: Palette, shader: Code2, prefab: Shapes, component: Puzzle, texture: ImageIcon,
};
const TYPE_HINTS: Record<AssetType, string> = {
  scene: "Double-click to open",
  model: "Double-click to add to the scene",
  material: "Double-click to apply to the selected entity",
  shader: "Pick it as a material's shader in the inspector",
  prefab: "Double-click to add an instance to the scene",
  component: "Add it to an entity from the inspector",
  texture: "Pick it as a material's texture in the inspector",
};

function AssetTile({ asset }: { asset: AssetRecord }) {
  const Icon = TYPE_ICONS[asset.type];
  const current = useEditor((s) => s.sceneGuid === asset.guid);
  const dirty = useEditor((s) => s.dirty);
  // Its place among the scenes a build ships, from 1, or 0.
  const order = useEditor((s) => (asset.type === "scene" && s.project ? buildList().indexOf(asset.guid) + 1 : 0));
  const editable = asset.package === "project" && asset.type !== "component";
  const tile = (
    <button
      type="button"
      draggable
      onDragStart={(event) => event.dataTransfer.setData(ASSET_DRAG_TYPE, asset.guid)}
      onDoubleClick={() => void applyAsset(asset.guid)}
      title={`${asset.path}\n${TYPE_HINTS[asset.type]}${order ? `\nScene ${order} of the build${order === 1 ? ", where it starts" : ""}` : ""}${asset.source ? `\nImported from ${asset.source.fileName}` : ""}`}
      className={cn(
        "flex w-[84px] flex-col items-center gap-1 rounded-md p-1.5 text-center hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none",
        current && "bg-accent",
      )}
    >
      <div className="relative grid size-11 place-items-center rounded-md bg-background/70">
        {asset.type === "texture"
          ? <img src={assetUrl(asset.guid)} alt="" loading="lazy" draggable={false} className="size-full rounded-md object-cover" />
          : <Icon className="size-5 text-muted-foreground" strokeWidth={1.5} />}
        {order > 0 && (
          <span className="absolute -top-1 -right-1 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-primary px-0.5 text-[9px] font-semibold text-primary-foreground tabular-nums">
            {order}
          </span>
        )}
      </div>
      <span className="line-clamp-2 w-full text-[11px] leading-tight break-words">{asset.name}</span>
      <span className="text-[10px] text-muted-foreground">{asset.type}</span>
    </button>
  );
  if (!editable && asset.type !== "scene") return tile;

  const list = buildList();
  const rename = () => {
    if (current && dirty) return logMessage("info", `Save ${asset.name} before renaming it`);
    const name = window.prompt(`New name for ${asset.name}`, asset.name);
    if (name?.trim() && name.trim() !== asset.name) void renameAsset(asset.guid, name.trim());
  };
  const remove = () => {
    const warning = asset.type === "scene" || asset.type === "prefab" ? "" : " Whatever uses it will be left without it.";
    if (window.confirm(`Delete ${asset.name}? Its file is removed from the project folder.${warning}`)) void deleteAsset(asset.guid);
  };
  return (
    <ContextMenu>
      <ContextMenuTrigger render={tile} />
      <ContextMenuContent>
        {asset.type === "scene" && <ContextMenuItem onClick={() => void switchTo(asset.guid)}>Open</ContextMenuItem>}
        {asset.type === "prefab" && editable && <ContextMenuItem onClick={() => void switchTo(asset.guid)}>Edit prefab</ContextMenuItem>}
        {asset.type === "scene" && (order === 0
          ? <ContextMenuItem onClick={() => void setBuildList([...list, asset.guid])}>Add to the build</ContextMenuItem>
          : (
            <>
              {order > 1 && <ContextMenuItem onClick={() => void setBuildList([asset.guid, ...list.filter((g) => g !== asset.guid)])}>Make it the starting scene</ContextMenuItem>}
              <ContextMenuItem onClick={() => void setBuildList(list.filter((g) => g !== asset.guid))}>Remove from the build</ContextMenuItem>
            </>
          ))}
        {editable && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={rename}>Rename…</ContextMenuItem>
            <ContextMenuItem onClick={() => void duplicateAsset(asset.guid)}>Duplicate</ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onClick={remove}>Delete</ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function AddPackageDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    try {
      const project = await api.setPackage(name.trim(), `file:${path.trim()}`);
      setProject(project);
      const problem = project.problems.find((p) => p.startsWith(`Package ${name.trim()}`));
      if (problem) {
        // Leave nothing half-added behind a bad path or name.
        setProject(await api.setPackage(name.trim(), null));
        setError(problem);
        return;
      }
      logMessage("info", `Added package ${name.trim()}`);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add a package</DialogTitle>
          <DialogDescription>
            A package is a folder with a rive3d.package.json. Give its name from that file and its path, absolute or relative to the project folder.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <Input placeholder="Package name, e.g. example.studio-kit" value={name} onChange={(e) => setName(e.target.value)} />
          <Input placeholder="Folder, e.g. ../packages/studio-kit" value={path} onChange={(e) => setPath(e.target.value)} />
          {error && <p className="text-xs text-destructive select-text">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!name.trim() || !path.trim()} onClick={() => void submit()}>Add package</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ProjectPanel() {
  const project = useEditor((s) => s.project);
  const [selected, setSelected] = useState("project");
  const [filter, setFilter] = useState<AssetType | "all">("all");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  if (!project) return null;

  const pkg = project.packages.find((p) => p.name === selected) ?? project.packages[0];
  const assets = project.assets.filter((a) => a.package === pkg.name);
  const types = [...new Set(assets.map((a) => a.type))].sort();
  const shown = assets.filter((a) => filter === "all" || a.type === filter);

  const importFiles = async (files: FileList | File[]) => {
    setBusy(true);
    for (const file of files) {
      try {
        const result = await importModel(file);
        setProject(result.project);
        logMessage("info", `Imported ${file.name}${result.note ? `: ${result.note}` : ""}`);
      } catch (error) {
        logMessage("error", `Import failed: ${(error as Error).message}`);
      }
    }
    setBusy(false);
    setSelected("project");
  };

  const create = async (kind: "scene" | "material") => {
    const name = window.prompt(kind === "scene" ? "Name of the new scene" : "Name of the new material");
    if (!name?.trim()) return;
    const safe = name.trim().replace(/[^\w .-]+/g, "_");
    try {
      const result = kind === "scene"
        ? await api.createAsset(`scenes/${safe}.scene.json`, JSON.stringify({ version: 1, entities: [] }))
        : await api.createAsset(`materials/${safe}.material.json`, JSON.stringify({ version: 1, shader: null, color: [0.8, 0.8, 0.8] }));
      setProject(result.project);
      if (kind === "scene") await applyAsset(result.guid);
    } catch (error) {
      logMessage("error", (error as Error).message);
    }
  };

  return (
    <div
      className="flex h-full"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (event.dataTransfer.files.length > 0) {
          event.preventDefault();
          void importFiles(event.dataTransfer.files);
        }
      }}
    >
      <div className="flex w-52 shrink-0 flex-col border-r">
        <div className="flex h-7 items-center justify-between border-b pr-1 pl-2.5 text-muted-foreground">
          Packages
          <Button variant="ghost" size="icon-xs" aria-label="Add package" title="Add a package" onClick={() => setAdding(true)}>
            <PackagePlus />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto py-1">
          {project.packages.map((p) => (
            <div
              key={p.name}
              role="button"
              tabIndex={0}
              onClick={() => { setSelected(p.name); setFilter("all"); }}
              onKeyDown={(event) => event.key === "Enter" && setSelected(p.name)}
              title={`${p.name} ${p.version}\n${p.dir}${p.description ? `\n${p.description}` : ""}`}
              className={cn("group flex h-[24px] cursor-default items-center gap-1.5 px-2.5", p.name === pkg.name ? "bg-selection text-white" : "hover:bg-accent/60")}
            >
              {p.source === "project" ? <FolderOpen className="size-3.5 shrink-0" /> : <Package className="size-3.5 shrink-0" />}
              <span className="truncate">{p.displayName}</span>
              {p.source === "builtin" && <span className="ml-auto text-[10px] opacity-60">built-in</span>}
              {p.source.startsWith("file:") && (
                <button
                  type="button"
                  aria-label={`Remove ${p.displayName}`}
                  className="ml-auto hidden rounded-sm p-0.5 group-hover:block hover:bg-black/30"
                  onClick={async (event) => {
                    event.stopPropagation();
                    if (!window.confirm(`Remove ${p.displayName} from this project? Its files are not deleted.`)) return;
                    setProject(await api.setPackage(p.name, null));
                    setSelected("project");
                  }}
                >
                  <Trash2 className="size-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-7 shrink-0 items-center gap-1 border-b px-1.5">
          {(["all", ...types] as const).map((type) => (
            <button
              key={type}
              type="button"
              onClick={() => setFilter(type)}
              className={cn("rounded-sm px-1.5 py-0.5 capitalize", filter === type ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground")}
            >
              {type === "all" ? "All" : `${type}s`}
            </button>
          ))}
          {!pkg.readOnly && (
            <div className="ml-auto flex items-center gap-1">
              <Button variant="ghost" size="xs" onClick={() => void create("scene")}>New scene</Button>
              <Button variant="ghost" size="xs" onClick={() => void create("material")}>New material</Button>
              <Button variant="secondary" size="xs" disabled={busy} onClick={() => fileInput.current?.click()}>
                <Upload /> {busy ? "Importing…" : "Import"}
              </Button>
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                accept={IMPORT_EXTENSIONS.join(",")}
                onChange={(event) => {
                  if (event.target.files) void importFiles([...event.target.files]);
                  event.target.value = "";
                }}
              />
            </div>
          )}
          {pkg.readOnly && <span className="ml-auto pr-1 text-[11px] text-muted-foreground">read-only · {pkg.source === "builtin" ? "ships with the editor" : pkg.source}</span>}
        </div>
        <div className="flex min-h-0 flex-1 flex-wrap content-start gap-1 overflow-auto p-2">
          {shown.map((asset) => <AssetTile key={asset.guid} asset={asset} />)}
          {shown.length === 0 && (
            <div className="p-3 text-muted-foreground">
              {pkg.readOnly ? "Nothing of this kind in the package." : "Nothing here yet. Import an .fbx or .glb model or an image, or drop one on this panel."}
            </div>
          )}
        </div>
      </div>
      <AddPackageDialog open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}
