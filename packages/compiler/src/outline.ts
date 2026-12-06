// Reads a scene.rml into the outline the editor shows: what is in the Rive
// file, said in words, with each reference turned into a link between
// nodes. Nothing here changes the markup.
//
// Rive has hundreds of element types and adds more. The ones that matter to
// a project that puts UI around 3D scenes are described on purpose: layouts,
// nested artboards, state machines, listeners, view models. Any other shows
// up under its type's name with its attributes, so nothing is hidden.
import type { RiveFact, RiveNode, RiveNodeKind, RiveOutline, RiveProperty, RivePropertyKind } from "@rive3d/core";
import { MAIN_SCRIPT, isOwnedFile } from "./markup.ts";
import { type RmlElement, childElements, walk } from "./rml.ts";

const ENTITIES: Record<string, string> = { quot: '"', apos: "'", lt: "<", gt: ">", amp: "&" };
const text = (raw: string | undefined) =>
  (raw ?? "").replace(/&#(\d+);|&(quot|apos|lt|gt|amp);/g, (_, code, name) => (code ? String.fromCharCode(Number(code)) : ENTITIES[name]));

/** "LayoutComponent" as "Layout component", "cornerRadiusTL" as "Corner radius TL". */
const words = (identifier: string) => {
  const spaced = identifier.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  return spaced[0].toUpperCase() + spaced.slice(1).replace(/\b[A-Z][a-z]+\b/g, (word) => word.toLowerCase());
};

/** Parts of a node rather than nodes: how it is styled, painted, bound and keyed. */
const PART = /^(DataBind|Keyed|KeyFrame|Nested(StateMachine|.*Animation)$|Transition|Listener|BindableProperty|StateTransition|FocusAction)|(Style|Paint|Axis|Run|Vertex|Interpolator|Constraint|Data|Stop|Feature|Participant|Fill|Stroke|Color|Gradient|Feather|Path|Dash|Weight|Rules|Target)$/;
const SHAPES = /^(Shape|Rectangle|Ellipse|Triangle|Polygon|Star|PointsPath|Path)$/;
/** Attributes that only say where a thing sits in the Rive editor, or that a fact already covers. */
const HIDDEN_ATTRS = /^(id|name|x|y|styleId|spaceId|assetId|codeFileId|dependencyIds|serializedImplementedMethods|folderPath)$|Id$|Ids$/;
const OPS = ["=", "≠", "≤", "≥", "<", ">"];
const OP_NAMES = ["equal", "notEqual", "lessThanOrEqual", "greaterThanOrEqual", "lessThan", "greaterThan"];

const propertyKind = (tag: string): RivePropertyKind => {
  const kind = tag.replace(/^ViewModelProperty/, "");
  if (/^(Number|Boolean|String|Color|Trigger)$/.test(kind)) return kind.toLowerCase() as RivePropertyKind;
  if (kind.startsWith("Enum")) return "enum";
  if (kind.startsWith("List")) return "list";
  if (kind === "ViewModel") return "viewModel";
  if (kind === "AssetImage" || kind === "Image") return "image";
  if (kind === "Artboard") return "artboard";
  return "other";
};

/** A colour as Rive writes it, AARRGGBB, as "#RRGGBB" with its opacity when not solid. */
const color = (argb: string | undefined) => {
  if (!argb || !/^[0-9a-f]{8}$/i.test(argb)) return argb ?? "";
  const alpha = Math.round((parseInt(argb.slice(0, 2), 16) / 255) * 100);
  return `#${argb.slice(2).toUpperCase()}${alpha < 100 ? ` at ${alpha}%` : ""}`;
};

/**
 * The outline of a Rive file. `owned` names the properties of the main view
 * model that a compile added, as it recorded them; the rest were made in Rive.
 */
export function riveOutline(root: RmlElement, owned: string[]): RiveOutline {
  const byId = new Map<string, RmlElement>();
  const parentOf = new Map<RmlElement, RmlElement | null>();
  for (const { element, parent } of walk(root)) {
    parentOf.set(element, parent);
    const id = element.attrs.get("id");
    if (id) byId.set(id, element);
  }
  const top = childElements(root);
  const nodeOf = new Map<RmlElement, RiveNode>();
  let made = 0;

  const mainScript = top.find((e) => e.tag === "ScriptAsset" && e.attrs.get("file") === MAIN_SCRIPT)?.attrs.get("id");
  const runsScene = (e: RmlElement) => e.tag.startsWith("Scripted") && mainScript !== undefined && e.attrs.get("scriptAssetId") === mainScript;
  const artboards = top.filter((e) => e.tag === "Artboard");
  const mainArtboard = artboards.find((a) => [...walk(a)].some(({ element }) => runsScene(element)));
  const viewModels = top.filter((e) => e.tag === "ViewModel");
  const mainViewModel = viewModels.find((vm) => vm.attrs.get("id") === mainArtboard?.attrs.get("viewModelId"))
    ?? viewModels.find((vm) => vm.attrs.get("name") === "Scene");

  const node = (element: RmlElement | null, kind: RiveNodeKind, name: string, more: Partial<RiveNode> = {}): RiveNode => {
    const out: RiveNode = {
      id: element?.attrs.get("id") ?? `n${++made}`, kind, type: element?.tag ?? "", name, origin: "rive", facts: [], children: [], ...more,
    };
    if (element) nodeOf.set(element, out);
    return out;
  };
  /** The node an element is part of: itself, or the nearest thing above it that has one. */
  const owner = (element: RmlElement | undefined): RiveNode | undefined => {
    for (let at: RmlElement | null | undefined = element; at; at = parentOf.get(at)) {
      const found = nodeOf.get(at);
      if (found) return found;
    }
    return undefined;
  };
  const artboardOf = (element: RmlElement): RmlElement | undefined => {
    for (let at: RmlElement | null | undefined = element; at; at = parentOf.get(at)) if (at.tag === "Artboard") return at;
    return undefined;
  };
  const nameOf = (id: string | undefined, fallback = "something that is gone") => {
    const element = id ? byId.get(id) : undefined;
    if (!element) return fallback;
    return text(element.attrs.get("name")) || text(element.attrs.get("stateName")) || nodeOf.get(element)?.name || words(element.tag);
  };
  const attrFacts = (element: RmlElement, skip: RegExp = HIDDEN_ATTRS): RiveFact[] =>
    [...element.attrs].filter(([key]) => !skip.test(key)).map(([key, value]) => ({ label: words(key), value: text(value) }));

  /** A bind path, "<view model>-<property>-<property>…", as the names along it. */
  const bindPath = (ids: string | undefined): { label: string; target?: string } => {
    const parts = (ids ?? "").split("-").filter(Boolean);
    if (parts.length < 2) return { label: "nothing" };
    return { label: parts.slice(1).map((id) => nameOf(id, "?")).join(" › "), target: parts[parts.length - 1] };
  };
  const bindOf = (element: RmlElement) => [...walk(element)].map((w) => w.element).find((e) => e.tag === "DataBindContext");

  // ----------------------------------------------------------- what is drawn

  /** What a part of a node is to it: a colour is its fill, its stroke or its text's colour. */
  const partName = (part: RmlElement): string => {
    if (part.tag !== "SolidColor") return words(part.tag);
    const paint = parentOf.get(part);
    return paint && parentOf.get(paint)?.tag === "TextStylePaint" ? "Text colour" : paint?.tag === "Stroke" ? "Stroke" : "Fill";
  };

  const label = (element: RmlElement): string => {
    const name = text(element.attrs.get("name"));
    if (name) return name;
    if (element.tag === "Text") {
      const run = [...walk(element)].find(({ element: e }) => e.tag === "TextValueRun")?.element.attrs.get("text");
      if (run) return `“${text(run)}”`;
    }
    return words(element.tag);
  };

  const visual = (element: RmlElement): RiveNode => {
    const scene = runsScene(element);
    const kind: RiveNodeKind = scene ? "scene3d"
      : element.tag.startsWith("Scripted") ? "script"
      : element.tag.startsWith("NestedArtboard") ? "nested"
      : element.tag.startsWith("LayoutComponent") ? "layout"
      : element.tag === "Text" ? "text"
      : element.tag === "Image" ? "image"
      : SHAPES.test(element.tag) ? "shape" : "node";
    const out = node(element, kind, scene ? "3D scene" : label(element), scene ? { origin: "scene" } : {});
    // Children first: a part belongs to the node nearest above it.
    out.children = childElements(element).filter((e) => !PART.test(e.tag) || e.tag.startsWith("NestedArtboard")).map(visual);
    const facts = out.facts;

    if (scene) facts.push({ label: "Draws", value: "The scenes of this project. Everything above it in the list is drawn over them." });
    if (kind === "nested") {
      const target = element.attrs.get("artboardId");
      out.detail = nameOf(target, "?");
      facts.push({ label: "Artboard", value: nameOf(target), ref: target });
      const data = bindPath(element.attrs.get("dataBindPathIds"));
      if (data.target) facts.push({ label: "Its data", value: data.label, ref: data.target });
    }
    if (kind === "script" && !scene) facts.push({ label: "Script", value: nameOf(element.attrs.get("scriptAssetId")) });

    const style = byId.get(element.attrs.get("styleId") ?? "");
    const own = (part: RmlElement) => owner(parentOf.get(part) ?? undefined) === out;
    for (const { element: part } of walk(element)) {
      if (part === element || !own(part)) continue;
      if (part.tag === "TextValueRun" && part.attrs.get("text")) facts.push({ label: "Text", value: text(part.attrs.get("text")) });
      if (part.tag === "TextStylePaint") {
        const font = [part.attrs.get("familyName"), part.attrs.get("styleName"), part.attrs.get("fontSize")].filter(Boolean).map(text).join(" ");
        if (font) facts.push({ label: "Font", value: font });
      }
      if (part.tag === "SolidColor") facts.push({ label: partName(part), value: color(part.attrs.get("colorValue")) });
      if (part.tag === "DataBindContext") {
        const path = bindPath(part.attrs.get("sourcePathIds"));
        const host = parentOf.get(part);
        const what = host && host !== element ? words(host.tag) : "A value";
        facts.push({
          label: "Bound", ref: path.target,
          value: part.attrs.get("direction") === "true" ? `${what} sets ${path.label}` : `${what} follows ${path.label}`,
        });
      }
    }
    facts.push(...attrFacts(element));
    if (style) facts.push(...attrFacts(style));
    return out;
  };

  // -------------------------------------------------------- what makes it move

  const animation = (element: RmlElement): RiveNode => {
    const out = node(element, "animation", label(element));
    const keyed = childElements(element).filter((e) => e.tag === "KeyedObject");
    out.detail = keyed.length === 0 ? "empty" : undefined;
    out.facts.push(...attrFacts(element));
    return out;
  };
  /** Said once every node exists, so that what an animation keys can be named. */
  const describeAnimation = (element: RmlElement) => {
    const out = nodeOf.get(element)!;
    for (const object of childElements(element).filter((e) => e.tag === "KeyedObject")) {
      const target = byId.get(object.attrs.get("objectId") ?? "");
      const host = owner(target);
      const part = target && nodeOf.get(target) !== host ? `'s ${partName(target).toLowerCase()}` : "";
      const properties = childElements(object).filter((e) => e.tag === "KeyedProperty")
        .map((p) => words(p.attrs.get("property") ?? `property ${p.attrs.get("propertyKey") ?? "?"}`).toLowerCase());
      out.facts.unshift({ label: "Animates", value: `${host?.name ?? "something that is gone"}${part}: ${properties.join(", ") || "nothing"}`, ref: host?.id });
    }
  };

  const condition = (element: RmlElement): string => {
    if (element.tag !== "TransitionViewModelCondition") {
      const input = element.attrs.get("inputId");
      return input ? nameOf(input) : words(element.tag).toLowerCase();
    }
    const [left, right] = childElements(element);
    const side = (comparator: RmlElement | undefined): string => {
      if (!comparator) return "?";
      const bound = bindOf(comparator);
      if (bound) return bindPath(bound.attrs.get("sourcePathIds")).label;
      const kind = /^TransitionValue(.*)Comparator$/.exec(comparator.tag)?.[1] ?? "";
      const value = comparator.attrs.get("value");
      if (kind === "Boolean") return value === "true" ? "true" : "false";
      if (kind === "Number") return value ?? "0";
      if (kind === "String") return `“${text(value)}”`;
      if (kind === "Color") return color(value);
      if (kind === "Trigger") return "";
      return value !== undefined ? text(value) : kind.toLowerCase() || "?";
    };
    const value = side(right);
    if (right?.tag === "TransitionValueTriggerComparator" || value === "") return `${side(left)} fires`;
    const raw = element.attrs.get("opValue");
    const op = OPS[raw === undefined ? 0 : /^\d+$/.test(raw) ? Number(raw) : OP_NAMES.indexOf(raw)] ?? "=";
    // "isHover = true" reads better as "isHover", and "= false" as "not isHover".
    if (op === "=" && value === "true") return side(left);
    if (op === "=" && value === "false") return `not ${side(left)}`;
    return `${side(left)} ${op} ${value}`;
  };

  const state = (element: RmlElement): RiveNode => {
    const plays = element.attrs.get("animationId");
    const fixed: Record<string, string> = { EntryState: "Entry", AnyState: "Any state", ExitState: "Exit" };
    const name = fixed[element.tag] ?? (text(element.attrs.get("stateName")) || (plays ? nameOf(plays) : words(element.tag)));
    const out = node(element, "state", name);
    if (plays) out.facts.push({ label: "Plays", value: nameOf(plays), ref: plays });
    return out;
  };
  const describeState = (element: RmlElement) => {
    const out = nodeOf.get(element)!;
    for (const child of childElements(element)) {
      if (child.tag.endsWith("Transition")) {
        const to = child.attrs.get("stateToId");
        const conditions = childElements(child).filter((e) => e.tag.endsWith("Condition")).map(condition);
        const duration = Number(child.attrs.get("duration") ?? 0);
        out.facts.push({
          label: "Goes to", ref: to,
          value: `${nodeOf.get(byId.get(to ?? "")!)?.name ?? "?"}${conditions.length > 0 ? ` when ${conditions.join(" and ")}` : element.tag === "EntryState" ? " at the start" : " when it ends"}${duration > 0 ? `, over ${duration} ms` : ""}`,
        });
      } else if (child.tag === "FocusActionTarget") {
        const target = byId.get(child.attrs.get("targetId") ?? "");
        out.facts.push({ label: "On entering", value: `Gives ${owner(target)?.name ?? "?"} the keyboard`, ref: owner(target)?.id });
      } else if (!PART.test(child.tag) || /Action|Fire/.test(child.tag)) {
        out.facts.push({ label: "Also", value: words(child.tag) });
      }
    }
  };

  const EVENTS: Record<string, string> = {
    enter: "pointer enters", exit: "pointer leaves", down: "pointer down", up: "pointer up", move: "pointer moves", click: "click",
    event: "an event", viewModel: "a property changes", drag: "drag", dragStart: "drag starts", dragEnd: "drag ends",
    focus: "gets the keyboard", blur: "loses the keyboard", keyboard: "a key", textInput: "typing", gamepad: "gamepad",
  };
  const listener = (element: RmlElement): RiveNode => {
    const input = childElements(element).find((e) => e.tag.startsWith("ListenerInputType"));
    const raw = input?.attrs.get("listenerTypeValue") ?? element.attrs.get("listenerTypeValue") ?? (input && input.tag !== "ListenerInputType" ? input.tag.replace("ListenerInputType", "").toLowerCase() : "enter");
    const out = node(element, "listener", label(element), { detail: EVENTS[raw] ?? raw });
    return out;
  };
  const describeListener = (element: RmlElement) => {
    const out = nodeOf.get(element)!;
    const target = owner(byId.get(element.attrs.get("targetId") ?? ""));
    out.facts.push({ label: "When", value: `${out.detail} on ${target?.name ?? "the artboard"}`, ref: target?.id });
    for (const action of childElements(element)) {
      if (action.tag.startsWith("ListenerInputType")) continue;
      if (action.tag === "ListenerViewModelChange") {
        const bindable = childElements(action).find((e) => e.tag.startsWith("BindableProperty"));
        const path = bindPath(bindable && bindOf(bindable)?.attrs.get("sourcePathIds"));
        const kind = bindable?.tag.replace("BindableProperty", "") ?? "";
        const raw = bindable?.attrs.get("propertyValue");
        const value = kind === "Boolean" ? (raw === "true" ? "true" : "false") : kind === "Number" || kind === "Integer" ? (raw ?? "0") : kind === "String" ? `“${text(raw)}”` : text(raw);
        out.facts.push({ label: "Does", ref: path.target, value: kind === "Trigger" ? `Fires ${path.label}` : `Sets ${path.label} to ${value || "its value"}` });
      } else {
        out.facts.push({ label: "Does", value: words(action.tag.replace(/^Listener/, "")) });
      }
    }
  };

  const stateMachine = (element: RmlElement, isDefault: boolean): RiveNode => {
    const out = node(element, "stateMachine", label(element), { detail: isDefault ? "runs by default" : undefined });
    for (const child of childElements(element)) {
      if (child.tag === "StateMachineLayer") {
        const layer = node(child, "layer", label(child));
        layer.children = childElements(child).filter((e) => e.tag.endsWith("State") || /^BlendState/.test(e.tag)).map(state);
        // Entry first, then the states it leads to, as one reads a graph.
        const order = (n: RiveNode) => (n.type === "EntryState" ? 0 : n.type === "AnyState" ? 2 : n.type === "ExitState" ? 3 : 1);
        layer.children.sort((a, b) => order(a) - order(b));
        out.children.push(layer);
      } else if (child.tag.startsWith("StateMachineListener")) {
        out.children.push(listener(child));
      }
    }
    // Layers before listeners, whichever Rive wrote first.
    out.children.sort((a, b) => Number(a.kind === "listener") - Number(b.kind === "listener"));
    return out;
  };

  const artboardNodes = artboards.map((artboard) => {
    const component = artboard.attrs.get("isComponent") === "true";
    const out = node(artboard, component ? "component" : "artboard", label(artboard), {
      detail: `${artboard.attrs.get("width") ?? "?"} × ${artboard.attrs.get("height") ?? "?"}`,
    });
    if (artboard === mainArtboard) out.facts.push({ label: "Role", value: "The artboard the riv shows. The 3D scenes are drawn in it." });
    else if (component) out.facts.push({ label: "Role", value: "A component: other artboards place copies of it." });
    const vm = artboard.attrs.get("viewModelId");
    if (vm && byId.has(vm)) out.facts.push({ label: "View model", value: nameOf(vm), ref: vm });
    const children = childElements(artboard);
    out.children = [
      ...children.filter((e) => !PART.test(e.tag) && e.tag !== "StateMachine" && e.tag !== "LinearAnimation").map(visual),
      ...children.filter((e) => e.tag === "StateMachine").map((e) => stateMachine(e, e.attrs.get("id") === artboard.attrs.get("defaultStateMachineId"))),
      ...children.filter((e) => e.tag === "LinearAnimation").map(animation),
    ];
    return out;
  });
  for (const { element } of walk(root)) {
    const out = nodeOf.get(element);
    if (out?.kind === "animation") describeAnimation(element);
    else if (out?.kind === "state") describeState(element);
    else if (out?.kind === "listener") describeListener(element);
  }
  // Where each component is placed.
  for (const { element } of walk(root)) {
    const placed = element.tag.startsWith("NestedArtboard") ? byId.get(element.attrs.get("artboardId") ?? "") : undefined;
    const target = placed && nodeOf.get(placed);
    const from = nodeOf.get(element);
    if (target && from) target.facts.push({ label: "Placed as", value: `${from.name} in ${nameOf(artboardOf(element)?.attrs.get("id"))}`, ref: from.id });
  }

  // ------------------------------------------------------------ view models

  const isProperty = (e: RmlElement) => e.tag.startsWith("ViewModelProperty");
  const ownedNames = new Set(owned);
  const viewModelNodes = viewModels.map((vm) => {
    const main = vm === mainViewModel;
    const out = node(vm, "viewModel", label(vm), { detail: main ? "the riv's own" : undefined });
    if (main) out.facts.push({ label: "Role", value: "What the app around the riv sets and listens to, and where the scenes' exposed fields and events are." });
    const properties = childElements(vm).filter(isProperty);
    for (const property of properties) {
      const kind = propertyKind(property.tag);
      const reference = property.attrs.get("viewModelReferenceId");
      const name = text(property.attrs.get("name"));
      const child = node(property, "property", name, {
        detail: kind === "viewModel" ? nameOf(reference, "view model") : kind === "other" ? words(property.tag.replace("ViewModelProperty", "")).toLowerCase() : kind,
        origin: main && ownedNames.has(name) ? "scene" : "rive",
      });
      if (kind === "viewModel" && reference) child.facts.push({ label: "Holds", value: `The view model ${nameOf(reference)}`, ref: reference });
      out.children.push(child);
    }
    for (const instance of childElements(vm).filter((e) => e.tag === "ViewModelInstance")) {
      const isDefault = instance.attrs.get("id") === vm.attrs.get("defaultInstanceId");
      const child = node(instance, "instance", text(instance.attrs.get("name")) || "Unnamed", { detail: isDefault ? "default values" : "values" });
      for (const value of childElements(instance)) {
        const property = byId.get(value.attrs.get("viewModelPropertyId") ?? "");
        if (!property || value.tag === "ViewModelInstanceTrigger") continue;
        const raw = value.attrs.get("propertyValue");
        const kind = propertyKind(property.tag);
        child.facts.push({
          label: text(property.attrs.get("name")), ref: kind === "viewModel" ? raw : undefined,
          value: kind === "viewModel" ? nameOf(raw, "none") : kind === "color" ? color(raw) : kind === "boolean" ? (raw === "true" ? "true" : "false") : kind === "list" ? "a list" : text(raw),
        });
      }
      out.children.push(child);
    }
    return out;
  });

  // Who reads and writes each property. The owner is named with its artboard,
  // since a component's parts are used wherever the component is.
  const usedBy = (property: string | undefined, by: RmlElement, how: string) => {
    const target = property ? nodeOf.get(byId.get(property)!) : undefined;
    const from = owner(by);
    if (!target || !from) return;
    const artboard = artboardOf(by);
    const where = artboard && nodeOf.get(artboard) !== from ? ` in ${label(artboard)}` : "";
    const value = `${from.name}${where}${how ? `, ${how}` : ""}`;
    if (!target.facts.some((f) => f.label === "Used by" && f.ref === from.id && f.value === value)) target.facts.push({ label: "Used by", value, ref: from.id });
  };
  for (const { element } of walk(root)) {
    if (element.tag === "DataBindContext") {
      const ids = (element.attrs.get("sourcePathIds") ?? "").split("-").filter(Boolean).slice(1);
      const from = owner(element);
      const how = from?.kind === "listener" ? "which sets it" : from?.kind === "state" ? "to decide where to go" : element.attrs.get("direction") === "true" ? "which sets it" : "which follows it";
      ids.forEach((id, i) => usedBy(id, element, i === ids.length - 1 ? how : "on the way to another"));
    }
    const data = element.attrs.get("dataBindPathIds");
    if (data) usedBy(data.split("-").filter(Boolean).pop(), element, "as its data");
  }

  // --------------------------------------------------------------- the rest

  const assets = top.filter((e) => e.tag.endsWith("Asset"));
  const generated = assets.filter((e) => isOwnedFile(e.attrs.get("file") ?? ""));
  const assetNodes = assets.filter((e) => !generated.includes(e)).map((asset) => {
    const out = node(asset, "asset", label(asset), { detail: words(asset.tag.replace(/Asset$/, "")).toLowerCase() });
    out.facts.push(...attrFacts(asset));
    return out;
  });
  if (generated.length > 0) {
    const count = (tag: string) => generated.filter((e) => e.tag === tag).length;
    assetNodes.push(node(null, "asset", "3D scenes and runtime", {
      detail: `${generated.length} files`, origin: "scene", type: "Generated",
      facts: [
        { label: "What", value: "The scenes, meshes, textures, shaders and scripts this project compiles into the Rive file. They are written again by every push." },
        { label: "Scripts", value: String(count("ScriptAsset")) },
        { label: "Data", value: String(count("BlobAsset")) },
        { label: "Shaders", value: String(count("ShaderAsset")) },
        { label: "Images", value: String(count("ImageAsset")) },
      ],
    }));
  }
  const others = top.filter((e) => !e.tag.endsWith("Asset") && e.tag !== "Artboard" && e.tag !== "ViewModel" && e.tag !== "Space").map((element) => {
    const out = node(element, "node", label(element), { detail: words(element.tag).toLowerCase() });
    out.facts.push(...attrFacts(element));
    for (const child of childElements(element)) out.facts.push({ label: words(child.tag), value: text(child.attrs.get("name") ?? child.attrs.get("key") ?? child.attrs.get("value")) });
    return out;
  });

  const group = (id: string, name: string, children: RiveNode[]): RiveNode[] =>
    children.length === 0 ? [] : [{ id, kind: "group", type: "", name, origin: "rive", facts: [], children }];

  // What a script reaches from the main view model, through nested ones.
  const properties: RiveProperty[] = [];
  const reach = (vm: RmlElement, prefix: string, seen: RmlElement[]) => {
    for (const property of childElements(vm).filter(isProperty)) {
      const name = text(property.attrs.get("name"));
      const kind = propertyKind(property.tag);
      properties.push({
        path: prefix + name, kind, node: property.attrs.get("id") ?? "",
        origin: seen.length === 0 && ownedNames.has(name) ? "scene" : "rive",
      });
      const nested = kind === "viewModel" ? byId.get(property.attrs.get("viewModelReferenceId") ?? "") : undefined;
      if (nested && nested !== vm && !seen.includes(nested) && seen.length < 3 && !name.includes("/")) reach(nested, `${prefix}${name}/`, [...seen, vm]);
    }
  };
  if (mainViewModel) reach(mainViewModel, "", []);

  return {
    roots: [
      ...group("group:artboards", "Artboards", artboardNodes),
      ...group("group:viewModels", "View models", viewModelNodes),
      ...group("group:assets", "Assets", assetNodes),
      ...group("group:other", "Other", others),
    ],
    properties,
    mainViewModel: mainViewModel?.attrs.get("id") ?? null,
  };
}
