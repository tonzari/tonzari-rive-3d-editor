// The docked panels, for code outside them that needs one brought forward.
import type { DockviewApi } from "dockview-react";

let dock: DockviewApi | null = null;

export const setDock = (api: DockviewApi) => {
  dock = api;
};

/** Brings a panel to the front of its group, as clicking its tab does. */
export const showPanel = (id: string) => dock?.getPanel(id)?.api.setActive();
