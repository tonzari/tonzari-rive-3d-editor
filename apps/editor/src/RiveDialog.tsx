// The way to and from the Rive editor. The project is linked to a file in
// the user's Rive account: a push sends the scenes there, where UI,
// animation and state machines are made around them, and a pull brings that
// work back into the project's Rive folder, from where every preview and
// build includes it.
import { ArrowDownToLine, ArrowUpFromLine, CircleAlert, CircleCheck, ExternalLink, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Linked, Row, selectClass } from "@/BuildDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { type RiveStatus, type RiveSyncResult, api } from "@/lib/api";
import { logMessage, setProject, useEditor } from "@/store/editor";

type Action = "link" | "pull" | "push";

const RUNNING: Record<Action, string> = {
  link: "Making the Rive file…",
  pull: "Pulling from Rive…",
  push: "Pulling, then pushing to Rive…",
};
const DONE: Record<Action, string> = {
  link: "The project is linked to a new Rive file.",
  pull: "Pulled. What was made in Rive is now in the preview and in builds.",
  push: "Pushed. The Rive file has the scenes as they are saved.",
};
const FAILED: Record<Action, string> = {
  link: "Rive did not make the file.",
  pull: "The pull did not go through. Nothing in the project changed.",
  push: "The push did not go through. The Rive file is as it was.",
};

