// What the asset picked in the project panel is: an overview to read before
// putting it to use. With no asset picked, the same for the package in view.
import {
  type AssetRecord, type AssetType, type ComponentDef, type FieldDef, type LensDoc, type MaterialDoc, type PrefabDoc,
  type SceneDoc, componentId,
} from "@rive3d/core";
import { Aperture, Box, Clapperboard, Code2, FolderOpen, Image as ImageIcon, Package, Palette, Puzzle, Shapes, X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { type PackageInfo as PackageRecord, api, assetUrl } from "@/lib/api";
import { applyAsset, buildList, useEditor } from "@/store/editor";

export const TYPE_ICONS: Record<AssetType, typeof Box> = {
  scene: Clapperboard, model: Box, material: Palette, shader: Code2, prefab: Shapes, component: Puzzle, texture: ImageIcon,
  lens: Aperture,
};
export const TYPE_HINTS: Record<AssetType, string> = {
  scene: "Double-click to open",
  model: "Double-click to add to the scene",
  material: "Double-click to apply to the selected entity",
  shader: "Double-click to open its code. Pick it as a material's shader in the inspector",
  prefab: "Double-click to add an instance to the scene",
  component: "Add it to an entity from the inspector",
  texture: "Pick it as a material's texture in the inspector",
  lens: "Double-click to put on the selected camera",
};
const TYPE_ABOUT: Record<AssetType, string> = {
  scene: "A scene: the entities of one view of the project.",
  model: "A 3D model, for a mesh renderer to draw.",
  material: "A material: how a surface is coloured and shaded.",
  shader: "A surface shader in WGSL, for materials to use.",
  prefab: "A prefab: ready-made entities to place in a scene, which keep following this file.",
  component: "A component: data or behaviour that an entity can carry.",
  texture: "An image, for materials to use as a texture.",
  lens: "A lens: a preset for a camera's optics, which many cameras can share.",
};

/** The asset's file as JSON, for the kinds that are JSON. Null until it arrives. */
function useAssetDoc<T>(asset: AssetRecord, wanted: boolean): T | null {
  const [loaded, setLoaded] = useState<{ guid: string; doc: T } | null>(null);
  // A save or a rescan gives a new project, and with it maybe new content.
  const project = useEditor((s) => s.project);
  useEffect(() => {
    if (!wanted) return;
    let stale = false;
    api.assetJson<T>(asset.guid).then((doc) => !stale && setLoaded({ guid: asset.guid, doc }), () => undefined);
    return () => { stale = true; };
  }, [asset.guid, wanted, project]);
  return wanted && loaded?.guid === asset.guid ? loaded.doc : null;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <div className="text-[10px] tracking-wide text-muted-foreground uppercase">{title}</div>
      {children}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <span className="w-20 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

const show = (value: unknown) =>
  Array.isArray(value) ? value.map((n) => (typeof n === "number" ? +n.toFixed(2) : n)).join(", ") : String(value);

/** A field in a line: its kind, what it starts as and what it can hold. */
function fieldSummary(field: FieldDef): string {
  const unit = field.unit ? ` ${field.unit}` : "";
  const kind = field.type === "trigger" ? "an action the app around the riv can call"
    : field.type === "entity" ? "another entity of the scene"
      : field.type === "asset" ? `a ${field.assetType ?? "project"} asset`
        : field.type === "select" && field.options ? `one of ${field.options.join(", ")}`
          : field.type;
  const parts = [kind];
  if (field.min !== undefined && field.max !== undefined) parts.push(`${field.min} to ${field.max}${unit}`);
  if (field.default !== undefined && field.default !== null && field.type !== "trigger") parts.push(`starts at ${show(field.default)}${unit}`);
  return parts.join(" · ");
}

function ComponentInfo({ asset }: { asset: AssetRecord }) {
  const known = useEditor((s) => s.project?.components[componentId(asset.package, asset.name)]);
  // The file may be named differently from the component in it.
  const read = useAssetDoc<ComponentDef>(asset, !known);
  const def = known ?? read;
  if (!def) return null;
  const fields = def.fields ?? [];
  const events = def.events ?? [];
  return (
    <>
      {def.description && <p className="leading-snug select-text">{def.description}</p>}
      <Section title="Behaviour">
        <span>
          {def.script
            ? <>Runs in the riv, from the script <span className="font-mono text-[11px]">{def.script}</span>.</>
            : "Built into the runtime, with no script of its own."}
        </span>
      </Section>
      <Section title={fields.length > 0 ? "Settings" : "Settings: none"}>
        {fields.map((field) => (
          <div key={field.key} className="leading-snug">
            <span>{field.label ?? field.key}</span>
            <span className="text-muted-foreground"> · {fieldSummary(field)}</span>
          </div>
        ))}
      </Section>
      {events.length > 0 && (
        <Section title="Events it sends to the app">
          <span className="font-mono text-[11px] select-text">{events.join(", ")}</span>
        </Section>
      )}
    </>
  );
}

function EntityList({ entities }: { entities: PrefabDoc["entities"] }) {
  const components = useEditor((s) => s.project?.components);
  const depth = (id: string | null | undefined, seen = 0): number => {
    const parent = entities.find((e) => e.id === id)?.parent;
    return parent && seen < 16 ? 1 + depth(parent, seen + 1) : 0;
  };
  const LIMIT = 12;
  return (
    <>
      {entities.slice(0, LIMIT).map((entity) => {
        const carried = (entity.components ?? []).map((c) => components?.[c.type]?.displayName ?? c.type.split("/").pop());
        return (
          <div key={entity.id} className="truncate leading-snug" style={{ paddingLeft: depth(entity.id) * 10 }}>
            {entity.name}
            {carried.length > 0 && <span className="text-muted-foreground"> · {carried.join(", ")}</span>}
          </div>
        );
      })}
      {entities.length > LIMIT && <div className="text-muted-foreground">and {entities.length - LIMIT} more</div>}
    </>
  );
}

function PrefabInfo({ asset }: { asset: AssetRecord }) {
  const doc = useAssetDoc<PrefabDoc>(asset, true);
  if (!doc) return null;
  return (
    <>
      {doc.description && <p className="leading-snug select-text">{doc.description}</p>}
      <Section title={`Contains ${doc.entities.length} ${doc.entities.length === 1 ? "entity" : "entities"}`}>
        <EntityList entities={doc.entities} />
      </Section>
    </>
  );
}

function SceneInfo({ asset }: { asset: AssetRecord }) {
  const doc = useAssetDoc<SceneDoc>(asset, true);
  const order = useEditor((s) => (s.project ? buildList().indexOf(asset.guid) + 1 : 0));
  const entities = doc?.entities ?? [];
  return (
    <>
      <Section title="Build">
        <span>{order === 0 ? "Not in the build." : order === 1 ? "Scene 1 of the build, where it starts." : `Scene ${order} of the build.`}</span>
      </Section>
      {doc && (
        <Section title={`Contains ${entities.length} ${entities.length === 1 ? "entity" : "entities"}`}>
          <EntityList entities={entities} />
        </Section>
      )}
    </>
  );
}

function MaterialInfo({ asset }: { asset: AssetRecord }) {
  const doc = useAssetDoc<MaterialDoc>(asset, true);
  const assets = useEditor((s) => s.project?.assets);
  if (!doc) return null;
  const color = doc.color ?? [1, 1, 1];
  const nameOf = (guid: string) => assets?.find((a) => a.guid === guid)?.name ?? "missing";
  return (
    <Section title="Surface">
      <Fact label="Colour">
        <span className="inline-flex items-center gap-1.5">
          <span className="size-3 rounded-sm border" style={{ background: `rgb(${color.map((c) => Math.round(c * 255)).join(" ")})` }} />
          {show(color)}
        </span>
      </Fact>
      <Fact label="Shader">{doc.shader ? nameOf(doc.shader) : "Standard lit"}</Fact>
      <Fact label="Texture">{doc.texture ? nameOf(doc.texture) : "None"}</Fact>
    </Section>
  );
}

function LensInfo({ asset }: { asset: AssetRecord }) {
  const doc = useAssetDoc<LensDoc>(asset, true);
  if (!doc) return null;
  return (
    <Section title="Optics">
      <Fact label="Focal length">{doc.focalLength} mm</Fact>
      <Fact label="Aperture">f/{doc.aperture}</Fact>
    </Section>
  );
}

function TextureInfo({ asset }: { asset: AssetRecord }) {
  const [size, setSize] = useState<{ guid: string; text: string } | null>(null);
  return (
    <>
      <img
        src={assetUrl(asset.guid)}
        alt=""
        draggable={false}
        className="max-h-40 w-full rounded-md bg-background/70 object-contain"
        onLoad={(event) => setSize({ guid: asset.guid, text: `${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight} px` })}
      />
      {size?.guid === asset.guid && <Section title="Image"><Fact label="Size">{size.text}</Fact></Section>}
    </>
  );
}

function InfoColumn({ icon: Icon, name, kind, onClose, children }: {
  icon: typeof Box; name: string; kind: string; onClose: () => void; children: ReactNode;
}) {
  return (
    <div className="flex w-72 shrink-0 flex-col border-l">
      <div className="flex h-7 shrink-0 items-center gap-1.5 border-b pr-1 pl-2.5">
        <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
        <span className="truncate">{name}</span>
        <span className="text-[10px] text-muted-foreground">{kind}</span>
        <Button variant="ghost" size="icon-xs" className="ml-auto" aria-label="Hide info" title="Hide info" onClick={onClose}>
          <X />
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 content-start gap-3 overflow-auto p-2.5 text-[12px]">{children}</div>
    </div>
  );
}

export function AssetInfo({ asset, onClose }: { asset: AssetRecord; onClose: () => void }) {
  const pkg = useEditor((s) => s.project?.packages.find((p) => p.name === asset.package));
  return (
    <InfoColumn icon={TYPE_ICONS[asset.type]} name={asset.name} kind={asset.type} onClose={onClose}>
      <p className="leading-snug text-muted-foreground">{TYPE_ABOUT[asset.type]}</p>
      {asset.type === "component" && <ComponentInfo asset={asset} />}
      {asset.type === "prefab" && <PrefabInfo asset={asset} />}
      {asset.type === "scene" && <SceneInfo asset={asset} />}
      {asset.type === "material" && <MaterialInfo asset={asset} />}
      {asset.type === "lens" && <LensInfo asset={asset} />}
      {asset.type === "texture" && <TextureInfo asset={asset} />}
      {asset.type === "shader" && (
        <Button variant="outline" size="sm" className="justify-self-start" onClick={() => void applyAsset(asset.guid)}>
          <Code2 />
          {asset.package === "project" ? "Edit code" : "View code"}
        </Button>
      )}
      <Section title="How to use it"><span>{TYPE_HINTS[asset.type]}.</span></Section>
      <Section title="File">
        <Fact label="Package">{pkg?.displayName ?? asset.package}{pkg?.readOnly ? " (read-only)" : ""}</Fact>
        <Fact label="Path"><span className="select-text">{asset.path}</span></Fact>
        {asset.source && <Fact label="Imported from">{asset.source.fileName}</Fact>}
      </Section>
    </InfoColumn>
  );
}

const plural = (type: AssetType, count: number) => (count === 1 ? type : type === "lens" ? "lenses" : `${type}s`);

export function PackageInfo({ pkg, assets, onClose }: { pkg: PackageRecord; assets: AssetRecord[]; onClose: () => void }) {
  const own = pkg.source === "project";
  const counts = new Map<AssetType, number>();
  for (const asset of assets) counts.set(asset.type, (counts.get(asset.type) ?? 0) + 1);
  return (
    <InfoColumn icon={own ? FolderOpen : Package} name={pkg.displayName} kind={own ? "project" : "package"} onClose={onClose}>
      <p className="leading-snug text-muted-foreground">
        {own
          ? "The project's own assets, which are edited in place."
          : pkg.source === "builtin"
            ? "A package that ships with the editor. Its assets are read-only."
            : "A package this project uses. Its assets are read-only; copy a material or shader to the project to change it."}
      </p>
      {pkg.description && <p className="leading-snug select-text">{pkg.description}</p>}
      <Section title={assets.length > 0 ? `Contains ${assets.length} ${assets.length === 1 ? "asset" : "assets"}` : "Contains nothing yet"}>
        {[...counts].sort(([a], [b]) => a.localeCompare(b)).map(([type, count]) => {
          const Icon = TYPE_ICONS[type];
          return (
            <div key={type} className="flex items-center gap-1.5">
              <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
              {count} {plural(type, count)}
            </div>
          );
        })}
      </Section>
      <Section title="Package">
        <Fact label="Name"><span className="select-text">{pkg.name}</span></Fact>
        <Fact label="Version">{pkg.version}</Fact>
        <Fact label="Source">
          <span className="break-all select-text">{own ? "This project" : pkg.source === "builtin" ? "Ships with the editor" : pkg.source}</span>
        </Fact>
        <Fact label="Folder"><span className="break-all select-text">{pkg.dir}</span></Fact>
        <Fact label="Editing">{pkg.readOnly ? "Read-only" : "In place"}</Fact>
      </Section>
    </InfoColumn>
  );
}
