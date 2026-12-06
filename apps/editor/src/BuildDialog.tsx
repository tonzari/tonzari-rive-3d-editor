// Building a .riv: the project, which is every scene of its build list in
// one file, or the open scene alone. The local check needs nothing; the
// file itself is compiled and signed by Rive, so it needs a Rive account,
// which can be signed in to from here.
import { ArrowDown, ArrowUp, CircleAlert, CircleCheck, Download, FlaskConical, FolderOpen, LoaderCircle, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { type BuildResult, type BuildStatus, api } from "@/lib/api";
import { assetsOfType, buildList, logMessage, setBuildList, useEditor } from "@/store/editor";

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** Text with its web addresses made into links, for what `rive login` prints. */
export function Linked({ text }: { text: string }) {
  return (
    <>
      {text.split(/(https:\/\/[^\s]+)/).map((part, i) => (part.startsWith("https://")
        ? <a key={i} href={part} target="_blank" rel="noreferrer" className="text-primary underline">{part}</a>
        : part))}
    </>
  );
}

export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-3 py-1">
      <span className="w-20 shrink-0 text-muted-foreground">{label}</span>
      <div className="min-w-0 flex-1 select-text break-words">{children}</div>
    </div>
  );
}

export const selectClass = "h-6 max-w-full cursor-pointer rounded-sm border border-input bg-background px-1.5 text-xs outline-none focus-visible:border-primary";

/** The scenes a build of the project ships, to put in order, add to and take from. */
function BuildList({ disabled }: { disabled: boolean }) {
  // Read through the project so the list follows a change to it.
  useEditor((s) => s.project);
  const assetIndex = useEditor((s) => s.assetIndex);
  const list = buildList();
  const others = assetsOfType("scene").filter((a) => !list.includes(a.guid));
  const move = (from: number, to: number) => {
    const next = [...list];
    next.splice(to, 0, ...next.splice(from, 1));
    void setBuildList(next);
  };
  return (
    <div>
      {list.length === 0 && <p className="pb-1 text-muted-foreground">No scenes yet. Add the one the file should start in.</p>}
      <ol className="space-y-0.5">
        {list.map((guid, i) => (
          <li key={guid} className="flex items-center gap-1">
            <span className="w-4 text-right text-muted-foreground tabular-nums">{i + 1}</span>
            <span className="min-w-0 flex-1 truncate">{assetIndex.get(guid)?.name}{i === 0 && <span className="text-muted-foreground"> · starts here</span>}</span>
            <Button variant="ghost" size="icon-xs" aria-label="Move up" disabled={disabled || i === 0} onClick={() => move(i, i - 1)}><ArrowUp /></Button>
            <Button variant="ghost" size="icon-xs" aria-label="Move down" disabled={disabled || i === list.length - 1} onClick={() => move(i, i + 1)}><ArrowDown /></Button>
            <Button variant="ghost" size="icon-xs" aria-label="Remove from the build" disabled={disabled} onClick={() => void setBuildList(list.filter((g) => g !== guid))}><X /></Button>
          </li>
        ))}
      </ol>
      {others.length > 0 && (
        <select
          aria-label="Add a scene to the build"
          className={`${selectClass} mt-1`}
          value=""
          disabled={disabled}
          onChange={(event) => event.target.value && void setBuildList([...list, event.target.value])}
        >
          <option value="">Add a scene…</option>
          {others.map((a) => <option key={a.guid} value={a.guid}>{a.name}</option>)}
        </select>
      )}
    </div>
  );
}

