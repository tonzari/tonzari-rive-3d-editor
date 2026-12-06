// A shader's code in a tab: Monaco on the WGSL of a surface shader. One of
// the project is edited and saved with ⌘S, which recompiles the preview;
// one from a package is shown read-only, with an offer to copy it. What the
// Rive build says about the shader is underlined where it says it.
import { shaderInterface } from "@rive3d/core";
import type { IDockviewPanelProps } from "dockview-react";
import { BookOpen, Copy, Save } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { closePanel, showShader } from "@/lib/dock";
import { SHADER_THEME, monaco } from "@/lib/monaco";
import { usePreview } from "@/lib/preview";
import { copyToProject, loadShader, saveMaterial, saveShader, useEditor } from "@/store/editor";

export interface ShaderPanelParams {
  guid: string;
  /** The material the shader was opened from, which a copy is given to. */
  material?: string;
}

const SURFACE_FIELDS = [
  ["s.worldPos", "where the surface is, in world space"],
  ["s.normal", "which way it faces"],
  ["s.uv", "texture coordinates"],
  ["s.color", "the material's colour times its texture"],
  ["s.viewDir", "from the surface towards the camera"],
  ["s.time", "seconds since the scene started"],
  ["lighting(s)", "ambient plus every light on the surface"],
];

/** What a surface shader is given, beside the code. */
function Reference() {
  const code = "rounded-sm bg-background/60 px-1.5 py-1 font-mono text-[11px] leading-relaxed whitespace-pre text-foreground overflow-x-auto";
  return (
    <div className="grid w-[45%] max-w-[330px] shrink-0 content-start gap-2 overflow-auto border-l p-2.5 text-[11px] leading-snug text-muted-foreground select-text">
      <p>A surface shader supplies one function, which returns a linear colour:</p>
      <pre className={code}>{"fn shade(s: Surface) -> vec3<f32>"}</pre>
      <dl className="grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-0.5">
        {SURFACE_FIELDS.map(([name, about]) => (
          <div key={name} className="contents">
            <dt className="font-mono text-foreground">{name}</dt>
            <dd>{about}</dd>
          </div>
        ))}
      </dl>
      <p>A comment declares a property, which materials set in the Inspector and the shader reads as <span className="font-mono text-foreground">material.scale</span>:</p>
      <pre className={code}>{"// @property scale: f32 = 1.0 range(0.1, 10)\n// @property glow: color = #9fe3ff\n// @property striped: bool = false\n// @property offset: vec2 = (0, 0)"}</pre>
      <p>Types: f32, bool (0 or 1 in the shader), vec2, vec3, vec4 and color (a linear vec3). Typing <span className="font-mono text-foreground">s.</span>, <span className="font-mono text-foreground">material.</span> or <span className="font-mono text-foreground">frame.</span> lists what each holds.</p>
    </div>
  );
}

