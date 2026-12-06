// Monaco, set up for WGSL surface shaders: the editor core with the features
// a code editor is expected to have, and none of the other languages. It is
// large, so only the shader panel imports this, and that panel loads lazily.
import * as monaco from "monaco-editor/editor/editor.api.js";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import "monaco-editor/features/bracketMatching/register.js";
import "monaco-editor/features/clipboard/register.js";
import "monaco-editor/features/codicon/register.js";
import "monaco-editor/features/comment/register.js";
import "monaco-editor/features/contextmenu/register.js";
import "monaco-editor/features/cursorUndo/register.js";
import "monaco-editor/features/find/register.js";
import "monaco-editor/features/folding/register.js";
import "monaco-editor/features/gotoError/register.js";
import "monaco-editor/features/hover/register.js";
import "monaco-editor/features/indentation/register.js";
import "monaco-editor/features/linesOperations/register.js";
import "monaco-editor/features/multicursor/register.js";
import "monaco-editor/features/smartSelect/register.js";
import "monaco-editor/features/snippet/register.js";
import "monaco-editor/features/suggest/register.js";
import "monaco-editor/features/wordHighlighter/register.js";
import "monaco-editor/features/wordOperations/register.js";
import "monaco-editor/languages/definitions/wgsl/register.js";
import { shaderInterface } from "@rive3d/core";

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

export const SHADER_THEME = "rive3d";

monaco.editor.defineTheme(SHADER_THEME, {
  base: "vs-dark",
  inherit: true,
  rules: [],
  // The panel colours of index.css, which Monaco wants as hex.
  colors: {
    "editor.background": "#1d1e21",
    "editorGutter.background": "#1d1e21",
    "editor.lineHighlightBackground": "#26272b",
    "editorLineNumber.foreground": "#5d5f66",
    "editorWidget.background": "#27282c",
    "editorWidget.border": "#111214",
    "focusBorder": "#3d8be0",
  },
});

type Suggestion = { label: string; detail: string; insert?: string; kind?: monaco.languages.CompletionItemKind };