export function RiveDialog({ onClose }: { onClose: () => void }) {
  const dirty = useEditor((s) => s.dirty);
  const listed = useEditor((s) => s.project?.manifest.scenes.length ?? 0);
  const [status, setStatus] = useState<RiveStatus | null>(null);
  const [destination, setDestination] = useState<number | null>(null);
  const [running, setRunning] = useState<Action | null>(null);
  const [result, setResult] = useState<{ action: Action; result: RiveSyncResult } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await api.riveStatus());
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => void refresh(), [refresh]);

  // While signing in, follow what the CLI prints and notice when it is done.
  const signingIn = status?.login.running ?? false;
  useEffect(() => {
    if (!signingIn) return;
    const timer = setInterval(() => void refresh(), 1000);
    return () => clearInterval(timer);
  }, [signingIn, refresh]);

  const run = async (action: Action, call: () => Promise<RiveSyncResult>) => {
    setRunning(action);
    setError(null);
    setResult(null);
    try {
      const next = await call();
      setResult({ action, result: next });
      setStatus(next.status);
      // A pull can change the render size, which is the project's.
      setProject(next.project);
      if (next.ok) logMessage("info", DONE[action]);
      else logMessage("error", `${FAILED[action]}\n${next.log.join("\n")}`);
      for (const note of next.notes) logMessage("warning", note);
    } catch (e) {
      setError((e as Error).message);
    }
    setRunning(null);
  };

  const open = async () => {
    setError(null);
    try {
      window.open((await api.riveOpen()).url, "_blank", "noreferrer");
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const signIn = async () => {
    setError(null);
    try {
      await api.startLogin();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const linked = status?.linked ?? null;
  const projects = status?.projects ?? [];
  const chosen = destination ?? projects[0]?.id ?? null;
  const busy = running !== null;
  const ready = status?.signedIn === true && !busy;

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Rive editor</DialogTitle>
          <DialogDescription>
            Links the project to a file in your Rive account. Push sends the scenes there; make UI, animation and state machines
            around them in the Rive editor; pull brings that back, into previews and builds.
          </DialogDescription>
        </DialogHeader>

        <div className="text-xs">
          <Row label="Account">
            {!status ? "…" : status.signedIn ? status.account : (
              <span className="flex flex-wrap items-center gap-2">
                Not signed in to Rive
                {signingIn
                  ? <Button variant="ghost" size="xs" onClick={() => void api.cancelLogin().then(refresh)}>Cancel sign-in</Button>
                  : <Button variant="secondary" size="xs" onClick={() => void signIn()}>Sign in…</Button>}
              </span>
            )}
          </Row>
          {status && !status.signedIn && status.login.lines.length > 0 && (
            <pre className="mt-1 max-h-32 overflow-auto rounded-sm border bg-background/60 p-2 font-mono text-[11px] whitespace-pre-wrap select-text">
              {status.login.lines.map((line, i) => <div key={i}><Linked text={line} /></div>)}
              {signingIn && <div className="text-muted-foreground">Waiting for you to approve it in the browser…</div>}
            </pre>
          )}
          <Row label="Rive file">
            {!status ? "…" : linked ? (
              <span className="flex flex-wrap items-center gap-2">
                File {linked.fileId}
                <Button variant="secondary" size="xs" disabled={!status.signedIn} onClick={() => void open()}>
                  <ExternalLink /> Open in Rive
                </Button>
              </span>
            ) : !status.signedIn ? "Not linked yet. Sign in to make one." : projects.length === 0 ? "Not linked yet, and this Workspace has no project you can add a file to." : (
              <>
                <span className="flex flex-wrap items-center gap-2">
                  Not linked yet. Make one in
                  <select
                    aria-label="Rive project for the new file"
                    className={selectClass}
                    value={chosen ?? ""}
                    disabled={busy}
                    onChange={(event) => setDestination(Number(event.target.value))}
                  >
                    {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </span>
                <p className="pt-1 text-[11px] text-muted-foreground">
                  The file is named after this project and holds its build list, as saved.
                </p>
              </>
            )}
          </Row>
          <Row label="Folder">{status?.folder ?? "…"}</Row>
          <p className="pt-1 text-[11px] text-muted-foreground">
            The folder holds what is made in Rive, so keep it in source control with the rest of the project. The 3D scenes in it
            are generated: change them here, not in Rive, where an edit to them is replaced by the next push.
            {dirty && " Scenes are pushed as saved, so the open one goes without its unsaved changes."}
          </p>
        </div>

        <div aria-live="polite" className="text-xs">
          {running && (
            <p className="flex items-center gap-2 text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" /> {RUNNING[running]}
            </p>
          )}
          {error && <p className="text-destructive select-text">{error}</p>}
          {result && result.result.ok && (
            <div className="rounded-sm border bg-background/40 p-2">
              <p className="flex items-center gap-2">
                <CircleCheck className="size-3.5 shrink-0 text-emerald-400" /> {DONE[result.action]}
              </p>
              {result.result.notes.length > 0 && (
                <pre className="mt-1.5 max-h-28 overflow-auto font-mono text-[11px] whitespace-pre-wrap text-amber-300/90 select-text">{result.result.notes.join("\n")}</pre>
              )}
              <pre className="mt-1.5 max-h-24 overflow-auto font-mono text-[11px] whitespace-pre-wrap text-muted-foreground select-text">{result.result.log.join("\n")}</pre>
            </div>
          )}
          {result && !result.result.ok && (
            <div className="rounded-sm border border-destructive/40 bg-destructive/5 p-2">
              <p className="flex items-center gap-2">
                <CircleAlert className="size-3.5 shrink-0 text-destructive" /> {FAILED[result.action]}
              </p>
              <pre className="mt-1.5 max-h-40 overflow-auto font-mono text-[11px] whitespace-pre-wrap select-text">{result.result.log.join("\n")}</pre>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          {linked ? (
            <>
              <Button variant="secondary" disabled={!ready} onClick={() => void run("pull", api.rivePull)}>
                <ArrowDownToLine /> Pull from Rive
              </Button>
              <Button disabled={!ready || listed === 0} onClick={() => void run("push", api.rivePush)}>
                <ArrowUpFromLine /> Push to Rive
              </Button>
            </>
          ) : (
            <Button
              disabled={!ready || chosen === null || listed === 0}
              title={listed === 0 ? "Add a scene to the build list first, in Build .riv" : undefined}
              onClick={() => chosen !== null && void run("link", () => api.riveLink(chosen))}
            >
              Create Rive file
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
