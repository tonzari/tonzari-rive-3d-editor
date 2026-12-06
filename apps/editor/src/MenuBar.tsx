// The menu bar at the left of the toolbar. It holds what there is a use for
// so far, not a full set of menus.
import { Menubar } from "@base-ui/react/menubar";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { api } from "@/lib/api";
import { createAsset, importFiles } from "@/lib/create";
import { IMPORT_EXTENSIONS } from "@/lib/importModel";
import { ProjectDialog, mayLeaveProject, openProject } from "@/ProjectDialog";
import { logMessage, redo, saveScene, undo, useEditor } from "@/store/editor";

function Menu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="h-6 cursor-default rounded-sm px-2 outline-none hover:bg-accent/60 focus-visible:bg-accent/60 data-popup-open:bg-accent">
        {label}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-auto min-w-52" sideOffset={6}>{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

export function MenuBar({ onBuild, onRive }: { onBuild: () => void; onRive: () => void }) {
  const dirty = useEditor((s) => s.dirty);
  const importing = useEditor((s) => s.importing);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const fileInput = useRef<HTMLInputElement>(null);
  const [projectDialog, setProjectDialog] = useState<"new" | "open" | null>(null);
  // The other projects opened lately. A change of project reloads the page, so once is enough.
  const [recent, setRecent] = useState<Array<{ dir: string; name: string }>>([]);
  useEffect(() => {
    api.projects().then(({ current, recent }) => setRecent(recent.filter((p) => p.dir !== current)), () => undefined);
  }, []);
  const openRecent = (dir: string) => {
    if (mayLeaveProject()) openProject(dir).catch((error: Error) => logMessage("error", error.message));
  };
  return (
    <>
      <Menubar className="flex items-center">
        <Menu label="File">
          <DropdownMenuItem onClick={() => setProjectDialog("new")}>New project…</DropdownMenuItem>
          <DropdownMenuItem onClick={() => setProjectDialog("open")}>Open project…</DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger disabled={recent.length === 0}>Open recent</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {recent.map((p) => (
                <DropdownMenuItem key={p.dir} title={p.dir} onClick={() => openRecent(p.dir)}>{p.name}</DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => void createAsset("scene")}>New scene…</DropdownMenuItem>
          <DropdownMenuItem disabled={!dirty} onClick={() => void saveScene()}>
            Save <DropdownMenuShortcut>⌘S</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={onBuild}>Build .riv…</DropdownMenuItem>
          <DropdownMenuItem onClick={() => window.open(api.buildTestUrl(), "_blank", "noreferrer")}>Open test page</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={onRive}>Rive editor…</DropdownMenuItem>
        </Menu>
        <Menu label="Edit">
          <DropdownMenuItem disabled={!canUndo} onClick={undo}>
            Undo <DropdownMenuShortcut>⌘Z</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!canRedo} onClick={redo}>
            Redo <DropdownMenuShortcut>⇧⌘Z</DropdownMenuShortcut>
          </DropdownMenuItem>
        </Menu>
        <Menu label="Assets">
          <DropdownMenuItem onClick={() => void createAsset("material")}>New material…</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void createAsset("shader")}>New shader…</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void createAsset("lens")}>New lens…</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={importing} onClick={() => fileInput.current?.click()}>
            {importing ? "Importing…" : "Import…"}
          </DropdownMenuItem>
        </Menu>
      </Menubar>
      {projectDialog && <ProjectDialog mode={projectDialog} onClose={() => setProjectDialog(null)} />}
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        accept={IMPORT_EXTENSIONS.join(",")}
        onChange={(event) => {
          if (event.target.files) void importFiles([...event.target.files]);
          event.target.value = "";
        }}
      />
    </>
  );
}
