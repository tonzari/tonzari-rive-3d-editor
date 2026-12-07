// Properties of the selected entity, built from each component's definition.
// With nothing selected it shows the scene's own settings. On an entity that
// comes from a prefab, a value changed here is an override: its label turns
// bold and gets a button that gives it back to the prefab.
import {
  CAMERA, CAMERA_CONTROL, type ComponentInstance, DEFAULT_LENS, type Entity, type EntityOrigin, type FieldDef, type LensDoc, MESH_RENDERER,
  type MaterialDoc,
  type ActionRule, CONDITION_OPS, type Condition, CAMERA_CONTROL_KEYS, FIELD_PROPERTY_KIND, LENS_KEYS, PROPERTY_NAME, SCENE_INPUTS, type Vec3, actionRule,
  type ShaderProperty, type ShaderPropertyValue, cameraOptics, canBind, conditionKind, fovFromLens, isSceneInput, overrideKey,
  resolvedProps, shaderInterface, shaderPropertyLabel, shaderPropertyValue,
} from "@rive3d/core";
import { ChevronDown, Code2, Copy, Link2, Plus, Radio, Trash2, Undo2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { NumberInput, NumberSlider, type Scrub, ScrubLabel, hasSlider, inputClass } from "@/components/number";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { showShader } from "@/lib/dock";
import { type RiveView, showRiveNode, useRive } from "@/lib/rive";
import { cn } from "@/lib/utils";
import { RiveInspector } from "@/panels/RiveInspector";
import {
  ASSET_DRAG_TYPE, type EntityField, addComponent, assetsOfType, componentDef, copyToProject, edit, loadLens, loadMaterial, loadShader,
  removeComponent,
  resolveAsset, revertAllOverrides, revertOverride, saveLens, saveMaterial, setActionRule, setComponentProp, setEntityField, setExposed,
  switchTo, unpackPrefab, useEditor,
} from "@/store/editor";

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

/** Something a row's label offers on hover: giving a value back to where it came from. */
interface LabelAction {
  icon: React.ReactNode;
  label: string;
  title: string;
  onClick: () => void;
}

/**
 * A row's label, 84px wide whatever it holds. `scrub` makes it change the
 * row's number when dragged. Its actions show over its end while the pointer
 * is on the row, so that one coming or going moves nothing beside it.
 */
function RowLabel({ label, className, title, scrub, actions = [] }: {
  label: string; className?: string; title: string; scrub?: Scrub; actions?: LabelAction[];
}) {
  return (
    <span className="relative flex w-[84px] shrink-0">
      {scrub
        ? <ScrubLabel scrub={scrub} className={cn("min-w-0 flex-1 truncate", className)} title={title}>{label}</ScrubLabel>
        : <span className={cn("min-w-0 flex-1 truncate", className)} title={title}>{label}</span>}
      {actions.length > 0 && (
        <span className="invisible absolute inset-y-0 right-0 flex items-center bg-panel pl-1 group-hover/row:visible">
          {actions.map((action) => (
            <Button key={action.label} variant="ghost" size="icon-xs" className="size-4" aria-label={action.label} title={action.title} onClick={action.onClick}>
              {action.icon}
            </Button>
          ))}
        </span>
      )}
    </span>
  );
}

/**
 * `onRevert` marks the value as an override of a prefab's and offers to drop
 * it, from the label; `actions` are offered there too. `scrub` makes the
 * label change the row's number when dragged.
 */
function Row({ label, onRevert, scrub, actions = [], children }: {
  label: string; onRevert?: () => void; scrub?: Scrub; actions?: LabelAction[]; children: React.ReactNode;
}) {
  const all = onRevert
    ? [...actions, { icon: <Undo2 />, label: `Revert ${label} to the prefab`, title: "Revert to the prefab's value", onClick: onRevert }]
    : actions;
  return (
    <div className="group/row flex min-h-[26px] items-center gap-2 px-2.5">
      <RowLabel
        label={label} scrub={scrub} actions={all}
        className={onRevert ? "font-semibold text-sky-300" : "text-muted-foreground"}
        title={onRevert ? `${label}: differs from the prefab` : label}
      />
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

/** What dragging the label of a number field's row does. */
function fieldScrub(field: FieldDef, value: unknown, onChange: (value: number) => void): Scrub | undefined {
  return field.type === "number" ? { value: Number(value), onChange, step: field.step, min: field.min, max: field.max } : undefined;
}

/** A number field's box, with its slider if the field asks for one, and its unit. */
function NumberField({ field, value, onChange }: { field: FieldDef; value: number; onChange: (value: number) => void }) {
  const slider = hasSlider(field);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      {slider && (
        <NumberSlider
          label={field.label ?? field.key} value={value} min={field.min} max={field.max} step={field.step}
          stops={field.stops} snap={field.snap} onChange={onChange}
        />
      )}
      <NumberInput className={slider ? "max-w-14" : undefined} value={value} step={field.step} min={field.min} max={field.max} onChange={onChange} />
      {field.unit && <span className="w-6 shrink-0 text-[11px] text-muted-foreground">{field.unit}</span>}
    </div>
  );
}

function FieldInput({ field, value, onChange }: { field: FieldDef; value: unknown; onChange: (value: unknown) => void }) {
  switch (field.type) {
    case "number":
      return <NumberField field={field} value={Number(value)} onChange={onChange} />;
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
      return null; // An action has a cause instead of a value; see `CauseInput`.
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
const EXPOSABLE = new Set<FieldDef["type"]>(["number", "boolean", "color", "select"]);

const propertyName = (entity: string, field: string) => {
  const words = `${entity} ${field}`.replace(/[^A-Za-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
  const name = words.map((w, i) => (i === 0 ? w[0].toLowerCase() : w[0].toUpperCase()) + w.slice(1)).join("");
  return /^[A-Za-z_]/.test(name) ? name : `p${name}`;
};

/**
 * The view model property behind an exposed field. A new name becomes a
 * property the next push adds to the Rive file. The name of one that was
 * made in Rive, or the path to one in a nested view model, connects the
 * field to it instead: the list offers those the field can take.
 */
function ExposedName({ name, type, rive, onChange }: { name: string; type: FieldDef["type"]; rive: RiveView; onChange?: (name: string) => void }) {
  const found = rive.byPath.get(name);
  const inRive = found?.origin === "rive";
  const problem = name === "scene" ? "\"scene\" is the property that names the current scene"
    : inRive ? (canBind(type, found.kind) ? null : `It is a ${found.kind} in the Rive file, which cannot drive this field`)
    : name.includes("/") ? "Nothing in the Rive file is at this path"
    : PROPERTY_NAME.test(name) ? null : "A new name takes letters, digits and _ only, and does not start with a digit";
  const status = problem ? null
    : inRive ? { text: "Rive", title: "Made in the Rive editor. The field follows it; its value is the Rive file's." }
    : found ? null
    : rive.roots.length > 0 ? { text: "new", title: "Not in the Rive file yet. The next push adds it." } : null;
  const own = FIELD_PROPERTY_KIND[type];
  const options = [...rive.byPath.values()].filter((p) => p.path !== "scene" && p.path !== name && canBind(type, p.kind) && (p.origin === "rive" || p.kind === own));
  return (
    <div className="flex min-h-[24px] items-center gap-1.5 pr-2.5 pl-[102px]">
      <Radio className={cn("size-3 shrink-0", problem ? "text-destructive" : "text-emerald-400")} />
      {onChange ? (
        <input
          className={cn(inputClass, "font-mono", problem && "border-destructive")}
          defaultValue={name}
          key={name}
          aria-label="Property name"
          aria-invalid={problem !== null}
          title={problem ?? (inRive ? "The property of the Rive file that drives the field" : "The app sets this property of the riv's view model to drive the field")}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          onBlur={(event) => {
            const next = event.target.value.trim();
            if (next && next !== name) onChange(next);
          }}
        />
      ) : <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground select-text" title="Exposed by the prefab">{name}</span>}
      {status && (
        <button
          type="button"
          className={cn("shrink-0 rounded-sm px-1 text-[10px]", inRive ? "cursor-pointer bg-emerald-400/15 text-emerald-300 hover:bg-emerald-400/25" : "bg-muted text-muted-foreground")}
          title={status.title + (inRive ? " Click to see it in the Rive panel." : "")}
          onClick={() => inRive && showRiveNode(found.node)}
        >
          {status.text}
        </button>
      )}
      {onChange && options.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Pick a property of the Rive file" title="Connect to a property that is already in the Rive file" />}>
            <ChevronDown />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-[60vh] w-64">
            {options.map((option) => (
              <DropdownMenuItem key={option.path} onClick={() => onChange(option.path)} className="gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{option.path}</span>
                <span className="shrink-0 text-[10px] text-muted-foreground">{option.kind}{option.origin === "rive" ? " · Rive" : ""}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

const NEW_TRIGGER = "+";
const pathWords = (path: string) => path.split("/").join(" › ");

/** A cause that is a view model property, said as a clause. */
function causeWords(cause: string, rive: RiveView): string {
  const found = rive.byPath.get(cause);
  return found?.origin === "rive" ? `${pathWords(cause)} ${found.kind === "boolean" ? "turns true" : "fires"}` : `the app fires ${cause}`;
}

/**
 * What causes an action: input to the scene, a property of the Rive file,
 * or a trigger the app fires. Each option is a clause, so that a row
 * labelled "When" reads as the start of a sentence.
 */
function CauseInput({ cause, rive, suggested, onChange }: {
  cause: string | undefined; rive: RiveView; suggested: string; onChange: (cause: string | null) => void;
}) {
  const found = cause === undefined ? undefined : rive.byPath.get(cause);
  // A trigger the scenes themselves fire tells of something; it is not for the app to fire.
  const emitted = new Set(rive.connections.emissions.map((e) => e.event));
  const properties = [...rive.byPath.values()].filter((p) => p.path !== "scene" && !emitted.has(p.path) && canBind("trigger", p.kind));
  const fromRive = properties.filter((p) => p.origin === "rive");
  const fromApp = properties.filter((p) => p.origin === "scene").map((p) => p.path);
  // A trigger named here that no push has added to the Rive file yet.
  const fresh = cause !== undefined && !isSceneInput(cause) && !found && PROPERTY_NAME.test(cause);
  if (fresh) fromApp.push(cause);
  const clause = (path: string, kind: string | undefined) => `${pathWords(path)} ${kind === "boolean" ? "turns true" : "fires"}`;
  const known = cause === undefined || SCENE_INPUTS.some((i) => i.id === cause) || fresh || (found !== undefined && canBind("trigger", found.kind));
  return (
    <>
      <select
        className={cn(inputClass, "cursor-pointer pr-0", !known && "border-destructive", cause === undefined && "text-muted-foreground")}
        aria-label="What causes it"
        title={known ? undefined : found ? `${cause} is a ${found.kind} in the Rive file, which cannot cause an action` : `${cause} is not in the Rive file`}
        value={cause ?? ""}
        onChange={(event) => {
          const next = event.target.value;
          if (next !== NEW_TRIGGER) return onChange(next || null);
          const name = window.prompt("Name of the trigger. The app around the riv fires it to cause this.", suggested)?.trim();
          if (!name) return;
          if (!PROPERTY_NAME.test(name) || name === "scene") window.alert("A trigger's name takes letters, digits and _ only, does not start with a digit, and is not \"scene\".");
          else onChange(name);
        }}
      >
        <option value="">nothing yet</option>
        {!known && <option value={cause}>{pathWords(cause!)} (missing)</option>}
        <optgroup label="In the scene">
          {SCENE_INPUTS.map((input) => <option key={input.id} value={input.id}>{input.label}</option>)}
        </optgroup>
        {fromRive.length > 0 && (
          <optgroup label="From the Rive file">
            {fromRive.map((p) => <option key={p.path} value={p.path}>{clause(p.path, p.kind)}</option>)}
          </optgroup>
        )}
        <optgroup label="From the app">
          {fromApp.map((name) => <option key={name} value={name}>the app fires {name}</option>)}
          <option value={NEW_TRIGGER}>a new trigger the app fires…</option>
        </optgroup>
      </select>
      {found?.origin === "rive" && known && (
        <button
          type="button"
          className="shrink-0 cursor-pointer rounded-sm bg-emerald-400/15 px-1 text-[10px] text-emerald-300 hover:bg-emerald-400/25"
          title="Made in the Rive editor. Click to see it in the Rive panel."
          onClick={() => showRiveNode(found.node)}
        >
          Rive
        </button>
      )}
    </>
  );
}

const OP_WORDS: Record<Condition["op"], string> = {
  is: "is", isNot: "is not", below: "is below", atMost: "is at most", above: "is above", atLeast: "is at least",
};
const HELD_KEYS = SCENE_INPUTS.filter((input) => "key" in input);

/** A condition said in words, for where it cannot be changed. */
function conditionWords(condition: Condition): string {
  const key = HELD_KEYS.find((k) => k.id === condition.subject);
  if (key) return `${key.name} is ${condition.value === false ? "not " : ""}held`;
  return `${pathWords(condition.subject)} ${OP_WORDS[condition.op]} ${typeof condition.value === "string" ? `“${condition.value}”` : condition.value}`;
}

/**
 * Something that has to hold for an action to run: what is looked at, and
 * on the line below what it has to be. `condition` is undefined for the
 * one being added, which has nothing chosen yet.
 */
function ConditionInput({ condition, rive, onChange, onRemove }: {
  condition: Condition | undefined; rive: RiveView; onChange: (condition: Condition) => void; onRemove: () => void;
}) {
  const key = HELD_KEYS.find((k) => k.id === condition?.subject);
  const found = condition ? rive.byPath.get(condition.subject) : undefined;
  const kind = key ? "key" : found?.kind ?? (condition ? conditionKind(condition.value) : "boolean");
  const options = [...rive.byPath.values()].filter((p) => p.path !== "scene" && CONDITION_OPS[p.kind] !== undefined);
  const missing = condition !== undefined && !key && (!found || CONDITION_OPS[found.kind] === undefined);
  const start = (subject: string): Condition => {
    const next = rive.byPath.get(subject)?.kind;
    return { subject, op: next === "number" ? "atLeast" : "is", value: next === "number" ? 0 : next === "string" || next === "enum" ? "" : true };
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1 py-0.5">
      <div className="flex items-center gap-1">
        <select
          className={cn(inputClass, "cursor-pointer pr-0", missing && "border-destructive", !condition && "text-muted-foreground")}
          aria-label="What has to hold"
          title={missing ? `${condition.subject} is not in the Rive file, or is nothing that can be compared` : undefined}
          value={condition?.subject ?? ""}
          onChange={(event) => event.target.value && onChange(start(event.target.value))}
        >
          {!condition && <option value="">choose…</option>}
          {missing && <option value={condition.subject}>{pathWords(condition.subject)} (missing)</option>}
          <optgroup label="In the scene">
            {HELD_KEYS.map((k) => <option key={k.id} value={k.id}>{k.name} key</option>)}
          </optgroup>
          {(["rive", "scene"] as const).map((origin) => options.some((p) => p.origin === origin) && (
            <optgroup key={origin} label={origin === "rive" ? "From the Rive file" : "From this project"}>
              {options.filter((p) => p.origin === origin).map((p) => <option key={p.path} value={p.path}>{pathWords(p.path)}</option>)}
            </optgroup>
          ))}
        </select>
        <Button variant="ghost" size="icon-xs" aria-label="Remove this condition" title="Remove this condition" onClick={onRemove}><X /></Button>
      </div>
      {condition && (kind === "boolean" || kind === "key" ? (
        <select
          className={cn(inputClass, "cursor-pointer pr-0")}
          aria-label="What it has to be"
          value={condition.value === false ? "false" : "true"}
          onChange={(event) => onChange({ ...condition, op: "is", value: event.target.value === "true" })}
        >
          <option value="true">{kind === "key" ? "is held" : "is true"}</option>
          <option value="false">{kind === "key" ? "is not held" : "is false"}</option>
        </select>
      ) : (
        <div className="flex items-center gap-1">
          <select
            className={cn(inputClass, "w-[92px] shrink-0 cursor-pointer pr-0")}
            aria-label="How it is compared"
            value={condition.op}
            onChange={(event) => onChange({ ...condition, op: event.target.value as Condition["op"] })}
          >
            {(CONDITION_OPS[kind as "number"] ?? ["is", "isNot"]).map((op) => <option key={op} value={op}>{OP_WORDS[op]}</option>)}
          </select>
          {kind === "number"
            ? <NumberInput value={Number(condition.value) || 0} step={1} onChange={(value) => onChange({ ...condition, value })} />
            : (
              <input
                className={inputClass}
                aria-label="Text to compare with"
                defaultValue={String(condition.value)}
                key={String(condition.value)}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
                onBlur={(event) => event.target.value !== condition.value && onChange({ ...condition, value: event.target.value })}
              />
            )}
        </div>
      ))}
    </div>
  );
}

const addClass = "cursor-pointer rounded-sm px-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground";

/**
 * When an action runs, as rows that read as a sentence: the action's label,
 * as "When", with what causes it; "or" with each further cause; "Only if"
 * and "and" with what has to hold then.
 */
function ActionRows({ label, rule, rive, suggested, scripted, onChange }: {
  label: string; rule: ActionRule; rive: RiveView; suggested: string; scripted: boolean; onChange?: (rule: ActionRule) => void;
}) {
  const [addingCause, setAddingCause] = useState(false);
  const [addingCondition, setAddingCondition] = useState(false);
  if (!scripted) {
    return <Row label={label}><span className="flex-1 text-[11px] text-muted-foreground">An action, but the component has no script to run it</span></Row>;
  }
  if (!onChange) {
    const causes = rule.when.map((cause) => SCENE_INPUTS.find((i) => i.id === cause)?.label ?? causeWords(cause, rive));
    return (
      <Row label={label}>
        <span className="min-w-0 flex-1 py-1 text-[11px] text-muted-foreground" title="Set by the prefab">
          {causes.join(", or ") || "nothing yet"}{rule.onlyIf.length > 0 && `, only if ${rule.onlyIf.map(conditionWords).join(" and ")}`}
        </span>
      </Row>
    );
  }
  const causes: Array<string | undefined> = [...rule.when, ...(addingCause || rule.when.length === 0 ? [undefined] : [])];
  const conditions: Array<Condition | undefined> = [...rule.onlyIf, ...(addingCondition ? [undefined] : [])];
  const without = <T,>(list: T[], at: number) => list.filter((_, i) => i !== at);
  const replaced = <T,>(list: T[], at: number, item: T) => (at < list.length ? list.map((old, i) => (i === at ? item : old)) : [...list, item]);
  return (
    <div>
      {causes.map((cause, i) => (
        <Row key={i} label={i === 0 ? label : "or"}>
          <CauseInput
            cause={cause} rive={rive} suggested={suggested}
            onChange={(next) => {
              setAddingCause(false);
              // The same cause twice says nothing more.
              if (next === null || rule.when.some((other, j) => other === next && j !== i)) onChange({ ...rule, when: without(rule.when, i) });
              else onChange({ ...rule, when: replaced(rule.when, i, next) });
            }}
          />
          {causes.length > 1 && (
            <Button
              variant="ghost" size="icon-xs" aria-label="Remove this cause" title="Remove this cause"
              onClick={() => (i < rule.when.length ? onChange({ ...rule, when: without(rule.when, i) }) : setAddingCause(false))}
            >
              <X />
            </Button>
          )}
        </Row>
      ))}
      {rule.when.length > 0 && (!addingCause || (rule.onlyIf.length === 0 && !addingCondition)) && (
        <div className="flex gap-1 pb-0.5 pl-[98px]">
          {!addingCause && <button type="button" className={addClass} title="Add another cause: any one of them runs it" onClick={() => setAddingCause(true)}>+ or</button>}
          {rule.onlyIf.length === 0 && !addingCondition && (
            <button type="button" className={addClass} title="Add a condition: it has to hold at that moment, or nothing happens" onClick={() => setAddingCondition(true)}>+ only if</button>
          )}
        </div>
      )}
      {conditions.map((condition, i) => (
        <Row key={i} label={i === 0 ? "Only if" : "and"}>
          <ConditionInput
            condition={condition} rive={rive}
            onChange={(next) => {
              setAddingCondition(false);
              onChange({ ...rule, onlyIf: replaced(rule.onlyIf, i, next) });
            }}
            onRemove={() => (i < rule.onlyIf.length ? onChange({ ...rule, onlyIf: without(rule.onlyIf, i) }) : setAddingCondition(false))}
          />
        </Row>
      ))}
      {rule.onlyIf.length > 0 && !addingCondition && (
        <div className="flex gap-1 pb-0.5 pl-[98px]">
          <button type="button" className={addClass} title="Add another condition: all of them have to hold" onClick={() => setAddingCondition(true)}>+ and</button>
        </div>
      )}
    </div>
  );
}

/** Number boxes for a vec2, vec3 or vec4. */
function VecInput({ value, onChange }: { value: number[]; onChange: (value: number[]) => void }) {
  return (
    <div className="flex min-w-0 flex-1 gap-1.5">
      {value.map((n, i) => (
        <NumberInput key={i} label={"xyzw"[i]} value={n} onChange={(changed) => onChange(value.map((old, at) => (at === i ? changed : old)))} />
      ))}
    </div>
  );
}

/** One property a shader declares, with the material's value for it. */
function ShaderPropertyRow({ property, stored, editable, onChange }: {
  property: ShaderProperty; stored: unknown; editable: boolean; onChange: (value: ShaderPropertyValue | undefined) => void;
}) {
  const value = shaderPropertyValue(property, stored);
  const label = shaderPropertyLabel(property.name);
  const changed = stored !== undefined && JSON.stringify(value) !== JSON.stringify(property.default);
  let input: React.ReactNode;
  if (!editable) {
    input = (
      <span className="tabular-nums">
        {typeof value === "boolean" ? (value ? "On" : "Off") : property.type === "color" ? toHex(value as number[]).toUpperCase() : [value].flat().join(", ")}
      </span>
    );
  } else if (property.type === "bool") {
    input = <div className="flex-1"><Switch size="sm" checked={value as boolean} onCheckedChange={(on) => onChange(on)} /></div>;
  } else if (property.type === "color") {
    input = <ColorInput value={value as number[]} onChange={onChange} />;
  } else if (property.type === "f32") {
    const ranged = property.min !== undefined && property.max !== undefined;
    const step = ranged ? (property.max! - property.min!) / 100 : 0.1;
    input = (
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {ranged && <NumberSlider label={label} value={value as number} min={property.min} max={property.max} onChange={onChange} />}
        <NumberInput className={ranged ? "max-w-14" : undefined} value={value as number} step={step} min={property.min} max={property.max} onChange={onChange} />
      </div>
    );
  } else {
    input = <VecInput value={value as number[]} onChange={onChange} />;
  }
  const ranged = property.min !== undefined && property.max !== undefined;
  return (
    <div className="group/row flex min-h-[26px] items-center gap-2 px-2.5">
      <RowLabel
        label={label}
        className={changed ? "text-foreground" : "text-muted-foreground"}
        title={`${label}: material.${property.name} in the shader`}
        scrub={editable && property.type === "f32"
          ? { value: value as number, onChange, step: ranged ? (property.max! - property.min!) / 100 : 0.1, min: property.min, max: property.max }
          : undefined}
        actions={editable && changed
          ? [{ icon: <Undo2 />, label: `Reset ${label}`, title: "Back to the shader's default", onClick: () => onChange(undefined) }]
          : []}
      />
      {input}
    </div>
  );
}

/**
 * Edits the material asset in place when it belongs to the project. One from
 * a package is shown as it is, with an offer to copy it into the project;
 * `onReplace` then gives the renderer the copy.
 */
function MaterialEditor({ materialRef, onReplace }: { materialRef: unknown; onReplace: (guid: string) => void }) {
  const asset = resolveAsset(materialRef);
  const doc = useEditor((s) => (asset ? s.materials[asset.guid] : undefined));
  const shader = resolveAsset(doc?.shader);
  const source = useEditor((s) => (shader ? s.shaders[shader.guid] : undefined));
  useEffect(() => {
    if (asset) void loadMaterial(asset.guid);
  }, [asset]);
  useEffect(() => {
    if (shader) void loadShader(shader.guid);
  }, [shader]);
  const declared = useMemo(() => (source === undefined ? null : shaderInterface(source)), [source]);
  if (!asset || !doc) return null;
  const editable = asset.package === "project";
  const texture = resolveAsset(doc.texture);
  const update = (patch: Partial<MaterialDoc>) => void saveMaterial(asset.guid, { ...doc, ...patch });
  const setProp = (name: string, value: ShaderPropertyValue | undefined) => {
    const props = { ...doc.props };
    if (value === undefined) delete props[name];
    else props[name] = value;
    update({ props });
  };
  const copy = async () => {
    const guid = await copyToProject(asset.guid);
    if (guid) onReplace(guid);
  };
  return (
    <div className="mx-2.5 mt-1 rounded-sm border bg-background/40 py-1">
      <div className="flex items-center gap-2 px-2.5 pb-0.5 text-[11px] text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">Material: {asset.name}{!editable && " (from a package, read-only)"}</span>
        {!editable && (
          <Button variant="secondary" size="xs" title="Copy this material into the project and use the copy here, to change it" onClick={() => void copy()}>
            <Copy /> Make editable
          </Button>
        )}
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
        ) : <span className="flex-1">{shader?.name ?? "Standard"}</span>}
        {shader && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Open the shader ${shader.name}`}
            title={shader.package === "project" ? "Edit the shader's code" : "See the shader's code"}
            onClick={() => showShader(shader.guid, shader.name, asset.guid)}
          >
            <Code2 />
          </Button>
        )}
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
      {declared?.properties.map((property) => (
        <ShaderPropertyRow
          key={property.name}
          property={property}
          stored={doc.props[property.name]}
          editable={editable}
          onChange={(value) => setProp(property.name, value)}
        />
      ))}
      {shader && declared && declared.properties.length === 0 && (
        <div className="px-2.5 pt-0.5 text-[11px] text-muted-foreground">
          This shader declares no properties. A line such as <code className="select-text">// @property scale: f32 = 1.0</code> in its code adds one.
        </div>
      )}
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
  // A lens is set the way the camera's own values are.
  const fields = componentDef(CAMERA)?.fields ?? [];
  return (
    <div className="mx-2.5 mt-1 rounded-sm border bg-background/40 py-1">
      <div className="px-2.5 pb-0.5 text-[11px] text-muted-foreground">Lens preset: {asset.name}</div>
      {LENS_KEYS.map((key) => {
        const field = fields.find((f) => f.key === key);
        if (!field) return null;
        const set = (value: number) => update({ [key]: value });
        return (
          <Row key={key} label={field.label ?? key} scrub={fieldScrub(field, doc[key], set)}>
            <NumberField field={field} value={doc[key]} onChange={set} />
          </Row>
        );
      })}
    </div>
  );
}

function ComponentSection({ entity, component, origin }: { entity: Entity; component: ComponentInstance; origin?: EntityOrigin }) {
  const rive = useRive();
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
  const base: Record<string, unknown> = isCamera ? lens : { ...lens, ...cameraOptics(lens, cameraProps), focusDistance: cameraProps.focusDistance };
  const followedKeys: readonly string[] = isCamera ? LENS_KEYS : follows ? CAMERA_CONTROL_KEYS : [];
  const optics = cameraOptics(lens, isCamera ? props : cameraProps);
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
        const lensKey = followedKeys.find((key) => key === field.key);
        const value = lensKey ? props[field.key] ?? base[lensKey] : props[field.key];
        const offLens = lensKey !== undefined && props[field.key] != null && props[field.key] !== base[lensKey];
        const label = field.label ?? field.key;
        const overridden = origin?.overridden.has(overrideKey(component.type, field.key));
        const exposed = component.exposed?.[field.key];
        if (field.type === "trigger") {
          return (
            <ActionRows
              key={field.key} label={label} rule={actionRule(component, field.key)} rive={rive} scripted={def.script !== undefined}
              suggested={propertyName(entity.name, field.key)}
              onChange={own ? (rule) => setActionRule(entity.id, component.type, field.key, rule) : undefined}
            />
          );
        }
        return (
          <div key={field.key}>
            <Row
              label={label}
              onRevert={overridden ? () => revertOverride(entity.id, component.type, field.key) : undefined}
              scrub={fieldScrub(field, value, (next) => setComponentProp(entity.id, component.type, field.key, next))}
              actions={offLens ? [{
                icon: <Link2 />, label: `Set ${label} back to the ${followed}`, title: `Follow the ${followed} again`,
                onClick: () => setComponentProp(entity.id, component.type, field.key, null),
              }] : []}
            >
              <FieldInput field={field} value={value} onChange={(value) => setComponentProp(entity.id, component.type, field.key, value)} />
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
              <ExposedName name={exposed} type={field.type} rive={rive} onChange={own ? (name) => setExposed(entity.id, component.type, field.key, name) : undefined} />
            )}
          </div>
        );
      })}
      {def && def.events.length > 0 && (
        <Row label="Events">
          <span className="flex min-w-0 flex-1 flex-wrap gap-x-2 font-mono text-[11px] text-muted-foreground">
            {def.events.map((event) => {
              const node = rive.byPath.get(event)?.node ?? (rive.nodes.has(`pending:${event}`) ? `pending:${event}` : undefined);
              return node && def.script
                ? <button key={event} type="button" className="cursor-pointer underline decoration-dotted underline-offset-2 hover:text-foreground" title="A trigger of the riv's view model, fired by the script. Click to see what uses it in the Rive file." onClick={() => showRiveNode(node)}>{event}</button>
                : <span key={event} className="select-text">{event}</span>;
            })}
          </span>
        </Row>
      )}
      {isCamera && (
        <Row label="Field of view">
          <span className="tabular-nums">{fovFromLens(optics.focalLength).toFixed(1)}° vertical</span>
        </Row>
      )}
      {isCamera && <LensEditor lensRef={props.lens} />}
      {component.type === MESH_RENDERER && <MaterialEditor materialRef={props.material} onReplace={(guid) => setComponentProp(entity.id, component.type, "material", guid)} />}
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
  const riveSelected = useEditor((s) => s.riveSelected);
  if (riveSelected) return <RiveInspector id={riveSelected} />;
  return <EntityInspector />;
}

function EntityInspector() {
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