// What the prelude gives every surface shader. Keep in step with
// packages/runtime/src/prelude.wgsl.
const SURFACE: Suggestion[] = [
  { label: "worldPos", detail: "vec3<f32>: where the surface is, in world space" },
  { label: "normal", detail: "vec3<f32>: which way it faces, normalized, in world space" },
  { label: "uv", detail: "vec2<f32>: texture coordinates" },
  { label: "color", detail: "vec3<f32>: the material's colour times its texture, linear" },
  { label: "viewDir", detail: "vec3<f32>: from the surface towards the camera, normalized" },
  { label: "time", detail: "f32: seconds since the scene started" },
];
const FRAME: Suggestion[] = [
  { label: "viewProj", detail: "mat4x4<f32>: world to clip space" },
  { label: "cameraPos", detail: "vec4<f32>: the camera's position in xyz" },
  { label: "ambient", detail: "vec4<f32>: the scene's ambient light in rgb" },
  { label: "info", detail: "vec4<f32>: x the light count, y the time in seconds" },
  { label: "lightVec", detail: "array<vec4<f32>, 4>: xyz direction or position, w 0 or 1" },
  { label: "lightColor", detail: "array<vec4<f32>, 4>: rgb colour times intensity, w a point light's range" },
];
const MATERIAL: Suggestion[] = [
  { label: "color", detail: "vec4<f32>: the material's colour as picked, in sRGB; s.color is the one to shade with" },
  { label: "model", detail: "mat4x4<f32>: object to world space" },
];
const GLOBALS: Suggestion[] = [
  { label: "lighting", detail: "fn(s: Surface) -> vec3<f32>: ambient plus every light on the surface", insert: "lighting(s)", kind: monaco.languages.CompletionItemKind.Function },
  { label: "toLinear", detail: "fn(c: vec3<f32>) -> vec3<f32>: sRGB to linear", insert: "toLinear(${1:c})", kind: monaco.languages.CompletionItemKind.Function },
  { label: "toSrgb", detail: "fn(c: vec3<f32>) -> vec3<f32>: linear to sRGB", insert: "toSrgb(${1:c})", kind: monaco.languages.CompletionItemKind.Function },
  { label: "material", detail: "The material's uniform: its colour and the properties this shader declares", kind: monaco.languages.CompletionItemKind.Variable },
  { label: "frame", detail: "The frame's uniform: camera, lights and time", kind: monaco.languages.CompletionItemKind.Variable },
  { label: "baseTexture", detail: "texture_2d<f32>: the base colour texture, white when there is none", kind: monaco.languages.CompletionItemKind.Variable },
  { label: "baseSampler", detail: "sampler: for baseTexture", kind: monaco.languages.CompletionItemKind.Variable },
  { label: "shade", detail: "The function a surface shader supplies", insert: "fn shade(s: Surface) -> vec3<f32> {\n    $0\n}", kind: monaco.languages.CompletionItemKind.Snippet },
];
const DECLARATIONS: Suggestion[] = [
  { label: "@property f32", detail: "A number, with a slider when it has a range", insert: "@property ${1:name}: f32 = ${2:1.0} range(${3:0}, ${4:1})" },
  { label: "@property color", detail: "A colour, picked in sRGB and linear in the shader", insert: "@property ${1:name}: color = ${2:#ffffff}" },
  { label: "@property bool", detail: "A switch: an f32 of 0 or 1 in the shader", insert: "@property ${1:name}: bool = ${2:false}" },
  { label: "@property vec2", detail: "Two numbers", insert: "@property ${1:name}: vec2 = (${2:0}, ${3:0})" },
  { label: "@property vec3", detail: "Three numbers", insert: "@property ${1:name}: vec3 = (${2:0}, ${3:0}, ${4:0})" },
  { label: "@property vec4", detail: "Four numbers", insert: "@property ${1:name}: vec4 = (${2:0}, ${3:0}, ${4:0}, ${5:0})" },
];

const WGSL_TYPES: Record<string, string> = { f32: "f32", bool: "f32, 0 or 1", vec2: "vec2<f32>", vec3: "vec3<f32>", vec4: "vec4<f32>", color: "vec3<f32>, linear" };

monaco.languages.registerCompletionItemProvider("wgsl", {
  triggerCharacters: [".", "@"],
  provideCompletionItems(model, position) {
    const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
    const word = model.getWordUntilPosition(position);
    const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
    const items = (list: Suggestion[], kind: monaco.languages.CompletionItemKind, from = range) => ({
      suggestions: list.map((s) => ({
        label: s.label,
        detail: s.detail,
        kind: s.kind ?? kind,
        insertText: s.insert ?? s.label,
        insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
        range: from,
      })),
    });
    const comment = /^\s*\/\/+\s*(@\w*)?$/.exec(before);
    if (comment) {
      if (!comment[1]) return { suggestions: [] };
      const start = position.column - comment[1].length;
      return items(DECLARATIONS, monaco.languages.CompletionItemKind.Snippet, new monaco.Range(position.lineNumber, start, position.lineNumber, position.column));
    }
    if (/^\s*\/\//.test(before)) return { suggestions: [] };
    const owner = /(\w+)\.\w*$/.exec(before)?.[1];
    const field = monaco.languages.CompletionItemKind.Field;
    if (owner === "material") {
      const declared = shaderInterface(model.getValue()).properties.map((p) => ({ label: p.name, detail: `${WGSL_TYPES[p.type]}: a property of this shader` }));
      return items([...declared, ...MATERIAL], field);
    }
    if (owner === "frame") return items(FRAME, field);
    if (owner === "s" || owner === "surface") return items(SURFACE, field);
    if (owner) return { suggestions: [] };
    return items(GLOBALS, monaco.languages.CompletionItemKind.Function);
  },
});

export { monaco };
