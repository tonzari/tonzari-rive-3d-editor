// Properties of the selected entity, built from each component's definition.
// With nothing selected it shows the scene's own settings. On an entity that
// comes from a prefab, a value changed here is an override: its label turns
// bold and gets a button that gives it back to the prefab.
import {
  CAMERA, CAMERA_CONTROL, type ComponentInstance, DEFAULT_LENS, type Entity, type EntityOrigin, type FieldDef, type LensDoc, MESH_RENDERER,
  type MaterialDoc,
  LENS_KEYS, type Vec3, cameraOptics, fovFromLens, overrideKey, resolvedProps,
} from "@rive3d/core";
import { ChevronDown, Plus, Radio, Trash2, Undo2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  ASSET_DRAG_TYPE, type EntityField, addComponent, assetsOfType, componentDef, edit, loadLens, loadMaterial, removeComponent,
  resolveAsset, revertAllOverrides, revertOverride, saveLens, saveMaterial, setComponentProp, setEntityField, setExposed,
  switchTo, unpackPrefab, useEditor,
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

/** `onRevert` marks the value as an override of a prefab's and offers to drop it. */
function Row({ label, onRevert, children }: { label: string; onRevert?: () => void; children: React.ReactNode }) {
  return (
    <div className="flex min-h-[26px] items-center gap-2 px-2.5">
      <span
        className={cn("w-[84px] shrink-0 truncate", onRevert ? "font-semibold text-sky-300" : "text-muted-foreground")}
        title={onRevert ? `${label}: differs from the prefab` : label}
      >
        {label}
      </span>
      {children}
      {onRevert && (
        <Button variant="ghost" size="icon-xs" aria-label={`Revert ${label} to the prefab`} title="Revert to the prefab's value" onClick={onRevert}>
          <Undo2 />
        </Button>
      )}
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
    case "entity":
      return <EntityInput value={value} onChange={onChange} />;
    case "trigger":
      return <span className="flex-1 text-[11px] text-muted-foreground">An action for the app to call</span>;
  }
}

/** A slot for another entity of the scene. */
function EntityInput({ value, onChange }: { value: unknown; onChange: (value: string | null) => void }) {
  const entities = useEditor((s) => s.view?.entities ?? []);
  const known = entities.some((e) => e.id === value);
  return (
    <SelectInput
      value={known ? String(value) : ""}
      onChange={(id) => onChange(id || null)}
      options={[{ value: "", label: value && !known ? "Missing!" : "None" }, ...entities.map((e) => ({ value: e.id, label: e.name }))]}
    />
  );
}

/** The kinds of field an app can drive through the riv's view model. */
const EXPOSABLE = new Set<FieldDef["type"]>(["number", "boolean", "color", "select", "trigger"]);

const propertyName = (entity: string, field: string) => {
  const words = `${entity} ${field}`.replace(/[^A-Za-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
  const name = words.map((w, i) => (i === 0 ? w[0].toLowerCase() : w[0].toUpperCase()) + w.slice(1)).join("");
  return /^[A-Za-z_]/.test(name) ? name : `p${name}`;
};

/** The name of the view model property behind an exposed field. */
function ExposedName({ name, onChange }: { name: string; onChange?: (name: string) => void }) {
  const valid = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && name !== "scene";
  return (
    <div className="flex min-h-[24px] items-center gap-2 pr-2.5 pl-[102px]">
      <Radio className="size-3 shrink-0 text-emerald-400" />
      {onChange ? (
        <input
          className={cn(inputClass, "font-mono", !valid && "border-destructive")}
          defaultValue={name}
          key={name}
          aria-label="Property name"
          title={valid ? "The app sets this property of the riv's view model to drive the field" : "Letters, digits and _ only, not starting with a digit, and not \"scene\""}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          onBlur={(event) => {
            const next = event.target.value.trim();
            if (next && next !== name) onChange(next);
          }}
        />
      ) : <span className="font-mono text-[11px] text-muted-foreground select-text" title="Exposed by the prefab">{name}</span>}
    </div>
  );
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
  const texture = resolveAsset(doc.texture);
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
      <Row label="Texture">
        {editable ? (
          <SelectInput
            value={texture?.guid ?? ""}
            onChange={(guid) => update({ texture: guid || null })}
            options={[{ value: "", label: "Model's own" }, ...assetsOfType("texture").map((a) => ({ value: a.guid, label: a.name }))]}
          />
        ) : <span>{texture?.name ?? "Model's own"}</span>}
      </Row>
      {shader && <div className="px-2.5 pt-0.5 text-[11px] text-muted-foreground">Custom shaders show exactly only in Riv Render.</div>}
    </div>
  );
}

/**
 * What the camera's lens gives it. A lens of the project is edited in place,
 * which changes every camera that looks through it.
 */
function useLens(lensRef: unknown) {
  const asset = resolveAsset(lensRef);
  const loaded = useEditor((s) => (asset ? s.lenses[asset.guid] : undefined));
  useEffect(() => {
    if (asset) void loadLens(asset.guid);
  }, [asset]);
  return { asset, doc: asset ? loaded : DEFAULT_LENS };
}

/** Edits a lens of the project in place, which moves every camera still following it. */
function LensEditor({ lensRef }: { lensRef: unknown }) {
  const { asset, doc } = useLens(lensRef);
  if (!asset || !doc || asset.package !== "project") return null;
  const update = (patch: Partial<LensDoc>) => void saveLens(asset.guid, { ...doc, ...patch });
  return (
    <div className="mx-2.5 mt-1 rounded-sm border bg-background/40 py-1">
      <div className="px-2.5 pb-0.5 text-[11px] text-muted-foreground">Lens preset: {asset.name}</div>
      <Row label="Focal length">
        <div className="flex flex-1 items-center gap-1.5">
          <NumberInput value={doc.focalLength} step={1} min={8} max={300} onChange={(focalLength) => update({ focalLength })} />
          <span className="w-6 text-[11px] text-muted-foreground">mm</span>
        </div>
      </Row>
      <Row label="Aperture">
        <div className="flex flex-1 items-center gap-1.5">
          <NumberInput value={doc.aperture} step={0.1} min={0.7} max={32} onChange={(aperture) => update({ aperture })} />
          <span className="w-6 text-[11px] text-muted-foreground">f</span>
        </div>
      </Row>
    </div>
  );
}

function ComponentSection({ entity, component, origin }: { entity: Entity; component: ComponentInstance; origin?: EntityOrigin }) {
  const def = componentDef(component.type);
  const props = resolvedProps(def, component);
  // The document's own to remove and expose, rather than brought by a prefab.
  const own = !origin?.inherited.includes(component.type);
  const isCamera = component.type === CAMERA;
  // A camera follows its lens, and a Camera Control the camera beside it,
  // in each of these until it has a value of its own.
  const camera = entity.components.find((c) => c.type === CAMERA);
  const cameraProps = camera ? resolvedProps(componentDef(CAMERA), camera) : {};
  const follows = isCamera || component.type === CAMERA_CONTROL;
  const lens = useLens(follows ? cameraProps.lens : null).doc ?? DEFAULT_LENS;
  const base = isCamera ? lens : { ...lens, ...cameraOptics(lens, cameraProps) };
  const optics = cameraOptics(base, props);
  const followed = isCamera ? "lens" : "camera";
  return (
    <Section
      title={def?.displayName ?? component.type}
      action={own ? (
        <Button variant="ghost" size="icon-xs" aria-label="Remove component" onClick={() => removeComponent(entity.id, component.type)}>
          <Trash2 />
        </Button>
      ) : <span className="pr-1 text-[10px] font-normal text-sky-300/80">prefab</span>}
    >
      {!def && <div className="px-2.5 text-destructive">Unknown component. Is its package still in the project?</div>}
      {def?.fields.map((field) => {
        const lensKey = follows ? LENS_KEYS.find((key) => key === field.key) : undefined;
        const value = lensKey ? optics[lensKey] : props[field.key];
        const offLens = lensKey !== undefined && props[field.key] != null && props[field.key] !== base[lensKey];
        const label = field.label ?? field.key;
        const overridden = origin?.overridden.has(overrideKey(component.type, field.key));
        const exposed = component.exposed?.[field.key];
        return (
          <div key={field.key}>
            <Row label={label} onRevert={overridden ? () => revertOverride(entity.id, component.type, field.key) : undefined}>
              <FieldInput field={field} value={value} onChange={(value) => setComponentProp(entity.id, component.type, field.key, value)} />
              {offLens && (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Set ${label} back to the ${followed}`}
                  title={`Follow the ${followed} again`}
                  onClick={() => setComponentProp(entity.id, component.type, field.key, null)}
                >
                  <Undo2 />
                </Button>
              )}
              {own && EXPOSABLE.has(field.type) && (def?.script !== undefined || exposed !== undefined) && (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Expose ${label} to the app`}
                  aria-pressed={exposed !== undefined}
                  title={exposed !== undefined ? "Stop exposing this field" : "Expose to the app around the riv, as a view model property"}
                  className={cn(exposed !== undefined && "text-emerald-400")}
                  onClick={() => setExposed(entity.id, component.type, field.key, exposed !== undefined ? null : propertyName(entity.name, field.key))}
                >
                  <Radio />
                </Button>
              )}
            </Row>
            {exposed !== undefined && (
              <ExposedName name={exposed} onChange={own ? (name) => setExposed(entity.id, component.type, field.key, name) : undefined} />
            )}
          </div>
        );
      })}
      {def && def.events.length > 0 && (
        <Row label="Events"><span className="font-mono text-[11px] text-muted-foreground select-text">{def.events.join(", ")}</span></Row>
      )}
      {isCamera && (
        <Row label="Field of view">
          <span className="tabular-nums">{fovFromLens(optics.focalLength).toFixed(1)}° vertical</span>
        </Row>
      )}
      {isCamera && <LensEditor lensRef={props.lens} />}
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
            <DropdownMenuItem key={type} onClick={() => addComponent(entity.id, type)}>
              {def.displayName ?? def.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Says which prefab an entity follows, and offers what can be done about it. */
function PrefabStrip({ origin }: { origin: EntityOrigin }) {
  const instance = useEditor((s) => s.scene?.entities.find((e) => e.id === origin.instance));
  const asset = resolveAsset(instance?.prefab?.asset);
  const count = instance?.prefab?.overrides.length ?? 0;
  if (!instance) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b bg-sky-400/10 px-2.5 py-1.5">
      <span className="w-full text-sky-300" title={asset ? `${asset.package}/${asset.path}` : undefined}>
        {origin.rel === "" ? "Instance of the prefab " : `Part of ${instance.name}, an instance of the prefab `}{asset?.name ?? "that is missing"}
      </span>
      {asset?.package === "project" && <Button variant="secondary" size="xs" onClick={() => void switchTo(asset.guid)}>Edit prefab</Button>}
      <Button variant="ghost" size="xs" onClick={() => unpackPrefab(origin.instance)} title="Make these plain entities of the scene, which no longer follow the prefab">Unpack</Button>
      {count > 0 && (
        <Button variant="ghost" size="xs" onClick={() => revertAllOverrides(origin.instance)} title="Drop every override of this instance">
          Revert {count} {count === 1 ? "override" : "overrides"}
        </Button>
      )}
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
  const entity = useEditor((s) => s.view?.entities.find((e) => e.id === s.selectedId));
  const origin = useEditor((s) => (s.selectedId ? s.origins.get(s.selectedId) : undefined));
  if (!entity) return <div className="h-full overflow-auto"><SceneSettings /></div>;
  // Below the instance itself, an entity's own fields are the prefab's unless overridden.
  const prefabChild = origin !== undefined && origin.rel !== "";
  const revert = (field: EntityField) => (origin?.overridden.has(field) ? () => revertOverride(entity.id, undefined, field) : undefined);
  const setTransform = (key: "position" | "rotation" | "scale") => (value: Vec3) => setEntityField(entity.id, key, value, key);
  return (
    <div className="h-full overflow-auto" key={entity.id}>
      <div className="flex items-center gap-2 border-b p-2.5">
        <Switch size="sm" checked={entity.enabled} aria-label="Enabled" onCheckedChange={(checked) => setEntityField(entity.id, "enabled", checked)} />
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
            if (name && name !== entity.name) setEntityField(entity.id, "name", name);
          }}
        />
        {(revert("name") || revert("enabled")) && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Revert name and enabled to the prefab"
            title="Revert the name and the switch to the prefab's"
            onClick={() => {
              revert("name")?.();
              revert("enabled")?.();
            }}
          >
            <Undo2 />
          </Button>
        )}
      </div>
      {origin && <PrefabStrip origin={origin} />}
      <div className="border-b py-1">
        <Row label="Tags" onRevert={revert("tags")}>
          <input
            className={inputClass}
            defaultValue={entity.tags.join(", ")}
            key={entity.tags.join(",")}
            aria-label="Tags"
            placeholder="None. Separate with commas"
            title="Scripts find entities by tag: scene.findWithTag(&quot;enemy&quot;)"
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            onBlur={(event) => {
              const tags = [...new Set(event.target.value.split(",").map((t) => t.trim()).filter(Boolean))];
              if (tags.join(",") !== entity.tags.join(",")) setEntityField(entity.id, "tags", tags);
            }}
          />
        </Row>
      </div>
      <Section title="Transform">
        <Row label="Position" onRevert={revert("position")}><Vec3Input value={entity.transform.position} onChange={setTransform("position")} /></Row>
        <Row label="Rotation" onRevert={revert("rotation")}><Vec3Input value={entity.transform.rotation} step={5} onChange={setTransform("rotation")} /></Row>
        <Row label="Scale" onRevert={revert("scale")}><Vec3Input value={entity.transform.scale} onChange={setTransform("scale")} /></Row>
      </Section>
      {entity.components.map((component) => (
        <ComponentSection key={component.type} entity={entity} component={component} origin={origin} />
      ))}
      {!prefabChild && <AddComponent entity={entity} />}
    </div>
  );
}
