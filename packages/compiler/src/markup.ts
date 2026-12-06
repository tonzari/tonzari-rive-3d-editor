// The compiler's share of scene.rml. The file is shared with the Rive
// editor: UI, animation and state machines are made there and come back
// with `rive pull`. So the compiler never writes the file whole. It finds
// or adds the few elements that are its own and leaves the rest alone:
//
//   - the script asset of the 3D runtime, and the layout that runs it
//   - the data and image assets the scenes use
//   - the view model properties the scenes expose, and their first values
//
// Its files are told from ones added in Rive by where they are: scripts
// under rive3d/, everything else by an r3d_ prefix. That is also the
// layout `rive pull` writes, so a pull changes none of them.
import {
  type RmlElement, childElements, el, escapeAttr, idAllocator, insertAfterLast, removeChild, walk,
} from "./rml.ts";

/** A property of the riv's view model, which the host app reads and writes by name. */
export interface HostProperty {
  name: string;
  kind: "number" | "boolean" | "string" | "color" | "trigger";
  /** The value it starts with; a trigger has none. */
  value?: number | boolean | string | number[];
  /** "in" is the host's to set, "out" is fired by the scene, "both" is the current scene's name. */
  direction: "in" | "out" | "both";
}

export const SCRIPT_DIR = "rive3d";
export const FILE_PREFIX = "r3d_";
export const MAIN_SCRIPT = `${SCRIPT_DIR}/main.as`;

/** Whether a file of the Rive project, by its path in it, is one the compiler writes. */
export const isOwnedFile = (path: string) =>
  path.startsWith(`${SCRIPT_DIR}/`) || (!path.includes("/") && path.startsWith(FILE_PREFIX));

export interface MarkupInput {
  width: number;
  height: number;
  properties: HostProperty[];
  /** Assets that are embedded only when the markup declares them. */
  assets: Array<{ tag: "BlobAsset" | "ImageAsset"; file: string; name: string }>;
  /** Every file this compile writes, by its path in the Rive project. */
  written: Set<string>;
  /** The properties the last compile added, so that one no longer exposed can go. */
  previouslyOwned: string[];
}

const ASSET_TAGS = new Set(["BlobAsset", "ImageAsset", "ScriptAsset", "ShaderAsset"]);
const VM_TAGS = { number: "Number", boolean: "Boolean", string: "String", color: "Color", trigger: "Trigger" };
const hex = (c: number) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, "0").toUpperCase();

/** The layout that fills its parent and runs the 3D scene. */
function sceneLayout(nextId: () => string, width: number, height: number, scriptId: string): { layout: RmlElement; target: string } {
  const style = nextId();
  const target = nextId();
  const layout = el("LayoutComponent", { width, height, styleId: style, name: "Root", id: nextId() }, [
    el("LayoutComponentStyle", {
      layoutWidthScaleType: "fill", layoutHeightScaleType: "fill", widthUnitsValue: "auto", heightUnitsValue: "auto", name: "Style", id: style,
    }),
    el("ScriptedLayout", { scriptAssetId: scriptId, name: "Scene", id: target }, [el("FocusData")]),
  ]);
  return { layout, target };
}

/**
 * An artboard for a project that has none yet. Its state machine gives the
 * scene keyboard focus on entry: Rive's own player focuses a file on opening
 * it, a runtime embedded in a page or an app does not, and without focus no
 * key event reaches a script.
 */
function newArtboard(nextId: () => string, width: number, height: number, scriptId: string): RmlElement {
  const style = nextId();
  const machine = nextId();
  const run = nextId();
  const { layout, target } = sceneLayout(nextId, width, height, scriptId);
  return el("Artboard", { defaultStateMachineId: machine, width, height, styleId: style, name: "main", id: nextId() }, [
    el("LayoutComponentStyle", { name: "Artboard Style", id: style }),
    layout,
    el("StateMachine", { name: "Scene", id: machine }, [
      el("StateMachineLayer", { name: "Main", id: nextId() }, [
        el("AnyState", { x: 0, y: -100, id: nextId() }),
        el("ExitState", { x: 400, y: -100, id: nextId() }),
        el("EntryState", { x: 0, y: 0, id: nextId() }, [el("StateTransition", { stateToId: run })]),
        el("AnimationState", { x: 200, y: 0, stateName: "Run", id: run }, [el("FocusActionTarget", { targetId: target })]),
      ]),
    ]),
  ]);
}

/**
 * Brings the markup up to date with a compile. `base` is the scene.rml of
 * the project's Rive folder, or null when there is none and one is made.
 */
