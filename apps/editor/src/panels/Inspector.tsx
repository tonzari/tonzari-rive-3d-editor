// Properties of the selected entity, built from each component's definition.
// With nothing selected it shows the scene's own settings.
import {
  CAMERA, type ComponentInstance, type Entity, type FieldDef, MESH_RENDERER, type MaterialDoc, type Vec3,
  fovFromLens, resolvedProps,
} from "@rive3d/core";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  ASSET_DRAG_TYPE, assetsOfType, componentDef, edit, loadMaterial, resolveAsset, saveMaterial, updateEntity,
  useEditor,
} from "@/store/editor";

const inputClass =
  "h-[22px] w-full min-w-0 rounded-sm border border-input bg-background px-1.5 text-xs tabular-nums outline-none focus:border-ring";

/** A number box that commits on Enter or blur and steps with the arrow keys. */
function NumberInput({ value, onChange, step = 0.1, min, max, label }: {
  value: number; onChange: (value: number) => void; step?: number; min?: number; max?: number; label?: string;
}) {
  const [text, setText] = useState<string | null>(null);
  const clamp = (n: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
  const commit = () => {
    if (text !== null) {
      const parsed = Number(text);
      if (text.trim() !== "" && Number.isFinite(parsed)) onChange(clamp(parsed));
      setText(null);
    }
  };
  return (
    <label className="flex min-w-0 flex-1 items-center gap-1">
      {label && <span className="w-2.5 shrink-0 text-[10px] text-muted-foreground uppercase">{label}</span>}
      <input
        className={inputClass}
        inputMode="decimal"
        value={text ?? String(Math.round(value * 1000) / 1000)}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") setText(null);
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const delta = (event.key === "ArrowUp" ? step : -step) * (event.shiftKey ? 10 : 1);
            onChange(clamp(Math.round((value + delta) * 1000) / 1000));
            setText(null);
          }
        }}
      />
    </label>
  );
}

function Vec3Input({ value, onChange, step }: { value: Vec3; onChange: (value: Vec3) => void; step?: number }) {
  return (
    <div className="flex min-w-0 flex-1 gap-1.5">
      {(["x", "y", "z"] as const).map((axis, i) => (
        <NumberInput key={axis} label={axis} value={value[i]} step={step} onChange={(n) => {
          const next = [...value] as Vec3;
          next[i] = n;
          onChange(next);
        }} />
      ))}
    </div>
  );
}

const toHex = (c: number[]) => "#" + c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (hex: string): Vec3 => [1, 3, 5].map((i) => Math.round((parseInt(hex.slice(i, i + 2), 16) / 255) * 1000) / 1000) as Vec3;

function ColorInput({ value, onChange }: { value: number[]; onChange: (value: Vec3) => void }) {
  return (
    <div className="flex flex-1 items-center gap-1.5">
      <input type="color" className="h-[22px] w-9 cursor-pointer rounded-sm border border-input bg-background p-0" value={toHex(value)} onChange={(event) => onChange(fromHex(event.target.value))} />
      <span className="text-[11px] text-muted-foreground tabular-nums">{toHex(value).toUpperCase()}</span>
    </div>
  );
}

function SelectInput({ value, options, onChange }: {
  value: string; options: Array<{ value: string; label: string }>; onChange: (value: string) => void;
}) {
  return (
    <select className={cn(inputClass, "cursor-pointer pr-0")} value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-[26px] items-center gap-2 px-2.5">
      <span className="w-[84px] shrink-0 truncate text-muted-foreground" title={label}>{label}</span>
      {children}
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="border-b pb-1.5">
      <div className="flex h-7 items-center gap-1 bg-background/40 px-1.5 font-medium">
        <button type="button" className="flex flex-1 items-center gap-1 text-left" onClick={() => setOpen(!open)}>
          <ChevronDown className={cn("size-3 transition-transform", !open && "-rotate-90")} />
          {title}
        </button>
        {action}
      </div>
      {open && <div className="pt-1">{children}</div>}
    </div>
  );
}

