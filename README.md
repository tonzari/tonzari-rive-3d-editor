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


## Materials and shaders

A material has a colour, a texture and a shader, and is edited in the Inspector on the Mesh Renderer that uses it. One that comes from a package is read-only: **Make editable** copies it into the project and gives the renderer the copy.

A surface shader is a `.wgsl` file with one function, `fn shade(s: Surface) -> vec3<f32>`. Double-click one in the Project panel, or use the code button beside a material's shader, to open its code in a tab; ⌘S saves it and rebuilds Riv Render, and what the build says about it is underlined in the code. Assets, New shader… starts one. A shader from a package opens read-only, with **Copy to project**.

A shader declares what its materials can set in comments, and reads each as `material.<name>`:

```wgsl
// @property cellSize: f32 = 1.0 range(0.1, 10)
// @property tint: color = #ffffff
// @property striped: bool = false
// @property offset: vec2 = (0, 0)
fn shade(s: Surface) -> vec3<f32> {
    return s.color * material.tint * lighting(s);
}
```

The types are `f32` (a slider when it has a range), `bool` (0 or 1 in the shader), `vec2`, `vec3`, `vec4` and `color` (picked in sRGB, linear in the shader). Each shows in the Inspector under the material's shader, and a material stores only the values that differ from the shader's defaults. The Scene view draws every material as a plain lit surface; Riv Render shows the shader.

## Cameras and depth of field

A camera has a focal length and an aperture, its own or its lens asset's, and a focus distance. What is at the focus distance is sharp; what is nearer or farther blurs as it would through that lens on a full-frame sensor, taking one unit of the scene as a metre. A lower aperture, a longer focal length and a nearer focus all blur more: an 85 mm at f/1.8 focused at 3 m leaves little else sharp, a 24 mm at f/8 nearly everything.

The Scene view draws everything sharp, and shows what is in focus as a frame in front of the camera; Riv Render shows the blur. **Depth of field** on the camera turns it off, which also saves the riv the passes that draw it. A script sets `camera.focusDistance`, and a Camera Control lets the app around the riv set it.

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
