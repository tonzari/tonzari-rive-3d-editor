// Making new assets in the project's own folder and importing files into
// it, for the menu bar and for files dropped on the project panel.
import { DEFAULT_LENS } from "@rive3d/core";
import { applyAsset, browsePackage, logMessage, setProject, useEditor } from "@/store/editor";
import { api } from "./api";
import { importModel } from "./importModel";

export type NewAssetKind = "scene" | "material" | "shader" | "lens";

const NEW_SHADER = `// A surface shader: shade() returns the colour of one point of a surface.
// A @property line adds a value that materials set in the Inspector.
//
// @property tint: color = #ffffff
// @property brightness: f32 = 1.0 range(0, 2)
fn shade(s: Surface) -> vec3<f32> {
    return s.color * material.tint * material.brightness * lighting(s);
}
`;

/** Asks for a name, writes the file and, for a scene or a shader, opens it. */
export async function createAsset(kind: NewAssetKind): Promise<void> {
  const name = window.prompt(`Name of the new ${kind}`);
  if (!name?.trim()) return;
  const safe = name.trim().replace(/[^\w .-]+/g, "_");
  try {
    const result = kind === "scene"
      ? await api.createAsset(`scenes/${safe}.scene.json`, JSON.stringify({ version: 1, entities: [] }))
      : kind === "material"
        ? await api.createAsset(`materials/${safe}.material.json`, JSON.stringify({ version: 1, shader: null, color: [0.8, 0.8, 0.8] }))
        : kind === "shader"
          ? await api.createAsset(`shaders/${safe}.wgsl`, NEW_SHADER)
          : await api.createAsset(`lenses/${safe}.lens.json`, JSON.stringify(DEFAULT_LENS));
    setProject(result.project);
    browsePackage("project");
    if (kind === "scene" || kind === "shader") await applyAsset(result.guid);
  } catch (error) {
    logMessage("error", (error as Error).message);
  }
}

export async function importFiles(files: Iterable<File>): Promise<void> {
  useEditor.setState({ importing: true });
  for (const file of files) {
    try {
      const result = await importModel(file);
      setProject(result.project);
      logMessage("info", `Imported ${file.name}${result.note ? `: ${result.note}` : ""}`);
    } catch (error) {
      logMessage("error", `Import failed: ${(error as Error).message}`);
    }
  }
  useEditor.setState({ importing: false });
  browsePackage("project");
}
