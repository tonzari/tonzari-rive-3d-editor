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

Open http://localhost:5173. It loads the demo project in `examples/demo-project`.


## New project

A project is a folder with a `rive3d.project.json` in it. Only the name is needed:

```sh
mkdir my-project
echo '{ "name": "My Project" }' > my-project/rive3d.project.json
```

Point the editor at it with an absolute path:

```sh
RIVE3D_PROJECT=/path/to/my-project pnpm dev
```

It opens empty. Make the first scene with **File → New scene**; assets are kept in the project's `Assets` folder, and builds go to its `Build` folder.
