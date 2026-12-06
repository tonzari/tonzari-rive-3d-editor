// Model import. A .glb is stored as it is; an .fbx is converted to .glb in
// the browser with three.js, since GLB is the one model format the scene
// view and the Rive runtime both read.
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { api } from "./api";
import type { ProjectPayload } from "./api";

export const MODEL_EXTENSIONS = [".fbx", ".glb"];
export const TEXTURE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"];
export const IMPORT_EXTENSIONS = [...MODEL_EXTENSIONS, ...TEXTURE_EXTENSIONS];

export async function importModel(file: File): Promise<{ guid: string; project: ProjectPayload; note?: string }> {
  const dot = file.name.lastIndexOf(".");
  const extension = file.name.slice(dot).toLowerCase();
  const base = file.name.slice(0, dot).replace(/[^\w .-]+/g, "_") || "model";
  const path = `models/${base}.glb`;
  const bytes = await file.arrayBuffer();

  // An image is stored as it is: Rive decodes it at run time.
  if (TEXTURE_EXTENSIONS.includes(extension)) {
    return api.createAsset(`textures/${base}${extension}`, bytes, { format: extension.slice(1), fileName: file.name }, true);
  }

  if (extension === ".glb") {
    return api.createAsset(path, bytes, { format: "glb", fileName: file.name }, true);
  }
  if (extension !== ".fbx") throw new Error(`${file.name}: only .fbx and .glb models and .png, .jpg and .webp images can be imported`);

  const group = new FBXLoader().parse(bytes, "");
  let meshes = 0;
  group.traverse((object) => {
    if ((object as { isMesh?: boolean }).isMesh) meshes++;
  });
  if (meshes === 0) throw new Error(`${file.name}: no meshes found in the file`);
  const glb = (await new GLTFExporter().parseAsync(group, {
    binary: true,
    animations: group.animations,
    onlyVisible: false,
  })) as ArrayBuffer;
  const result = await api.createAsset(path, glb, { format: "fbx", fileName: file.name }, true);
  return { ...result, note: `${meshes} mesh${meshes === 1 ? "" : "es"}, ${(glb.byteLength / 1024).toFixed(0)} KB as GLB` };
}
