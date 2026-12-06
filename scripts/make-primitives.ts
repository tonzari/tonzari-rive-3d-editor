// Writes the primitive meshes of the built-in core package as .glb files.
// Run with `pnpm make-primitives` after changing a shape.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface Geometry { positions: number[]; normals: number[]; uvs: number[]; indices: number[] }

function box(): Geometry {
  const g: Geometry = { positions: [], normals: [], uvs: [], indices: [] };
  // normal, then tangent axes u and v with u x v = normal
  const faces = [
    [1, 0, 0, 0, 1, 0, 0, 0, 1], [-1, 0, 0, 0, 0, 1, 0, 1, 0],
    [0, 1, 0, 0, 0, 1, 1, 0, 0], [0, -1, 0, 1, 0, 0, 0, 0, 1],
    [0, 0, 1, 1, 0, 0, 0, 1, 0], [0, 0, -1, 0, 1, 0, 1, 0, 0],
  ];
  faces.forEach(([nx, ny, nz, ux, uy, uz, vx, vy, vz], f) => {
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([su, sv]) => {
      g.positions.push((nx + ux * su + vx * sv) / 2, (ny + uy * su + vy * sv) / 2, (nz + uz * su + vz * sv) / 2);
      g.normals.push(nx, ny, nz);
      g.uvs.push((su + 1) / 2, (1 - sv) / 2);
    });
    const b = f * 4;
    g.indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  return g;
}

function plane(): Geometry {
  return {
    positions: [-0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 0, -0.5, -0.5, 0, -0.5],
    normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
    uvs: [0, 1, 1, 1, 1, 0, 0, 0],
    indices: [0, 1, 2, 0, 2, 3],
  };
}

function sphere(segments = 32, rings = 16): Geometry {
  const g: Geometry = { positions: [], normals: [], uvs: [], indices: [] };
  for (let r = 0; r <= rings; r++) {
    const phi = (r / rings) * Math.PI;
    for (let s = 0; s <= segments; s++) {
      const theta = (s / segments) * Math.PI * 2;
      const x = Math.sin(phi) * Math.sin(theta), y = Math.cos(phi), z = Math.sin(phi) * Math.cos(theta);
      g.positions.push(x / 2, y / 2, z / 2);
      g.normals.push(x, y, z);
      g.uvs.push(s / segments, r / rings);
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segments; s++) {
      const a = r * (segments + 1) + s, b = a + segments + 1;
      if (r > 0) g.indices.push(a, b, a + 1);
      if (r < rings - 1) g.indices.push(a + 1, b, b + 1);
    }
  }
  return g;
}

function cylinder(segments = 32): Geometry {
  const g: Geometry = { positions: [], normals: [], uvs: [], indices: [] };
  for (let s = 0; s <= segments; s++) {
    const theta = (s / segments) * Math.PI * 2;
    const x = Math.sin(theta), z = Math.cos(theta);
    g.positions.push(x / 2, 0.5, z / 2, x / 2, -0.5, z / 2);
    g.normals.push(x, 0, z, x, 0, z);
    g.uvs.push(s / segments, 0, s / segments, 1);
  }
  for (let s = 0; s < segments; s++) {
    const a = s * 2;
    g.indices.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
  }
  for (const y of [0.5, -0.5]) {
    const centre = g.positions.length / 3;
    g.positions.push(0, y, 0);
    g.normals.push(0, Math.sign(y), 0);
    g.uvs.push(0.5, 0.5);
    for (let s = 0; s <= segments; s++) {
      const theta = (s / segments) * Math.PI * 2;
      g.positions.push(Math.sin(theta) / 2, y, Math.cos(theta) / 2);
      g.normals.push(0, Math.sign(y), 0);
      g.uvs.push(Math.sin(theta) / 2 + 0.5, Math.cos(theta) / 2 + 0.5);
    }
    for (let s = 0; s < segments; s++) {
      if (y > 0) g.indices.push(centre, centre + 1 + s, centre + 2 + s);
      else g.indices.push(centre, centre + 2 + s, centre + 1 + s);
    }
  }
  return g;
}

function toGlb(name: string, g: Geometry): Buffer {
  const pos = Buffer.from(new Float32Array(g.positions).buffer);
  const nrm = Buffer.from(new Float32Array(g.normals).buffer);
  const uv = Buffer.from(new Float32Array(g.uvs).buffer);
  const idx = Buffer.from(new Uint16Array(g.indices).buffer);
  const pad = (b: Buffer) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4))]) : b);
  const chunks = [pos, nrm, uv, idx].map(pad);
  const offsets: number[] = [];
  let total = 0;
  for (const c of chunks) { offsets.push(total); total += c.length; }
  const count = g.positions.length / 3;
  const min = [0, 1, 2].map((a) => Math.min(...g.positions.filter((_, i) => i % 3 === a)));
  const max = [0, 1, 2].map((a) => Math.max(...g.positions.filter((_, i) => i % 3 === a)));
  const json = {
    asset: { version: "2.0", generator: "rive3d make-primitives" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0 }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, mode: 4 }] }],
    buffers: [{ byteLength: total }],
    bufferViews: [
      { buffer: 0, byteOffset: offsets[0], byteLength: pos.length, target: 34962 },
      { buffer: 0, byteOffset: offsets[1], byteLength: nrm.length, target: 34962 },
      { buffer: 0, byteOffset: offsets[2], byteLength: uv.length, target: 34962 },
      { buffer: 0, byteOffset: offsets[3], byteLength: idx.length, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count, type: "VEC3", min, max },
      { bufferView: 1, componentType: 5126, count, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count, type: "VEC2" },
      { bufferView: 3, componentType: 5123, count: g.indices.length, type: "SCALAR" },
    ],
  };
  let jsonBytes = Buffer.from(JSON.stringify(json));
  if (jsonBytes.length % 4) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(4 - (jsonBytes.length % 4), 0x20)]);
  const bin = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonBytes.length + 8 + bin.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonBytes.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(bin.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, jsonBytes, binHeader, bin]);
}

const out = resolve(dirname(fileURLToPath(import.meta.url)), "../builtin/rive3d.core/models");
await mkdir(out, { recursive: true });
for (const [name, geometry] of Object.entries({ Cube: box(), Plane: plane(), Sphere: sphere(), Cylinder: cylinder() })) {
  await writeFile(join(out, `${name}.glb`), toGlb(name, geometry));
  console.log(`wrote ${name}.glb (${geometry.positions.length / 3} vertices)`);
}