export function patchMarkup(base: RmlElement | null, input: MarkupInput): { root: RmlElement; warnings: string[]; owned: string[] } {
  const warnings: string[] = [];
  const owned: string[] = [];
  const root = base ?? el("Rive", { version: 1, kind: "fragment" });
  const nextId = idAllocator(root);
  const top = () => childElements(root);
  const isAsset = (e: RmlElement) => ASSET_TAGS.has(e.tag);
  const addAsset = (asset: RmlElement) => insertAfterLast(root, asset, (e) => isAsset(e) || e.tag === "Artboard");

  // Assets of files an earlier compile wrote and this one did not.
  for (const asset of top()) {
    const file = asset.attrs.get("file");
    if (isAsset(asset) && file && isOwnedFile(file) && !input.written.has(file)) removeChild(root, asset);
  }
  let main = top().find((e) => e.tag === "ScriptAsset" && e.attrs.get("file") === MAIN_SCRIPT);
  if (!main) {
    main = el("ScriptAsset", { file: MAIN_SCRIPT, folderPath: SCRIPT_DIR, name: "main", id: nextId() });
    addAsset(main);
  }
  const mainId = main.attrs.get("id")!;
  for (const asset of input.assets) {
    if (top().some((e) => e.tag === asset.tag && e.attrs.get("file") === asset.file)) continue;
    addAsset(el(asset.tag, { file: asset.file, name: asset.name, id: nextId() }));
  }

  // The artboard is the one that runs the scene, wherever Rive's user has
  // moved that layout inside it.
  const artboards = top().filter((e) => e.tag === "Artboard");
  let artboard = artboards.find((a) => [...walk(a)].some(({ element }) => element.tag === "ScriptedLayout" && element.attrs.get("scriptAssetId") === mainId));
  if (!artboard) {
    artboard = artboards.find((a) => a.attrs.get("name") === "main") ?? artboards[0];
    if (artboard) {
      // Last in an artboard is drawn first, so this goes behind what is there.
      artboard.children.push(sceneLayout(nextId, input.width, input.height, mainId).layout);
      warnings.push(`The Rive file's artboard "${artboard.attrs.get("name") ?? ""}" had no layer for the 3D scene, so one was added behind everything in it`);
    } else {
      artboard = newArtboard(nextId, input.width, input.height, mainId);
      root.children.unshift(artboard);
    }
  }
  artboard.attrs.set("width", String(input.width));
  artboard.attrs.set("height", String(input.height));

  // The view model is the riv's surface to the app around it, and to UI made
  // in Rive: the fields scenes expose, the events their scripts emit, and
  // the current scene. Properties added in Rive stay as they are.
  const viewModels = top().filter((e) => e.tag === "ViewModel");
  let vm = viewModels.find((e) => e.attrs.get("id") === artboard.attrs.get("viewModelId")) ?? viewModels.find((e) => e.attrs.get("name") === "Scene");
  if (!vm) {
    vm = el("ViewModel", { name: "Scene", id: nextId() });
    root.children.push(vm);
  }
  artboard.attrs.set("viewModelId", vm.attrs.get("id")!);
  const instances = () => childElements(vm).filter((e) => e.tag === "ViewModelInstance");
  let instance = instances().find((e) => e.attrs.get("id") === vm.attrs.get("defaultInstanceId")) ?? instances()[0];
  if (!instance) {
    instance = el("ViewModelInstance", { exports: "true", name: "Default", id: nextId() });
    vm.children.push(instance);
  }
  if (vm.attrs.get("defaultInstanceId") !== instance.attrs.get("id")) vm.attrs.set("defaultInstanceId", instance.attrs.get("id")!);

  const isProperty = (e: RmlElement) => e.tag.startsWith("ViewModelProperty");
  const propertyNamed = (name: string) => childElements(vm).find((e) => isProperty(e) && e.attrs.get("name") === escapeAttr(name));
  const dropValues = (propertyId: string | undefined) => {
    for (const each of instances()) {
      for (const value of childElements(each)) if (value.attrs.get("viewModelPropertyId") === propertyId) removeChild(each, value);
    }
  };
  const wanted = new Set(input.properties.map((p) => p.name));
  for (const name of input.previouslyOwned) {
    const gone = wanted.has(name) ? undefined : propertyNamed(name);
    if (!gone) continue;
    dropValues(gone.attrs.get("id"));
    removeChild(vm, gone);
  }
  for (const property of input.properties) {
    const kind = VM_TAGS[property.kind];
    let declared = propertyNamed(property.name);
    // One of the same name that was made in Rive is used as it is, and stays Rive's.
    const mine = !declared || input.previouslyOwned.includes(property.name);
    if (declared && declared.tag !== `ViewModelProperty${kind}`) {
      if (!input.previouslyOwned.includes(property.name)) {
        warnings.push(`"${property.name}" is already a property of another kind in the Rive file, so the scene's ${property.kind} of that name is not connected`);
        continue;
      }
      declared.tag = `ViewModelProperty${kind}`;
      dropValues(declared.attrs.get("id"));
    }
    if (!declared) {
      declared = el(`ViewModelProperty${kind}`, { name: escapeAttr(property.name), id: nextId() });
      if (childElements(vm).some(isProperty)) insertAfterLast(vm, declared, isProperty);
      else vm.children.unshift(declared);
    }
    if (mine) owned.push(property.name);
    const id = declared.attrs.get("id")!;
    let value = childElements(instance).find((e) => e.attrs.get("viewModelPropertyId") === id);
    const valued = value !== undefined;
    if (!value) {
      value = el(`ViewModelInstance${kind}`, { propertyValue: property.value === undefined ? undefined : "", viewModelPropertyId: id, id: nextId() });
      instance.children.push(value);
    }
    if (property.value !== undefined && (mine || !valued)) {
      const text = Array.isArray(property.value) ? `FF${property.value.slice(0, 3).map(hex).join("")}` : String(property.value);
      value.attrs.set("propertyValue", escapeAttr(text));
    }
  }
  return { root, warnings, owned };
}

