// The inspector for a node of the Rive outline. It says what the node is
// and what it refers to, each reference a link to that node. For a view
// model property it also lists what the scenes connect to it. Nothing here
// is edited: what was made in Rive is changed in Rive.
import { type RiveFact, type RiveNode, canBind } from "@rive3d/core";
import { ExternalLink, Radio } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PENDING, type RiveView, connectionsTo, openInRive, showEntity, showRiveNode, useRive } from "@/lib/rive";
import { RiveIcon } from "@/panels/RivePanel";
import { useEditor } from "@/store/editor";

const KINDS: Partial<Record<RiveNode["kind"], string>> = {
  artboard: "Artboard", component: "Component artboard", layout: "Layout", scene3d: "Scripted layout", script: "Scripted layout",
  nested: "Nested artboard", text: "Text", shape: "Shape", image: "Image", stateMachine: "State machine", layer: "Layer",
  state: "State", listener: "Listener", animation: "Animation", viewModel: "View model", property: "View model property",
  instance: "View model instance", asset: "Asset",
};

const linkClass = "cursor-pointer text-left underline decoration-dotted underline-offset-2 hover:text-foreground hover:decoration-solid";

function Value({ fact, rive }: { fact: RiveFact; rive: RiveView }) {
  const swatch = /^#[0-9A-F]{6}/.exec(fact.value)?.[0];
  const content = (
    <>
      {swatch && <span className="mr-1.5 inline-block size-2.5 rounded-[2px] border border-white/20 align-[-1px]" style={{ background: swatch }} />}
      {fact.value}
    </>
  );
  if (fact.ref && rive.nodes.has(fact.ref)) {
    return <button type="button" className={linkClass} onClick={() => showRiveNode(fact.ref!)}>{content}</button>;
  }
  return <span className="select-text">{content}</span>;
}

/** Facts in the order they come, those that share a label under it once. */
function Facts({ facts, rive }: { facts: RiveFact[]; rive: RiveView }) {
  const groups: Array<{ label: string; facts: RiveFact[] }> = [];
  for (const fact of facts) {
    const group = groups.find((g) => g.label === fact.label);
    if (group) group.facts.push(fact);
    else groups.push({ label: fact.label, facts: [fact] });
  }
  return (
    <>
      {groups.map((group) => (
        <div key={group.label} className="flex gap-2 px-2.5 py-[3px]">
          <span className="w-[84px] shrink-0 text-muted-foreground" title={group.label}>{group.label}</span>
          <div className="flex min-w-0 flex-1 flex-col gap-1 break-words">
            {group.facts.map((fact, i) => <Value key={i} fact={fact} rive={rive} />)}
          </div>
        </div>
      ))}
    </>
  );
}

/** What the scenes do with a view model property, and how to make them do something. */
function SceneSide({ node, rive }: { node: RiveNode; rive: RiveView }) {
  const { exposures, emissions } = connectionsTo(rive, node.id);
  const paths = rive.pathsOf.get(node.id) ?? [];
  const kind = rive.byPath.get(paths[0] ?? "")?.kind;
  const bindable = kind !== undefined && (["number", "boolean", "select", "color", "trigger"] as const).some((type) => canBind(type, kind));
  return (
    <div className="border-b py-1.5">
      <div className="flex items-center gap-1.5 px-2.5 pb-1 font-medium"><Radio className="size-3 text-emerald-400" /> In the 3D scenes</div>
      {exposures.map((e, i) => (
        <div key={`x${i}`} className="px-2.5 py-[3px]">
          <button type="button" className={linkClass} onClick={() => void showEntity(e.scene, e.entity)} title="Select the entity">
            {e.use === "value" ? `Drives ${e.entityName} › ${e.componentName} › ${e.fieldLabel}`
              : `${e.use === "cause" ? "Causes" : "Is a condition of"} ${e.entityName} › ${e.componentName}${e.fieldLabel === "When" ? "" : ` › ${e.fieldLabel}`}`}
          </button>
          <span className="text-muted-foreground"> in {e.sceneName}{paths.length > 1 && <>, as <code className="font-mono text-[11px]">{e.property}</code></>}</span>
        </div>
      ))}
      {emissions.map((e, i) => (
        <div key={`e${i}`} className="px-2.5 py-[3px]">
          <button type="button" className={linkClass} onClick={() => void showEntity(e.scene, e.entity)} title="Select the entity">
            Fired by {e.entityName} › {e.componentName}
          </button>
          <span className="text-muted-foreground"> in {e.sceneName}</span>
        </div>
      ))}
      {exposures.length + emissions.length === 0 && (
        <p className="px-2.5 text-muted-foreground">
          {paths.length === 0 ? "No scene can reach it: it is not in the riv's own view model, nor in one that view model holds."
            : !bindable ? "Nothing uses it. A scene cannot be driven by a property of this kind."
            : kind === "boolean" || kind === "trigger" ? <>
              Nothing uses it yet. To have it cause something, select an entity and pick it for one of its components' actions, such as
              Load Scene's When. {kind === "boolean" && "The action runs each time it turns true; under Only if, it is a condition instead. "}It
              can also drive a field of its own kind.
            </> : <>
              Nothing uses it yet. To have it drive a component, select the entity, press <Radio className="inline size-3" /> beside
              the field and pick it from the list.
            </>}
        </p>
      )}
      {exposures.length + emissions.length === 0 && bindable && paths.length > 1 && (
        <p className="px-2.5 pt-1 text-[11px] leading-relaxed text-muted-foreground select-text">
          It is listed once for each place it is in: {paths.map((path) => path.split("/").join(" › ")).join(", ")}.
        </p>
      )}
    </div>
  );
}

export function RiveInspector({ id }: { id: string }) {
  const rive = useRive();
  const linked = useEditor((s) => s.rive?.linked ?? null);
  const node = rive.nodes.get(id);
  if (!node) return <div className="p-3 text-muted-foreground">This is no longer in the Rive file.</div>;
  const pending = id.startsWith(PENDING);
  return (
    <div className="h-full overflow-auto" key={id}>
      <div className="border-b p-2.5">
        <div className="flex items-center gap-1.5 font-medium">
          <RiveIcon node={node} className="opacity-100" />
          <span className="truncate select-text">{node.name}</span>
        </div>
        <div className="pt-0.5 text-[11px] text-muted-foreground">
          {KINDS[node.kind] ?? node.type}{node.kind === "property" && node.detail ? `, ${node.detail}` : ""}
        </div>
      </div>
      {node.kind === "property" && <SceneSide node={node} rive={rive} />}
      {node.facts.length > 0 && <div className="border-b py-1.5"><Facts facts={node.facts} rive={rive} /></div>}
      <div className="flex flex-col items-start gap-2 p-2.5 text-[11px] text-muted-foreground">
        {node.origin === "scene" ? (
          <p>
            {pending ? "Comes from this project." : "Generated from this project, so it is changed here."} Each push writes it to the Rive file again,
            where it can be used but not kept if edited.
          </p>
        ) : (
          <>
            <p>Made in the Rive editor and read-only here. Change it there, then pull.</p>
            {linked && <Button variant="secondary" size="xs" onClick={() => void openInRive()}><ExternalLink /> Open in Rive</Button>}
          </>
        )}
      </div>
    </div>
  );
}