export default function ShaderPanel({ params, api: panel }: IDockviewPanelProps<ShaderPanelParams>) {
  const { guid, material } = params;
  const asset = useEditor((s) => s.assetIndex.get(guid));
  const saved = useEditor((s) => s.shaders[guid]);
  const compiled = usePreview((s) => s.compiled);
  const editable = asset?.package === "project";
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [reference, setReference] = useState(false);
  const loaded = saved !== undefined;
  const dirty = text !== null && loaded && text !== saved;

  useEffect(() => {
    void loadShader(guid);
  }, [guid]);

  // The shader is gone from the project: so is its tab.
  useEffect(() => {
    if (!asset) panel.close();
  }, [asset, panel]);

  useEffect(() => {
    if (asset) panel.setTitle(`${asset.name}${dirty ? " •" : ""}`);
  }, [asset, dirty, panel]);

  const save = useRef<() => void>(() => undefined);
  save.current = () => {
    const value = editor.current?.getValue();
    if (editable && value !== undefined && value !== saved) void saveShader(guid, value);
  };

  // One editor for the life of the tab, made once the source has arrived.
  useEffect(() => {
    if (!host.current || !loaded) return;
    const model = monaco.editor.createModel(useEditor.getState().shaders[guid] ?? "", "wgsl");
    const instance = monaco.editor.create(host.current, {
      model,
      theme: SHADER_THEME,
      readOnly: !editable,
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 12,
      lineNumbersMinChars: 3,
      scrollBeyondLastLine: false,
      renderLineHighlight: "line",
      tabSize: 4,
      padding: { top: 6 },
      fixedOverflowWidgets: true,
    });
    editor.current = instance;
    setText(model.getValue());
    const changes = model.onDidChangeContent(() => setText(model.getValue()));
    instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => save.current());
    return () => {
      changes.dispose();
      instance.dispose();
      model.dispose();
      editor.current = null;
    };
  }, [guid, loaded, editable]);

  // Underline what is wrong: a property written badly, and what the last
  // build said about this shader, which stands until the next build.
  const declared = useMemo(() => shaderInterface(text ?? ""), [text]);
  const buildErrors = useMemo(() => {
    if (!asset || !compiled) return [];
    const found: Array<{ line: number; column: number; message: string }> = [];
    const at = `${asset.path}:`;
    for (const entry of [...compiled.errors, ...compiled.warnings]) {
      const start = entry.indexOf(at);
      const match = start < 0 ? null : /^(\d+):(\d+)\s+(.*)$/.exec(entry.slice(start + at.length));
      if (!match || /shader failed to compile/.test(match[3])) continue;
      if (!found.some((f) => f.line === Number(match[1]) && f.column === Number(match[2]))) {
        found.push({ line: Number(match[1]), column: Number(match[2]), message: match[3].replace(/^\[\w+\]\s*/, "") });
      }
    }
    return found;
  }, [asset, compiled]);
  useEffect(() => {
    const model = editor.current?.getModel();
    if (!model) return;
    const lines = model.getLineCount();
    const whole = (line: number) => {
      const row = Math.min(Math.max(line, 1), lines);
      return { startLineNumber: row, startColumn: model.getLineFirstNonWhitespaceColumn(row) || 1, endLineNumber: row, endColumn: model.getLineMaxColumn(row) };
    };
    monaco.editor.setModelMarkers(model, "rive3d", [
      ...declared.problems.map((p) => ({ ...whole(p.line), severity: monaco.MarkerSeverity.Warning, message: p.message })),
      // A build's lines are those of the saved text, so they are shown only on it.
      ...(dirty ? [] : buildErrors).map((e) => {
        const row = Math.min(Math.max(e.line, 1), lines);
        const word = model.getWordAtPosition({ lineNumber: row, column: e.column });
        return word
          ? { startLineNumber: row, startColumn: word.startColumn, endLineNumber: row, endColumn: word.endColumn, severity: monaco.MarkerSeverity.Error, message: e.message }
          : { ...whole(row), severity: monaco.MarkerSeverity.Error, message: e.message };
      }),
    ]);
  }, [declared, buildErrors, dirty, text]);

  const copy = async () => {
    const copied = await copyToProject(guid);
    if (!copied) return;
    // The material it was opened from goes on with the copy, if it can be changed.
    const { materials, assetIndex } = useEditor.getState();
    const doc = material ? materials[material] : undefined;
    const usesIt = doc?.shader && assetIndex.get(doc.shader)?.guid === guid;
    if (material && doc && usesIt && assetIndex.get(material)?.package === "project") await saveMaterial(material, { ...doc, shader: copied });
    showShader(copied, asset?.name ?? "Shader", material);
    closePanel(`shader:${guid}`);
  };

  if (!asset) return null;
  const problems = [...declared.problems.map((p) => ({ line: p.line, column: 1, message: p.message, error: false })), ...(dirty ? [] : buildErrors.map((e) => ({ ...e, error: true })))];
  return (
    <div className="flex h-full flex-col bg-panel">
      <div className="flex h-7 shrink-0 items-center gap-2 border-b pr-1 pl-2.5">
        <span className="min-w-0 flex-1 truncate text-muted-foreground select-text" title={`${asset.package}: ${asset.path}`}>
          {asset.path}{!editable && " · read-only, from a package"}
        </span>
        <Button variant={reference ? "secondary" : "ghost"} size="xs" aria-pressed={reference} title="What a surface shader is given" onClick={() => setReference(!reference)}>
          <BookOpen /> Reference
        </Button>
        {editable ? (
          <Button variant={dirty ? "default" : "secondary"} size="xs" disabled={!dirty} title="Save the shader and build it into Riv Render (⌘S)" onClick={() => save.current()}>
            <Save /> Save
          </Button>
        ) : (
          <Button variant="secondary" size="xs" title="Copy this shader into the project, to change it" onClick={() => void copy()}>
            <Copy /> Copy to project
          </Button>
        )}
      </div>
      <div className="flex min-h-0 flex-1">
        <div ref={host} className="min-w-0 flex-1" data-shader-editor />
        {reference && <Reference />}
      </div>
      {problems.length > 0 && (
        <div className="max-h-24 shrink-0 overflow-auto border-t py-1">
          {problems.map((p, i) => (
            <button
              key={i}
              type="button"
              className="flex w-full gap-2 px-2.5 py-0.5 text-left hover:bg-accent/60"
              onClick={() => {
                editor.current?.revealLineInCenter(p.line);
                editor.current?.setPosition({ lineNumber: p.line, column: p.column });
                editor.current?.focus();
              }}
            >
              <span className={p.error ? "text-destructive" : "text-amber-400"}>{p.error ? "Error" : "Warning"}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">line {p.line}</span>
              <span className="select-text">{p.message}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