/** The size of the artboard that runs the scene, which the Rive editor may have changed. */
export function sceneArtboardSize(root: RmlElement): { width: number; height: number } | null {
  const main = childElements(root).find((e) => e.tag === "ScriptAsset" && e.attrs.get("file") === MAIN_SCRIPT)?.attrs.get("id");
  const artboard = childElements(root).find((a) => a.tag === "Artboard"
    && [...walk(a)].some(({ element }) => element.tag === "ScriptedLayout" && element.attrs.get("scriptAssetId") === main));
  const width = Math.round(Number(artboard?.attrs.get("width")));
  const height = Math.round(Number(artboard?.attrs.get("height")));
  return width > 0 && height > 0 ? { width, height } : null;
}

/** The Rive file a project folder is linked to, as `rive push` records it in rive.yaml. */
export function riveLink(yaml: string): { projectId: number; fileId: number } | null {
  const block = /^push:\n((?:[ \t]+.*\n?)+)/m.exec(yaml)?.[1] ?? "";
  const projectId = Number(/^\s+projectId:\s*(\d+)/m.exec(block)?.[1]);
  const fileId = Number(/^\s+fileId:\s*(\d+)/m.exec(block)?.[1]);
  return fileId > 0 ? { projectId: projectId || 0, fileId } : null;
}

/**
 * The project's rive.yaml, kept as the Rive CLI and `rive pull` left it
 * except for what a compile decides. The link to the Rive file stays only
 * in the Rive folder itself: a preview or an export is not what gets pushed.
 */
export function patchYaml(base: string | null, options: { name?: string; fallbackName: string; keepLink: boolean }): string {
  const blocks: Array<{ key: string | null; lines: string[] }> = [];
  for (const line of (base ?? "").split("\n")) {
    const key = /^([A-Za-z_][\w-]*):/.exec(line)?.[1];
    if (key || blocks.length === 0) blocks.push({ key: key ?? null, lines: [line] });
    else blocks[blocks.length - 1].lines.push(line);
  }
  const kept = blocks.filter((b) => (b.key !== "push" || options.keepLink) && b.lines.some((l) => l.trim()));
  const set = (key: string, lines: string[], replace: boolean) => {
    const at = kept.findIndex((b) => b.key === key);
    if (at < 0) kept.push({ key, lines });
    else if (replace) kept[at] = { key, lines };
  };
  const current = /^name:\s*["']?([^"'#\n]*?)["']?\s*$/.exec(kept.find((b) => b.key === "name")?.lines[0] ?? "")?.[1];
  set("name", [`name: ${options.name ?? (current || options.fallbackName)}`], true);
  set("main", ["main: main"], false);
  set("scripting", ["scripting: wasm"], true);
  set("logs", ["logs:", "  file: build/rive.log", "  problems: build/problems.log"], false);
  // `name` leads, as the CLI writes it.
  kept.sort((a, b) => Number(b.key === "name") - Number(a.key === "name"));
  return kept.map((b) => b.lines.join("\n").trimEnd()).join("\n") + "\n";
}
