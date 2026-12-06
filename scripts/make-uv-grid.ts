// Writes the Studio Kit's UV grid texture: an 8x8 grid with a marked corner,
// so a mapping that is flipped or rotated is obvious. Run with
// `node scripts/make-uv-grid.ts`.
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const size = 256;
const rows: Buffer[] = [];
for (let y = 0; y < size; y++) {
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) {
    const cell = (Math.floor(x / 32) + Math.floor(y / 32)) % 2;
    const line = x % 32 === 0 || y % 32 === 0;
    let rgb = cell ? [232, 226, 214] : [196, 188, 172];
    if (line) rgb = [90, 86, 80];
    // Top-left cell red, top-right green, bottom-left blue.
    if (x < 32 && y < 32) rgb = [220, 60, 50];
    else if (x >= size - 32 && y < 32) rgb = [60, 180, 80];
    else if (x < 32 && y >= size - 32) rgb = [60, 100, 220];
    row.set(rgb, 1 + x * 3);
  }
  rows.push(row);
}
const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
};
const header = Buffer.alloc(13);
header.writeUInt32BE(size, 0);
header.writeUInt32BE(size, 4);
header.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0)),
]);
const out = resolve(dirname(fileURLToPath(import.meta.url)), "../examples/packages/studio-kit/textures/UV Grid.png");
writeFileSync(out, png);
console.log(`wrote ${out} (${png.length} bytes)`);
