// Starting a new project or opening another one. The server works on one
// project folder at a time, so either way the editor loads afresh.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { useEditor } from "@/store/editor";

/** Whether to go on and leave the open scene, asking first if it has changes to lose. */
export function mayLeaveProject(): boolean {
  return !useEditor.getState().dirty || window.confirm("The open scene has unsaved changes, which will be lost. Go on?");
}

/** Opens a project by its folder. The page reloads once the server has it. */
export async function openProject(dir: string): Promise<void> {
  await api.openProject(dir);
  window.location.reload();
}

/** A folder name for a project's name: "My Project" gives "my-project". */
const folderName = (name: string) => name.trim().toLowerCase().replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "");

export function ProjectDialog({ mode, onClose }: { mode: "new" | "open"; onClose: () => void }) {
  const [name, setName] = useState("");
  /** The folder as typed or chosen. Until then a new project's follows its name. */
  const [typed, setTyped] = useState<string | null>(null);
  /** Where a new project's folder goes: at first beside the open project's. */
  const [location, setLocation] = useState("");
  const [canChoose, setCanChoose] = useState(false);
  const [choosing, setChoosing] = useState(false);
  useEffect(() => {
    api.projects().then(({ current, canChoose }) => {
      setCanChoose(canChoose);
      setLocation((now) => now || current.replace(/[\\/][^\\/]*$/, ""));
    }, () => undefined);
  }, []);
  const suggested = mode === "new" && location ? `${location.replace(/\/$/, "")}/${folderName(name)}` : "";
  const dir = typed ?? suggested;
  const setDir = setTyped;
  const choose = async () => {
    setChoosing(true);
    try {
      const { dir: chosen } = await api.chooseFolder(mode);
      if (chosen && mode === "open") setTyped(chosen);
      else if (chosen) {
        // The folder chosen is where the project's own folder goes, named after it.
        setLocation(chosen);
        setTyped(null);
      }
    } catch (e) {
      setError((e as Error).message);
    }
    setChoosing(false);
  };
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = dir.trim() !== "" && (mode === "open" || name.trim() !== "") && !busy;
  const submit = async () => {
    if (!ready || !mayLeaveProject()) return;
    setBusy(true);
    try {
      if (mode === "new") {
        await api.createProject(dir.trim(), name.trim());
        window.location.reload();
      } else {
        await openProject(dir.trim());
      }
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{mode === "new" ? "New project" : "Open a project"}</DialogTitle>
          <DialogDescription>
            {mode === "new"
              ? "Give the project a name. Its folder is made beside the open project unless you choose or type another, and starts with one scene."
              : "Give the folder of the project: the one with rive3d.project.json in it."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {mode === "new" && <Input autoFocus placeholder="Name, e.g. My Project" value={name} onChange={(e) => setName(e.target.value)} />}
          <div className="flex gap-2">
            <Input
              autoFocus={mode === "open"}
              placeholder="Folder, e.g. ~/Projects/my-project"
              value={dir}
              onChange={(e) => setDir(e.target.value)}
              spellCheck={false}
            />
            {canChoose && (
              <Button type="button" variant="secondary" disabled={choosing} onClick={() => void choose()}>
                {choosing ? "Choosing…" : mode === "new" ? "Location…" : "Browse…"}
              </Button>
            )}
          </div>
          {error && <p className="text-xs text-destructive select-text">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!ready}>{mode === "new" ? "Create project" : "Open project"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