export function BuildDialog({ onClose }: { onClose: () => void }) {
  const sceneGuid = useEditor((s) => s.sceneGuid);
  const sceneName = useEditor((s) => (sceneGuid ? s.assetIndex.get(sceneGuid)?.name : undefined) ?? "Scene");
  // A prefab open for editing is not something to build alone.
  const openIsScene = useEditor((s) => s.docType === "scene" && s.sceneGuid !== null);
  const listed = useEditor((s) => s.project?.manifest.scenes.length ?? 0);
  const [whole, setWhole] = useState(() => !openIsScene || (sceneGuid !== null && buildList().includes(sceneGuid)));
  const dirty = useEditor((s) => s.dirty);
  const [status, setStatus] = useState<BuildStatus | null>(null);
  const [running, setRunning] = useState<"check" | "build" | null>(null);
  const [result, setResult] = useState<BuildResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await api.buildStatus(sceneGuid, whole));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [sceneGuid, whole]);

  useEffect(() => void refresh(), [refresh]);

  // While signing in, follow what the CLI prints and notice when it is done.
  const signingIn = status?.login.running ?? false;
  useEffect(() => {
    if (!signingIn) return;
    const timer = setInterval(() => void refresh(), 1000);
    return () => clearInterval(timer);
  }, [signingIn, refresh]);

  const run = async (check: boolean) => {
    // A prefab's entities are not a scene to send along.
    const scene = openIsScene ? useEditor.getState().scene : null;
    setRunning(check ? "check" : "build");
    setError(null);
    setResult(null);
    try {
      const next = await api.build(openIsScene ? sceneGuid : null, scene, check, whole);
      setResult(next);
      if (next.ok && next.stage === "publish") logMessage("info", `Built ${next.fileName} (${size(next.bytes ?? 0)}) into ${next.outputDir}`);
      else if (!next.ok) logMessage("error", `Build failed:\n${next.log.join("\n")}`);
    } catch (e) {
      setError((e as Error).message);
    }
    setRunning(null);
    void refresh();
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

  const workspaces = status?.workspaces ?? [];
  const writable = workspaces.filter((w) => w.writable);
  // With one to publish from, Rive uses it without being told.
  const workspace = workspaces.find((w) => w.current) ?? (writable.length === 1 ? writable[0] : undefined);
  const chooseWorkspace = async (id: number) => {
    setError(null);
    try {
      const next = await api.setWorkspace(id);
      setStatus((s) => (s ? { ...s, workspaces: next.workspaces } : s));
      if (result?.stage === "workspace") setResult(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const ready = status?.signedIn === true && workspace !== undefined;

  const built = result?.ok && result.stage === "publish";
  const notes = result ? [...result.warnings, ...(result.ok ? result.log : [])] : [];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Build .riv</DialogTitle>
          <DialogDescription>
            Writes one .riv file. Rive compiles and signs its scripts, so the build needs a Rive account; checking it does not.
          </DialogDescription>
        </DialogHeader>

        <div className="text-xs">
          <Row label="Build">
            <select
              aria-label="What to build"
              className={selectClass}
              value={whole ? "project" : "scene"}
              disabled={running !== null}
              onChange={(event) => {
                setWhole(event.target.value === "project");
                setResult(null);
              }}
            >
              <option value="project">The project: every scene below, in one file</option>
              {openIsScene && <option value="scene">Only {sceneName}</option>}
            </select>
            {dirty && openIsScene && <p className="pt-1 text-[11px] text-muted-foreground">{sceneName} is built as it is now, with its unsaved changes.</p>}
          </Row>
          {whole && (
            <Row label="Scenes">
              <BuildList disabled={running !== null} />
              {listed > 1 && (
                <p className="pt-1 text-[11px] text-muted-foreground">
                  A script moves between them with <code>scene.load("Name")</code>; the app does by setting the <code>scene</code> property.
                </p>
              )}
            </Row>
          )}
          <Row label="File">{status?.fileName ?? "…"}</Row>
          <Row label="Folder">{status?.outputDir ?? "…"}</Row>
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
          {status?.signedIn && (
            <Row label="Workspace">
              {writable.length === 0 ? "None you can publish from. Create one with `rive workspace create <name>`." : (
                <>
                  <select
                    aria-label="Workspace"
                    className="h-6 max-w-full cursor-pointer rounded-sm border border-input bg-background px-1.5 text-xs outline-none focus-visible:border-primary"
                    value={workspace?.id ?? ""}
                    disabled={running !== null}
                    onChange={(event) => void chooseWorkspace(Number(event.target.value))}
                  >
                    {!workspace && <option value="" disabled>Choose a Workspace…</option>}
                    {workspaces.map((w) => (
                      <option key={w.id} value={w.id} disabled={!w.writable}>{w.name}{!w.writable ? " (view only)" : ""}</option>
                    ))}
                  </select>
                  <p className="pt-1 text-[11px] text-muted-foreground">
                    The build counts against this Workspace, and its plan decides whether the file carries Rive's splash screen. The choice applies to the Rive CLI on this computer, not just this project.
                  </p>
                </>
              )}
            </Row>
          )}
          {status && !status.signedIn && status.login.lines.length > 0 && (
            <pre className="mt-1 max-h-32 overflow-auto rounded-sm border bg-background/60 p-2 font-mono text-[11px] whitespace-pre-wrap select-text">
              {status.login.lines.map((line, i) => <div key={i}><Linked text={line} /></div>)}
              {signingIn && <div className="text-muted-foreground">Waiting for you to approve it in the browser…</div>}
            </pre>
          )}
        </div>

        <div aria-live="polite" className="text-xs">
          {running && (
            <p className="flex items-center gap-2 text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" />
              {running === "check" ? "Checking…" : "Building and signing…"}
            </p>
          )}
          {error && <p className="text-destructive select-text">{error}</p>}
          {result && result.ok && (
            <div className="rounded-sm border bg-background/40 p-2">
              <p className="flex items-center gap-2">
                <CircleCheck className="size-3.5 shrink-0 text-emerald-400" />
                {built
                  ? <span className="select-text">Built {result.fileName}, {size(result.bytes ?? 0)}, in {(result.ms / 1000).toFixed(1)} s</span>
                  : <span>The scene builds and runs. Unsigned it is {size(result.bytes ?? 0)}; nothing was written.</span>}
              </p>
              {notes.length > 0 && <pre className="mt-1.5 max-h-28 overflow-auto font-mono text-[11px] whitespace-pre-wrap text-amber-300/90 select-text">{notes.join("\n")}</pre>}
              {result.properties && result.properties.length > 0 && (
                <div className="mt-2 text-[11px]">
                  <p className="text-muted-foreground">What the app around it can reach, as properties of the file's view model:</p>
                  <ul className="mt-0.5 max-h-24 overflow-auto font-mono select-text">
                    {result.properties.map((p) => (
                      <li key={p.name}>
                        {p.name} <span className="text-muted-foreground">
                          {p.kind}{p.direction === "out" ? ", fired by the scene" : p.direction === "both" ? ", the current scene; set it to change scene" : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {built && (
                <div className="mt-2 flex gap-1.5">
                  <Button variant="secondary" size="xs" onClick={() => void api.revealBuild(result.fileName).catch((e) => setError((e as Error).message))}>
                    <FolderOpen /> Show in folder
                  </Button>
                  <Button variant="secondary" size="xs" render={<a href={api.buildFileUrl(result.fileName)} download={result.fileName} />}>
                    <Download /> Download
                  </Button>
                  <Button variant="secondary" size="xs" render={<a href={api.buildTestUrl(result.fileName)} target="_blank" rel="noreferrer" />}>
                    <FlaskConical /> Test in a web page
                  </Button>
                </div>
              )}
              {built && result.pageName && (
                <p className="mt-2 text-[11px] text-muted-foreground select-text">
                  The test page plays the file in a container you can resize and lists everything an app can set or hear.{" "}
                  <a href={api.buildPageUrl(result.pageName)} target="_blank" rel="noreferrer" className="underline">{result.pageName}</a> beside
                  the file is a minimal page to copy from. A web page must use
                  @rive-app/webgl2 with <code>enableGPUCanvas: true</code>, or only the background shows.
                </p>
              )}
            </div>
          )}
          {result && !result.ok && (
            <div className="rounded-sm border border-destructive/40 bg-destructive/5 p-2">
              <p className="flex items-center gap-2">
                <CircleAlert className="size-3.5 shrink-0 text-destructive" />
                {result.stage === "check" && "The scene does not build."}
                {result.stage === "account" && "Sign in to Rive to build the file. The scene itself builds and runs."}
                {result.stage === "workspace" && "Choose the Workspace this build counts against, above. The scene itself builds and runs."}
                {result.stage === "publish" && "Rive did not build the file. Nothing was written."}
              </p>
              {result.stage !== "account" && result.stage !== "workspace" && <pre className="mt-1.5 max-h-40 overflow-auto font-mono text-[11px] whitespace-pre-wrap select-text">{result.log.join("\n")}</pre>}
            </div>
          )}
          {!result && !running && status && status.files.length > 0 && (
            <div className="text-muted-foreground">
              <p className="pb-0.5">Built before</p>
              {status.files.slice(0, 4).map((file) => (
                <div key={file.name} className="flex items-center gap-2 py-0.5">
                  <a href={api.buildFileUrl(file.name)} download={file.name} className="text-foreground underline">{file.name}</a>
                  <a href={api.buildTestUrl(file.name)} target="_blank" rel="noreferrer" className="text-foreground underline">Test</a>
                  <span>{size(file.bytes)}</span>
                  <span>{new Date(file.modified).toLocaleString()}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          <Button variant="secondary" disabled={running !== null || (whole && listed === 0)} onClick={() => void run(true)}>Check</Button>
          <Button
            disabled={running !== null || !ready || (whole && listed === 0)}
            title={!status || ready ? undefined : status.signedIn ? "Choose a Workspace first" : "Sign in to Rive first"}
            onClick={() => void run(false)}
          >
            Build
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
