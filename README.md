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

Open http://localhost:5173. The first time, it loads the demo project in `examples/demo-project`.


## Projects

A project is a folder with a `rive3d.project.json` in it.

- **File → New project…** makes one: give it a name and a folder, and it starts with one scene holding a camera and a light.
- **File → Open project…** opens one by its folder, and **File → Open recent** lists the ones opened lately.

The editor starts in the project it was last in, and the first time in the demo project. To start in a given one:

```sh
RIVE3D_PROJECT=/path/to/my-project pnpm dev
```

Assets are kept in the project's `Assets` folder, and builds go to its `Build` folder.
