// What a project's Rive file holds, as the editor shows it, and how the
// scenes connect to it. The Rive file is where UI, animation and state
// machines are made; here they are only read. The two sides meet in the
// view model: a scene binds a component's field to one of its properties.
import type { ActionRule, ComponentDef, ComponentInstance, Condition, FieldDef, SceneDoc } from "./schema.ts";

export type RiveNodeKind =
  | "group" | "artboard" | "component" | "layout" | "scene3d" | "script" | "nested" | "text" | "shape" | "image" | "node"
  | "stateMachine" | "layer" | "state" | "listener" | "animation"
  | "viewModel" | "property" | "instance" | "asset";

/** One thing worth saying about a node: a value it has, or something it refers to. */
export interface RiveFact {
  /** Facts of a node that share a label are shown as one group. */
  label: string;
  value: string;
  /** The id of the node the fact is about, to go to. */
  ref?: string;
}

export interface RiveNode {
  /** The element's id in scene.rml, or a made-up one for a group. */
  id: string;
  kind: RiveNodeKind;
  /** The element's type in Rive, such as `LayoutComponent`. */
  type: string;
  name: string;
  /** A few words for beside the name. */
  detail?: string;
  /** "scene" is generated from this project, "rive" was made in the Rive editor. */
  origin: "rive" | "scene";
  facts: RiveFact[];
  children: RiveNode[];
}

export type RivePropertyKind =
  | "number" | "boolean" | "string" | "color" | "trigger" | "enum" | "list" | "viewModel" | "image" | "artboard" | "other";

/** A property a script can reach from the riv's main view model. */
export interface RiveProperty {
  /** Its name, or for one of a nested view model the names on the way to it, joined by "/". */
  path: string;
  kind: RivePropertyKind;
  origin: "rive" | "scene";
  /** The id of its node in the outline. Instances of one view model share it. */
  node: string;
}

export interface RiveOutline {
  /** Groups: artboards, view models, assets. */
  roots: RiveNode[];
  properties: RiveProperty[];
  /** The id of the view model the scenes' properties are in. */
  mainViewModel: string | null;
}

/** A component's field that a view model property drives. */
export interface SceneExposure {
  /** Guid of the scene. */
  scene: string;
  sceneName: string;
  entity: string;
  entityName: string;
  component: string;
  componentName: string;
  field: string;
  fieldLabel: string;
  fieldType: FieldDef["type"];
  /** The path of the property; see `RiveProperty.path`. */
  property: string;
  /** What the property is to the field: its value, a cause of the action, or a condition on it. */
  use: "value" | "cause" | "condition";
}

/** A trigger property that a component's script fires. */
export interface SceneEmission {
  scene: string;
  sceneName: string;
  entity: string;
  entityName: string;
  componentName: string;
  event: string;
}

export interface SceneConnections {
  exposures: SceneExposure[];
  emissions: SceneEmission[];
}

/** The kind of property a field of each type makes when it is exposed under a new name. */
export const FIELD_PROPERTY_KIND: Partial<Record<FieldDef["type"], RivePropertyKind>> = {
  number: "number", boolean: "boolean", select: "string", color: "color", trigger: "trigger",
};

/**
 * Whether a property made in Rive can drive a field. Besides its own kind,
 * a trigger field takes a boolean, and runs each time it turns true: that
 * is how a button made in Rive, which keeps an "is pressed", calls a method.
 * A select field takes an enum, whose value is a string.
 */
export function canBind(fieldType: FieldDef["type"], kind: RivePropertyKind): boolean {
  const own = FIELD_PROPERTY_KIND[fieldType];
  if (own === undefined) return false;
  return own === kind || (own === "trigger" && kind === "boolean") || (own === "string" && kind === "enum");
}

/**
 * What can cause an action besides a view model property: input the scene
 * itself gets. One is told from a property's path by its "@".
 */
export const SCENE_INPUTS = [
  { id: "@click", label: "the scene is clicked" },
  { id: "@key:space", label: "Space is pressed", key: "space", name: "Space" },
  { id: "@key:enter", label: "Enter is pressed", key: "enter", name: "Enter" },
] as const;

export const isSceneInput = (cause: string) => cause.startsWith("@");

/** When an action of a component instance runs. One with no causes never does. */
export function actionRule(instance: ComponentInstance, field: string): ActionRule {
  const rule = instance.actions?.[field];
  if (rule) return rule;
  // Before an action could have several causes, its one cause was kept with the exposed fields.
  const cause = instance.exposed?.[field];
  return { when: cause === undefined ? [] : [cause], onlyIf: [] };
}

/** The kinds of property a condition can look at, and the comparisons each takes. */
export const CONDITION_OPS: Partial<Record<RivePropertyKind, Array<Condition["op"]>>> = {
  boolean: ["is"],
  number: ["is", "isNot", "below", "atMost", "above", "atLeast"],
  string: ["is", "isNot"],
  enum: ["is", "isNot"],
};

/** The kind of property a condition's value says its subject is. */
export const conditionKind = (value: Condition["value"]): RivePropertyKind =>
  typeof value === "boolean" ? "boolean" : typeof value === "number" ? "number" : "string";

/** A name the compiler can give a property it adds to the view model. */
export const PROPERTY_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * What a scene connects to the view model. `doc` is the scene with its
 * prefab instances expanded, as the riv gets it.
 */
export function sceneConnections(
  scene: { guid: string; name: string }, doc: SceneDoc, component: (type: string) => ComponentDef | undefined,
): SceneConnections {
  const exposures: SceneExposure[] = [];
  const emissions: SceneEmission[] = [];
  for (const entity of doc.entities) {
    for (const instance of entity.components) {
      const def = component(instance.type);
      if (!def) continue;
      const componentName = def.displayName ?? def.name;
      const from = { scene: scene.guid, sceneName: scene.name, entity: entity.id, entityName: entity.name, componentName };
      for (const field of def.fields) {
        const to = { ...from, component: instance.type, field: field.key, fieldLabel: field.label ?? field.key, fieldType: field.type };
        if (field.type === "trigger") {
          const rule = actionRule(instance, field.key);
          for (const cause of rule.when) if (!isSceneInput(cause)) exposures.push({ ...to, property: cause, use: "cause" });
          for (const condition of rule.onlyIf) if (!isSceneInput(condition.subject)) exposures.push({ ...to, property: condition.subject, use: "condition" });
          continue;
        }
        const property = instance.exposed?.[field.key];
        if (property !== undefined) exposures.push({ ...to, property, use: "value" });
      }
      if (def.script) for (const event of def.events) emissions.push({ ...from, event });
    }
  }
  return { exposures, emissions };
}
