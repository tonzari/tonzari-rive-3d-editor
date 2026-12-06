// The properties a surface shader declares for its materials to set.
//
// A shader declares one in a comment, so the file stays plain WGSL:
//
//     // @property cellSize: f32 = 1.0 range(0.1, 10)
//     // @property dark: color = #8c8c8c
//     // @property scroll: vec2 = (0, 0.5)
//     // @property striped: bool = false
//
// and reads it as `material.cellSize`. The compiler writes the uniform
// struct that holds them; a material stores the values that differ from the
// shader's defaults.

export type ShaderPropertyType = "f32" | "bool" | "vec2" | "vec3" | "vec4" | "color";
export type ShaderPropertyValue = number | boolean | number[];

export interface ShaderProperty {
  name: string;
  type: ShaderPropertyType;
  default: ShaderPropertyValue;
  /** Limits of an f32, when the shader gives them. */
  min?: number;
  max?: number;
  /** The line of the declaration, from 1. */
  line: number;
  /** Where the value starts in the material's uniform, counted in floats; see `place`. */
  offset: number;
}

export interface ShaderProblem {
  line: number;
  message: string;
}

export interface ShaderInterface {
  properties: ShaderProperty[];
  problems: ShaderProblem[];
  /** The size of the material's uniform, counted in floats. */
  floats: number;
}

/** Floats ahead of the properties in the uniform: the model matrix and the base colour. */
export const MATERIAL_HEADER_FLOATS = 20;
/** What the uniform holds itself, which a property cannot be named after. */
const RESERVED = new Set(["model", "color"]);

// Size in floats, and the type in the uniform struct.
const LAYOUT: Record<ShaderPropertyType, { size: number; wgsl: string }> = {
  f32: { size: 1, wgsl: "f32" },
  bool: { size: 1, wgsl: "f32" },
  vec2: { size: 2, wgsl: "vec2<f32>" },
  vec3: { size: 3, wgsl: "vec3<f32>" },
  vec4: { size: 4, wgsl: "vec4<f32>" },
  color: { size: 3, wgsl: "vec3<f32>" },
};

/**
 * Gives each property its place in the uniform. WGSL, GLSL's std140 and
 * HLSL each pack a struct by rules of their own, and a shader is built for
 * all three, so the values are put where the three agree: in rows of four
 * floats that are each filled from their start. A vec3 shares its row with
 * one float, a vec2 with another vec2 or two floats. The order in the
 * struct is therefore not the order of the declarations.
 */
function place(properties: ShaderProperty[]): number {
  const sized = (size: number) => properties.filter((p) => LAYOUT[p.type].size === size);
  const floats = sized(1);
  let row = MATERIAL_HEADER_FLOATS / 4;
  const put = (property: ShaderProperty | undefined, column: number) => {
    if (property) property.offset = row * 4 + column;
  };
  for (const property of sized(4)) {
    put(property, 0);
    row++;
  }
  for (const property of sized(3)) {
    put(property, 0);
    put(floats.shift(), 3);
    row++;
  }
  const pairs = sized(2);
  while (pairs.length > 0) {
    put(pairs.shift(), 0);
    if (pairs.length > 0) {
      put(pairs.shift(), 2);
    } else {
      put(floats.shift(), 2);
      put(floats.shift(), 3);
    }
    row++;
  }
  while (floats.length > 0) {
    for (let column = 0; column < 4; column++) put(floats.shift(), column);
    row++;
  }
  return row * 4;
}

/** How many numbers a value of the type has; 1 for a bool. */
export const shaderPropertySize = (type: ShaderPropertyType): number => LAYOUT[type].size;

const DECLARATION = /^\s*\/\/+\s*@property\b(.*)$/;
const SHAPE = /^\s+([A-Za-z_]\w*)\s*:\s*(\w+)\s*(?:=\s*(.*?))?\s*(?:\brange\s*\(\s*([^,()]+),\s*([^,()]+)\))?\s*$/;

function parseDefault(type: ShaderPropertyType, text: string | undefined): ShaderPropertyValue | string {
  const size = LAYOUT[type].size;
  if (text === undefined || text === "") {
    return type === "bool" ? false : type === "f32" ? 0 : type === "color" ? [1, 1, 1] : new Array(size).fill(0);
  }
  if (type === "bool") {
    if (text === "true" || text === "false") return text === "true";
    return "a bool is true or false";
  }
  if (type === "color") {
    const hex = /^#([0-9a-f]{6})$/i.exec(text);
    if (hex) return [0, 2, 4].map((i) => Math.round((parseInt(hex[1].slice(i, i + 2), 16) / 255) * 1000) / 1000);
  }
  const numbers = text.replace(/^\((.*)\)$/, "$1").split(",").map((part) => (part.trim() === "" ? NaN : Number(part)));
  if (numbers.some((n) => !Number.isFinite(n))) return `"${text}" is not a value of a ${type}`;
  if (numbers.length !== size) {
    return type === "color" ? "a color is #rrggbb or three numbers" : `a ${type} takes ${size} number${size === 1 ? "" : "s"}`;
  }
  return type === "f32" ? numbers[0] : numbers;
}

