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

The **Rive** panel, beside the Hierarchy, lists what the Rive file holds as of the last pull: artboards and their layouts, state machines with their states and listeners, animations, view models. It is read-only; selecting a row describes it in the Inspector, with links between the things that refer to each other.

The two sides meet in the view model, in two ways:

- **An action has causes and conditions.** A component's action, such as Load Scene's, is given what causes it in the Inspector, in rows that read as a sentence: *When* `btnPlay › isPressed turns true` *or* `Space is pressed`, *only if* `menuOpen is true`, *Load* `Playground`. A cause is a moment: input to the scene (a click, a key), a property made in Rive (a trigger firing, or a boolean turning true, including one of a nested view model such as a button component's), or a trigger the app around the riv fires. Any one of them runs the action. A condition is something that holds or does not at that moment: a boolean, a number or a string of the view model compared with a value, or a key being held. All of them have to hold. Logic beyond that belongs in a Rive state machine that fires one trigger.
- **A value follows a property.** Exposing a field (the radio button beside it) under a new name adds a property that the app, or UI made in Rive, sets. The list beside the name connects the field to a property made in Rive instead.

In the Rive panel, a property a scene uses carries a mark, and its page in the Inspector lists the entities on the other end.

Keep the `Rive` folder in source control. The compiler only touches its own parts of it: scripts under `Rive/rive3d/`, files starting with `r3d_`, and the view model properties the scenes add. A property made in Rive stays Rive's, also when a scene is connected to it. Those are generated, so change them in this editor; an edit made to them in Rive is replaced by the next push.