/** A slot for an asset of one kind: pick from a list or drop one from the project panel. */
function AssetInput({ field, value, onChange }: { field: FieldDef; value: unknown; onChange: (value: string | null) => void }) {
  useEditor((s) => s.project);
  const current = resolveAsset(value);
  const options = assetsOfType(field.assetType ?? "model");
  const packages = useEditor((s) => s.project?.packages ?? []);
  const label = (pkg: string) => packages.find((p) => p.name === pkg)?.displayName ?? pkg;
  return (
    <div
      className="min-w-0 flex-1"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes(ASSET_DRAG_TYPE)) event.preventDefault();
      }}
      onDrop={(event) => {
        const dropped = resolveAsset(event.dataTransfer.getData(ASSET_DRAG_TYPE));
        if (dropped && dropped.type === field.assetType) {
          event.stopPropagation();
          onChange(dropped.guid);
        }
      }}
    >
      <SelectInput
        value={current?.guid ?? ""}
        onChange={(guid) => onChange(guid || null)}
        options={[
          { value: "", label: value && !current ? "Missing!" : "None" },
          ...options.map((a) => ({ value: a.guid, label: `${a.name}  (${label(a.package)})` })),
        ]}
      />
    </div>
  );
}

function FieldInput({ field, value, onChange }: { field: FieldDef; value: unknown; onChange: (value: unknown) => void }) {
  switch (field.type) {
    case "number":
      return (
        <div className="flex flex-1 items-center gap-1.5">
          <NumberInput value={Number(value)} step={field.step} min={field.min} max={field.max} onChange={onChange} />
          {field.unit && <span className="w-6 text-[11px] text-muted-foreground">{field.unit}</span>}
        </div>
      );
    case "boolean":
      return <Switch size="sm" checked={Boolean(value)} onCheckedChange={(checked) => onChange(checked)} />;
    case "color":
      return <ColorInput value={value as number[]} onChange={onChange} />;
    case "select":
      return <SelectInput value={String(value)} onChange={onChange} options={(field.options ?? []).map((o) => ({ value: o, label: o }))} />;
    case "asset":
      return <AssetInput field={field} value={value} onChange={onChange} />;
  }
}

/** Edits the material asset in place when it belongs to the project. */
function MaterialEditor({ materialRef }: { materialRef: unknown }) {
  const asset = resolveAsset(materialRef);
  const doc = useEditor((s) => (asset ? s.materials[asset.guid] : undefined));
  useEffect(() => {
    if (asset) void loadMaterial(asset.guid);
  }, [asset]);
  if (!asset || !doc) return null;
  const editable = asset.package === "project";
  const shader = resolveAsset(doc.shader);
  const update = (patch: Partial<MaterialDoc>) => void saveMaterial(asset.guid, { ...doc, ...patch });
  return (
    <div className="mx-2.5 mt-1 rounded-sm border bg-background/40 py-1">
      <div className="px-2.5 pb-0.5 text-[11px] text-muted-foreground">
        Material: {asset.name}{!editable && " (from a package, read-only)"}
      </div>
      <Row label="Colour">
        {editable ? <ColorInput value={doc.color} onChange={(color) => update({ color })} /> : <span className="tabular-nums">{toHex(doc.color).toUpperCase()}</span>}
      </Row>
      <Row label="Shader">
        {editable ? (
          <SelectInput
            value={shader?.guid ?? ""}
            onChange={(guid) => update({ shader: guid || null })}
            options={[{ value: "", label: "Standard" }, ...assetsOfType("shader").map((a) => ({ value: a.guid, label: a.name }))]}
          />
        ) : <span>{shader?.name ?? "Standard"}</span>}
      </Row>
      {shader && <div className="px-2.5 pt-0.5 text-[11px] text-muted-foreground">Custom shaders show exactly only in Riv Render.</div>}
    </div>
  );
}