/** Reads the `@property` declarations of a surface shader's source. */
export function shaderInterface(source: string): ShaderInterface {
  const properties: ShaderProperty[] = [];
  const problems: ShaderProblem[] = [];
  source.split(/\r?\n/).forEach((text, index) => {
    const declaration = DECLARATION.exec(text);
    if (!declaration) return;
    const line = index + 1;
    const problem = (message: string) => void problems.push({ line, message });
    const shape = SHAPE.exec(declaration[1]);
    if (!shape) return problem("Write a property as: // @property name: f32 = 1.0 range(0, 10)");
    const [, name, typeName, defaultText, minText, maxText] = shape;
    if (!(typeName in LAYOUT)) return problem(`${typeName} is not a type a property can have: f32, bool, vec2, vec3, vec4 or color`);
    const type = typeName as ShaderPropertyType;
    if (RESERVED.has(name)) return problem(`A material already has a ${name}; give the property another name`);
    if (properties.some((p) => p.name === name)) return problem(`${name} is declared twice`);
    const value = parseDefault(type, defaultText);
    if (typeof value === "string") return problem(`${name}: ${value}`);
    const property: ShaderProperty = { name, type, default: value, line, offset: 0 };
    if (minText !== undefined) {
      const min = Number(minText);
      const max = Number(maxText);
      if (type !== "f32") return problem(`${name}: only an f32 has a range`);
      if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) return problem(`${name}: a range is range(least, most)`);
      property.min = min;
      property.max = max;
      property.default = Math.min(max, Math.max(min, value as number));
    }
    properties.push(property);
  });
  return { properties, problems, floats: place(properties) };
}

/** The WGSL of the uniform struct a shader with these properties is given. */
export function materialStruct(properties: ShaderProperty[]): string {
  const lines = ["struct Material {", "    model: mat4x4<f32>,", "    color: vec4<f32>,"];
  let end = MATERIAL_HEADER_FLOATS;
  for (const property of [...properties].sort((a, b) => a.offset - b.offset)) {
    // A float nothing was declared for, so that no layout closes the gap.
    for (; end < property.offset; end++) lines.push(`    _unused${end}: f32,`);
    lines.push(`    ${property.name}: ${LAYOUT[property.type].wgsl},`);
    end = property.offset + LAYOUT[property.type].size;
  }
  return [...lines, "};"].join("\n");
}

/** A material's value for a property, or the shader's default where it has none that fits. */
export function shaderPropertyValue(property: ShaderProperty, stored: unknown): ShaderPropertyValue {
  if (property.type === "bool") return typeof stored === "boolean" ? stored : property.default;
  if (property.type === "f32") {
    if (typeof stored !== "number" || !Number.isFinite(stored)) return property.default;
    return Math.min(property.max ?? Infinity, Math.max(property.min ?? -Infinity, stored));
  }
  const size = LAYOUT[property.type].size;
  const fits = Array.isArray(stored) && stored.length === size && stored.every((n) => typeof n === "number" && Number.isFinite(n));
  return fits ? (stored as number[]) : property.default;
}

/**
 * The floats that follow the header in a material's uniform: each property's
 * value at its offset. A colour is stored as it is picked, in sRGB, and
 * reaches the shader linear.
 */
export function packShaderProperties(shader: ShaderInterface, stored: Record<string, unknown>): number[] {
  const floats = new Array<number>(shader.floats - MATERIAL_HEADER_FLOATS).fill(0);
  for (const property of shader.properties) {
    const value = shaderPropertyValue(property, stored[property.name]);
    const numbers = typeof value === "boolean" ? [value ? 1 : 0] : typeof value === "number" ? [value] : value;
    numbers.forEach((n, i) => {
      const out = property.type === "color" ? Math.pow(Math.max(n, 0), 2.2) : n;
      floats[property.offset - MATERIAL_HEADER_FLOATS + i] = Math.round(out * 1e6) / 1e6;
    });
  }
  return floats;
}

/** "cellSize" as a label: "Cell Size". */
export const shaderPropertyLabel = (name: string): string =>
  name.replace(/_/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase()).trim();
