// The project's packages on the left, the assets of the chosen one on the
// right. Double-click or drag an asset to use it in the scene; right-click
// one of the project's own to rename, copy or delete it. New assets and
// imports come from the File menu, or from files dropped here. A column at the
// far right, which the info button shows and hides, tells what the asset
// clicked is, or the package when none is. The assets show as icons or as a
// list, whichever was last chosen.
import type { AssetRecord, AssetType } from "@rive3d/core";
import { FolderOpen, Info, LayoutGrid, List, Package, PackagePlus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, assetUrl } from "@/lib/api";
import { importFiles } from "@/lib/create";
import { cn } from "@/lib/utils";
import { AssetInfo, PackageInfo, TYPE_HINTS, TYPE_ICONS } from "@/panels/AssetInfo";
import {
  ASSET_DRAG_TYPE, applyAsset, browsePackage, buildList, copyToProject, deleteAsset, duplicateAsset, logMessage, renameAsset, setBuildList,
  setProject, switchTo, useEditor,
} from "@/store/editor";

type ViewStyle = "icons" | "list";
const VIEW_KEY = "rive3d.projectView";
const INFO_KEY = "rive3d.projectInfo";
const VIEWS = [
  { style: "icons", label: "Icons", Icon: LayoutGrid },
  { style: "list", label: "List", Icon: List },
] as const;

function AssetTile({ asset, view, picked, onPick }: { asset: AssetRecord; view: ViewStyle; picked: boolean; onPick: () => void }) {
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
      aria-pressed={picked}
      onClick={(event) => { event.stopPropagation(); onPick(); }}
      onContextMenu={onPick}
      onDragStart={(event) => event.dataTransfer.setData(ASSET_DRAG_TYPE, asset.guid)}
      onDoubleClick={() => void applyAsset(asset.guid)}
      title={`${asset.path}\n${TYPE_HINTS[asset.type]}${order ? `\nScene ${order} of the build${order === 1 ? ", where it starts" : ""}` : ""}${asset.source ? `\nImported from ${asset.source.fileName}` : ""}`}
      className={cn(
        "hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none",
        view === "icons"
          ? "flex w-[84px] flex-col items-center gap-1 rounded-md p-1.5 text-center"
          : "flex h-6 w-full shrink-0 items-center gap-2 rounded-sm px-1.5 text-left",
        current && "bg-accent",
        picked && "ring-1 ring-selection ring-inset",
      )}
    >
      {view === "icons" ? (
        <>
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
        </>
      ) : (
        <>
          {asset.type === "texture"
            ? <img src={assetUrl(asset.guid)} alt="" loading="lazy" draggable={false} className="size-4 shrink-0 rounded-sm object-cover" />
            : <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />}
          <span className="truncate">{asset.name}</span>
          {order > 0 && (
            <span className="grid h-3.5 min-w-3.5 shrink-0 place-items-center rounded-full bg-primary px-0.5 text-[9px] font-semibold text-primary-foreground tabular-nums">
              {order}
            </span>
          )}
          <span className="ml-auto shrink-0 pl-2 text-[11px] text-muted-foreground">{asset.type}</span>
        </>
      )}
    </button>
  );
  const copyable = asset.package !== "project" && (asset.type === "material" || asset.type === "shader");
  if (!editable && asset.type !== "scene" && asset.type !== "shader" && !copyable) return tile;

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
        {asset.type === "shader" && <ContextMenuItem onClick={() => void applyAsset(asset.guid)}>{editable ? "Edit code" : "View code"}</ContextMenuItem>}
        {copyable && <ContextMenuItem onClick={() => void copyToProject(asset.guid).then((guid) => guid && browsePackage("project"))}>Copy to project</ContextMenuItem>}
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
  const selected = useEditor((s) => s.browsing);
  const setSelected = browsePackage;
  const [filter, setFilter] = useState<AssetType | "all">("all");
  const [picked, setPicked] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [view, setView] = useState<ViewStyle>(() => (localStorage.getItem(VIEW_KEY) === "list" ? "list" : "icons"));
  const chooseView = (style: ViewStyle) => {
    localStorage.setItem(VIEW_KEY, style);
    setView(style);
  };
  const [showInfo, setShowInfo] = useState(() => localStorage.getItem(INFO_KEY) !== "0");
  const chooseInfo = (shown: boolean) => {
    localStorage.setItem(INFO_KEY, shown ? "1" : "0");
    setShowInfo(shown);
  };
  if (!project) return null;

  const pkg = project.packages.find((p) => p.name === selected) ?? project.packages[0];
  const assets = project.assets.filter((a) => a.package === pkg.name);
  const types = [...new Set(assets.map((a) => a.type))].sort();
  const shown = assets.filter((a) => filter === "all" || a.type === filter);
  // Only what is in view stays picked.
  const info = shown.find((a) => a.guid === picked);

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
        <div className="flex h-7 shrink-0 items-center gap-1 overflow-hidden border-b px-1.5">
          {/* The kinds give way when the panel is narrow; the view buttons stay. */}
          <div className="flex min-w-0 items-center gap-1 overflow-hidden">
          {(["all", ...types] as const).map((type) => (
            <button
              key={type}
              type="button"
              onClick={() => setFilter(type)}
              className={cn("shrink-0 rounded-sm px-1.5 py-0.5 capitalize", filter === type ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground")}
            >
              {type === "all" ? "All" : type === "lens" ? "lenses" : `${type}s`}
            </button>
          ))}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {VIEWS.map(({ style, label, Icon }) => (
              <Button
                key={style}
                variant="ghost"
                size="icon-xs"
                aria-label={`${label} view`}
                aria-pressed={view === style}
                title={`Show as ${label.toLowerCase()}`}
                className={cn(view === style ? "bg-accent text-foreground" : "text-muted-foreground")}
                onClick={() => chooseView(style)}
              >
                <Icon />
              </Button>
            ))}
            <div className="mx-0.5 h-3.5 w-px bg-border" />
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Info"
              aria-pressed={showInfo}
              title={showInfo ? "Hide info" : "Show info about what is selected"}
              className={cn(showInfo ? "bg-accent text-foreground" : "text-muted-foreground")}
              onClick={() => chooseInfo(!showInfo)}
            >
              <Info />
            </Button>
          </div>
        </div>
        <div
          className={cn("flex min-h-0 flex-1 overflow-auto", view === "icons" ? "flex-wrap content-start gap-1 p-2" : "flex-col p-1")}
          onClick={() => setPicked(null)}
        >
          {shown.map((asset) => (
            <AssetTile key={asset.guid} asset={asset} view={view} picked={asset.guid === picked} onPick={() => setPicked(asset.guid)} />
          ))}
          {shown.length === 0 && (
            <div className="p-3 text-muted-foreground">
              {pkg.readOnly ? "Nothing of this kind in the package." : "Nothing here yet. Import an .fbx or .glb model or an image from the File menu, or drop one on this panel."}
            </div>
          )}
        </div>
      </div>
      {showInfo && (info
        ? <AssetInfo asset={info} onClose={() => chooseInfo(false)} />
        : <PackageInfo pkg={pkg} assets={assets} onClose={() => chooseInfo(false)} />)}
      <AddPackageDialog open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}