function ComponentSection({ entity, component, index }: { entity: Entity; component: ComponentInstance; index: number }) {
  const def = componentDef(component.type);
  const props = resolvedProps(def, component);
  const setProp = (key: string, value: unknown) =>
    updateEntity(entity.id, (e) => { e.components[index].props[key] = value; }, `${component.type}.${key}`);
  return (
    <Section
      title={def?.displayName ?? component.type}
      action={
        <Button variant="ghost" size="icon-xs" aria-label="Remove component" onClick={() => updateEntity(entity.id, (e) => { e.components.splice(index, 1); })}>
          <Trash2 />
        </Button>
      }
    >
      {!def && <div className="px-2.5 text-destructive">Unknown component. Is its package still in the project?</div>}
      {def?.fields.map((field) => (
        <Row key={field.key} label={field.label ?? field.key}>
          <FieldInput field={field} value={props[field.key]} onChange={(value) => setProp(field.key, value)} />
        </Row>
      ))}
      {component.type === CAMERA && (
        <Row label="Field of view">
          <span className="tabular-nums">{fovFromLens(Number(props.focalLength), Number(props.sensorHeight)).toFixed(1)}° vertical</span>
        </Row>
      )}
      {component.type === MESH_RENDERER && <MaterialEditor materialRef={props.material} />}
    </Section>
  );
}

function AddComponent({ entity }: { entity: Entity }) {
  const components = useEditor((s) => s.project?.components ?? {});
  const available = Object.entries(components).filter(([type]) => !entity.components.some((c) => c.type === type));
  if (available.length === 0) return null;
  return (
    <div className="p-2.5">
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="secondary" size="sm" className="w-full" />}>
          <Plus /> Add component
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-56">
          {available.map(([type, def]) => (
            <DropdownMenuItem key={type} onClick={() => updateEntity(entity.id, (e) => { e.components.push({ type, props: {} }); })}>
              {def.displayName ?? def.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function SceneSettings() {
  const settings = useEditor((s) => s.scene?.settings);
  if (!settings) return null;
  return (
    <Section title="Scene">
      <Row label="Background">
        <ColorInput value={settings.background} onChange={(color) => edit((scene) => { scene.settings.background = color; }, "background")} />
      </Row>
      <Row label="Ambient light">
        <ColorInput value={settings.ambient} onChange={(color) => edit((scene) => { scene.settings.ambient = color; }, "ambient")} />
      </Row>
      <div className="px-2.5 pt-2 text-[11px] text-muted-foreground">Select an entity to edit it.</div>
    </Section>
  );
}

export function Inspector() {
  const entity = useEditor((s) => s.scene?.entities.find((e) => e.id === s.selectedId));
  if (!entity) return <div className="h-full overflow-auto"><SceneSettings /></div>;
  const setTransform = (key: "position" | "rotation" | "scale") => (value: Vec3) =>
    updateEntity(entity.id, (e) => { e.transform[key] = value; }, key);
  return (
    <div className="h-full overflow-auto" key={entity.id}>
      <div className="flex items-center gap-2 border-b p-2.5">
        <Switch size="sm" checked={entity.enabled} aria-label="Enabled" onCheckedChange={(checked) => updateEntity(entity.id, (e) => { e.enabled = checked; })} />
        <input
          className={cn(inputClass, "h-6 font-medium")}
          defaultValue={entity.name}
          key={entity.name}
          aria-label="Name"
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          onBlur={(event) => {
            const name = event.target.value.trim();
            if (name && name !== entity.name) updateEntity(entity.id, (e) => { e.name = name; });
          }}
        />
      </div>
      <Section title="Transform">
        <Row label="Position"><Vec3Input value={entity.transform.position} onChange={setTransform("position")} /></Row>
        <Row label="Rotation"><Vec3Input value={entity.transform.rotation} step={5} onChange={setTransform("rotation")} /></Row>
        <Row label="Scale"><Vec3Input value={entity.transform.scale} onChange={setTransform("scale")} /></Row>
      </Section>
      {entity.components.map((component, index) => (
        <ComponentSection key={`${component.type}:${index}`} entity={entity} component={component} index={index} />
      ))}
      <AddComponent entity={entity} />
    </div>
  );
}
