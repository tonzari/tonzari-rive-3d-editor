// The scene's entities as a tree. Drag one onto another to reparent it,
// right-click for actions, double-click to rename. Entities that come from a
// prefab are tinted; below the instance itself their place in the tree is
// the prefab's to decide.
import type { Entity, SceneDoc } from "@rive3d/core";
import { Box, Camera, ChevronDown, ChevronRight, Lightbulb, Plus, Shapes, Square } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  ASSET_DRAG_TYPE, ENTITY_DRAG_TYPE, addEntity, applyAsset, componentDef, createPrefab, deleteEntity,
  duplicateEntity, reparent, resolveAsset, select, setEntityField, switchTo, unpackPrefab, useEditor,
} from "@/store/editor";

function EntityIcon({ entity, instance }: { entity: Entity; instance: boolean }) {
  const previews = entity.components.map((c) => componentDef(c.type)?.preview);
  const className = "size-3.5 shrink-0 opacity-70";
  if (instance) return <Shapes className={className} />;
  if (previews.includes("camera")) return <Camera className={className} />;
  if (previews.includes("light")) return <Lightbulb className={className} />;
  if (previews.includes("mesh")) return <Box className={className} />;
  return <Square className={className} />;
}

function Row({ entity, scene, depth }: { entity: Entity; scene: SceneDoc; depth: number }) {
  const selected = useEditor((s) => s.selectedId === entity.id);
  const [open, setOpen] = useState(true);
  const [renaming, setRenaming] = useState(false);
  const [dropTarget, setDropTarget] = useState(false);
  const children = scene.entities.filter((e) => e.parent === entity.id);
  const origin = useEditor((s) => s.origins.get(entity.id));
  // The instance itself is the scene's to move, copy and delete; what it brings is not.
  const prefabChild = origin !== undefined && origin.rel !== "";
  const prefabAsset = useEditor((s) => (origin && !prefabChild ? s.scene?.entities.find((e) => e.id === entity.id)?.prefab?.asset : undefined));
  const prefab = resolveAsset(prefabAsset);

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger
          draggable={!prefabChild}
          onDragStart={(event: React.DragEvent) => event.dataTransfer.setData(ENTITY_DRAG_TYPE, entity.id)}
          onDragOver={(event: React.DragEvent) => {
            if (event.dataTransfer.types.includes(ENTITY_DRAG_TYPE)) {
              event.preventDefault();
              event.stopPropagation();
              setDropTarget(true);
            }
          }}
          onDragLeave={() => setDropTarget(false)}
          onDrop={(event: React.DragEvent) => {
            setDropTarget(false);
            const id = event.dataTransfer.getData(ENTITY_DRAG_TYPE);
            if (id) {
              event.stopPropagation();
              reparent(id, entity.id);
            }
          }}
          onClick={() => select(entity.id)}
          onContextMenu={() => select(entity.id)}
          onDoubleClick={() => setRenaming(true)}
          className={cn(
            "flex h-[22px] items-center gap-1 pr-2 text-xs",
            selected ? "bg-selection text-white" : origin ? "text-sky-300 hover:bg-accent/60" : "hover:bg-accent/60",
            dropTarget && "outline outline-1 -outline-offset-1 outline-primary",
            !entity.enabled && "opacity-45",
          )}
          style={{ paddingLeft: 4 + depth * 14 }}
        >
          <button
            type="button"
            className={cn("grid size-4 place-items-center", children.length === 0 && "invisible")}
            onClick={(event) => {
              event.stopPropagation();
              setOpen(!open);
            }}
            aria-label={open ? "Collapse" : "Expand"}
          >
            {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          </button>
          <EntityIcon entity={entity} instance={origin !== undefined && !prefabChild} />
          {renaming ? (
            <input
              autoFocus
              defaultValue={entity.name}
              className="h-[18px] min-w-0 flex-1 rounded-sm bg-background px-1 text-foreground outline outline-1 outline-primary"
              onBlur={(event) => {
                const name = event.target.value.trim();
                if (name && name !== entity.name) setEntityField(entity.id, "name", name);
                setRenaming(false);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") setRenaming(false);
                event.stopPropagation();
              }}
            />
          ) : (
            <span className="truncate">{entity.name}</span>
          )}
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onClick={() => addEntity({ parent: entity.id })}>Create empty child</ContextMenuItem>
          <ContextMenuItem onClick={() => setRenaming(true)}>Rename</ContextMenuItem>
          {!prefabChild && <ContextMenuItem onClick={() => duplicateEntity(entity.id)}>Duplicate</ContextMenuItem>}
          {!prefabChild && entity.parent && <ContextMenuItem onClick={() => reparent(entity.id, null)}>Move to root</ContextMenuItem>}
          {!origin && (
            <ContextMenuItem
              onClick={() => {
                const name = window.prompt("Name of the new prefab", entity.name);
                if (name?.trim()) void createPrefab(entity.id, name);
              }}
            >
              Save as prefab…
            </ContextMenuItem>
          )}
          {origin && !prefabChild && (
            <>
              <ContextMenuSeparator />
              {prefab?.package === "project" && <ContextMenuItem onClick={() => void switchTo(prefab.guid)}>Edit prefab</ContextMenuItem>}
              <ContextMenuItem onClick={() => unpackPrefab(entity.id)}>Unpack prefab</ContextMenuItem>
            </>
          )}
          {prefabChild && <ContextMenuItem onClick={() => select(origin.instance)}>Select its prefab instance</ContextMenuItem>}
          {!prefabChild && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem variant="destructive" onClick={() => deleteEntity(entity.id)}>Delete</ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
      {open && children.map((child) => <Row key={child.id} entity={child} scene={scene} depth={depth + 1} />)}
    </>
  );
}

function CreateMenu() {
  const project = useEditor((s) => s.project);
  const prefabs = (project?.assets ?? []).filter((a) => a.type === "prefab");
  const packages = (project?.packages ?? []).filter((p) => prefabs.some((a) => a.package === p.name));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Create entity" />}>
        <Plus />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[70vh] w-56">
        <DropdownMenuItem onClick={() => addEntity()}>Empty</DropdownMenuItem>
        {packages.map((pkg) => (
          <DropdownMenuGroup key={pkg.name}>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{pkg.displayName}</DropdownMenuLabel>
            {prefabs.filter((a) => a.package === pkg.name).map((asset) => (
              <DropdownMenuItem key={asset.guid} onClick={() => void applyAsset(asset.guid)}>{asset.name}</DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Hierarchy() {
  const scene = useEditor((s) => s.view);
  const sceneName = useEditor((s) => (s.sceneGuid ? s.assetIndex.get(s.sceneGuid)?.name : null));
  const editingPrefab = useEditor((s) => s.docType === "prefab");
  if (!scene) return <div className="p-3 text-muted-foreground">No scene open.</div>;
  const ids = new Set(scene.entities.map((e) => e.id));
  const roots = scene.entities.filter((e) => e.parent === null || !ids.has(e.parent));
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-7 shrink-0 items-center gap-1 border-b px-1">
        <CreateMenu />
        <span className="truncate text-muted-foreground">{sceneName}</span>
        {editingPrefab && <span className="ml-auto shrink-0 rounded-sm bg-sky-400/15 px-1.5 text-[10px] text-sky-300" title="Saving changes every scene that uses this prefab">prefab</span>}
      </div>
      <div
        className="min-h-0 flex-1 overflow-auto py-1"
        onClick={(event) => {
          if (event.target === event.currentTarget) select(null);
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes(ENTITY_DRAG_TYPE) || event.dataTransfer.types.includes(ASSET_DRAG_TYPE)) event.preventDefault();
        }}
        onDrop={(event) => {
          const entity = event.dataTransfer.getData(ENTITY_DRAG_TYPE);
          const asset = event.dataTransfer.getData(ASSET_DRAG_TYPE);
          if (entity) reparent(entity, null);
          else if (asset) void applyAsset(asset);
        }}
      >
        {roots.map((entity) => <Row key={entity.id} entity={entity} scene={scene} depth={0} />)}
      </div>
    </div>
  );
}
