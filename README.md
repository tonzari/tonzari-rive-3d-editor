# Tonzari's Rive 3D Editor

A browser-based 3D scene editor that compiles a scene to a `.riv` file.

**This is a vibe-coded experimental personal project**, and is still very much a work in progress.

![The editor with the demo project open](docs/screenshot.png)


## Run

Needs Node 24+, pnpm and the `rive` CLI on your `PATH`.

```sh
pnpm install
pnpm dev
```

Open http://localhost:5310. Projects are kept in `~/Projects/rive-3d-projects` unless you choose another folder (set `RIVE3D_PROJECTS` to change the default). The first time, a starter project is made there.


## Working with the Rive editor

A project can be linked to a file in your Rive account, to make UI, animation and state machines around the 3D scenes in the Rive editor. File, Rive editor… does it:

- **Create Rive file** compiles the saved scenes into the project's `Rive` folder and pushes it as a new file.
- **Open in Rive** opens that file in the Rive editor.
- **Pull from Rive** brings what was made there back into the `Rive` folder. Previews and builds include it from then on.
- **Push to Rive** pulls first, then sends the scenes as they are saved.

Keep the `Rive` folder in source control. The compiler only touches its own parts of it: scripts under `Rive/rive3d/`, files starting with `r3d_`, and the view model properties the scenes expose. Those are generated, so change them in this editor; an edit made to them in Rive is replaced by the next push.
