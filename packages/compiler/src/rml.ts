// Rive markup, read and written without disturbing what is already there.
// A scene.rml that has been through the Rive editor holds work this
// compiler knows nothing about, so it is parsed, patched and written back:
// every element and attribute the compiler does not own comes out as it
// went in, in the form `rive pull` writes, one element to a line.

export interface RmlElement {
  tag: string;
  /** In document order, values as written in the file, entities and all. */
  attrs: Map<string, string>;
  children: RmlNode[];
}

/** An element, or text kept as it is: a comment, a declaration, character data. */
export type RmlNode = RmlElement | string;

export const isElement = (node: RmlNode): node is RmlElement => typeof node !== "string";

const NAME = /[A-Za-z_][\w:.-]*/y;

export function parseRml(source: string): RmlElement {
  let at = 0;
  const fail = (what: string): never => {
    const line = source.slice(0, at).split("\n").length;
    throw new Error(`scene.rml line ${line}: ${what}`);
  };
  const name = (): string => {
    NAME.lastIndex = at;
    const match = NAME.exec(source);
    if (!match) return fail("a name was expected");
    at = NAME.lastIndex;
    return match[0];
  };
  const space = () => {
    while (at < source.length && /\s/.test(source[at])) at++;
  };
  /** Nodes up to the closing tag of `parent`, or to the end of the file at the top. */
  const nodes = (parent: string | null): RmlNode[] => {
    const out: RmlNode[] = [];
    for (;;) {
      const open = source.indexOf("<", at);
      const text = source.slice(at, open < 0 ? source.length : open);
      if (text.trim()) out.push(text.trim());
      if (open < 0) {
        if (parent) fail(`<${parent}> is never closed`);
        at = source.length;
        return out;
      }
      at = open;
      const verbatim = ([["<!--", "-->"], ["<?", "?>"], ["<![CDATA[", "]]>"], ["<!", ">"]] as const).find(([start]) => source.startsWith(start, at));
      if (verbatim) {
        const end = source.indexOf(verbatim[1], at);
        if (end < 0) fail(`${verbatim[0]} is never closed`);
        out.push(source.slice(at, end + verbatim[1].length));
        at = end + verbatim[1].length;
        continue;
      }
      if (source.startsWith("</", at)) {
        at += 2;
        const closing = name();
        space();
        if (source[at] !== ">") fail(`</${closing} is not finished`);
        at++;
        if (closing !== parent) fail(`</${closing}> closes nothing`);
        return out;
      }
      at++;
      const element: RmlElement = { tag: name(), attrs: new Map(), children: [] };
      for (;;) {
        space();
        if (source.startsWith("/>", at)) {
          at += 2;
          break;
        }
        if (source[at] === ">") {
          at++;
          element.children = nodes(element.tag);
          break;
        }
        const key = name();
        space();
        if (source[at] !== "=") fail(`${key} has no value`);
        at++;
        space();
        const quote = source[at];
        if (quote !== '"' && quote !== "'") fail(`${key}'s value is not quoted`);
        const end = source.indexOf(quote, at + 1);
        if (end < 0) fail(`${key}'s value is never closed`);
        const raw = source.slice(at + 1, end);
        element.attrs.set(key, quote === "'" ? raw.replace(/"/g, "&quot;") : raw);
        at = end + 1;
      }
      out.push(element);
    }
  };
  const top = nodes(null);
  const root = top.find(isElement);
  if (!root || root.tag !== "Rive" || top.filter(isElement).length !== 1) throw new Error("scene.rml: not a <Rive> document");
  return root;
}

export function serializeRml(root: RmlElement): string {
  const lines: string[] = [];
  const write = (node: RmlNode, depth: number) => {
    const indent = "    ".repeat(depth);
    if (!isElement(node)) {
      lines.push(indent + node);
      return;
    }
    const open = `${indent}<${node.tag}${[...node.attrs].map(([key, value]) => ` ${key}="${value}"`).join("")}`;
    if (node.children.length === 0) {
      lines.push(`${open}/>`);
      return;
    }
    lines.push(`${open}>`);
    for (const child of node.children) write(child, depth + 1);
    lines.push(`${indent}</${node.tag}>`);
  };
  write(root, 0);
  return lines.join("\n") + "\n";
}

export const escapeAttr = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** A new element. Attributes whose value is undefined are left out. */
export function el(tag: string, attrs: Record<string, string | number | undefined> = {}, children: RmlElement[] = []): RmlElement {
  const map = new Map<string, string>();
  for (const [key, value] of Object.entries(attrs)) if (value !== undefined) map.set(key, String(value));
  return { tag, attrs: map, children };
}

export const childElements = (parent: RmlElement) => parent.children.filter(isElement);

/** Every element under `root`, itself included, each with its parent. */
export function* walk(root: RmlElement, parent: RmlElement | null = null): Generator<{ element: RmlElement; parent: RmlElement | null }> {
  yield { element: root, parent };
  for (const child of childElements(root)) yield* walk(child, root);
}

export function removeChild(parent: RmlElement, child: RmlElement): void {
  parent.children = parent.children.filter((c) => c !== child);
}

/** Puts `child` after the last child that `after` picks, or at the end. */
export function insertAfterLast(parent: RmlElement, child: RmlElement, after: (sibling: RmlElement) => boolean): void {
  let at = -1;
  parent.children.forEach((c, i) => {
    if (isElement(c) && after(c)) at = i;
  });
  if (at < 0) parent.children.push(child);
  else parent.children.splice(at + 1, 0, child);
}

/**
 * Hands out ids no element of the document has. Rive's are `<client>:<n>`;
 * the compiler's own are in client 0, above the highest one in use.
 */
export function idAllocator(root: RmlElement): () => string {
  let max = 0;
  for (const { element } of walk(root)) {
    const match = /^0:(\d+)$/.exec(element.attrs.get("id") ?? "");
    if (match) max = Math.max(max, Number(match[1]));
  }
  return () => `0:${++max}`;
}
