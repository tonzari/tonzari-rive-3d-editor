// The docked panels, for code outside them that needs one brought forward.
import type { DockviewApi } from "dockview-react";

let dock: DockviewApi | null = null;

export const setDock = (api: DockviewApi) => {
  dock = api;
};

/**
 * Shows a shader's source in a tab beside the scene view, which leaves Riv
 * Render in sight. `material` is the material it was opened from, if any.
 */
export function showShader(guid: string, title: string, material?: string): void {
  if (!dock) return;
  const id = `shader:${guid}`;
  const open = dock.getPanel(id);
  if (open) {
    if (material) open.api.updateParameters({ guid, material });
    open.api.setActive();
    return;
  }
  dock.addPanel({
    id, component: "shader", tabComponent: "closable", title, params: { guid, material },
    position: dock.getPanel("scene") ? { referencePanel: "scene" } : undefined,
  });
}

export const closePanel = (id: string) => dock?.getPanel(id)?.api.close();

/** Brings a panel to the front of its group, as clicking its tab does. */
export const showPanel = (id: string) => dock?.getPanel(id)?.api.setActive();
