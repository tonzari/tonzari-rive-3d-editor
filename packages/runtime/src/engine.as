// rive3d engine API: what a component script sees. A script imports it as
//
//     import { Behaviour } from "rive3d";
//
// and exports one class extending `Behaviour`, with a field for each of the
// component's props.
import { Mat4 } from "rive/mat4";

const DEG: f32 = 0.017453292;

/// Key codes for `Input.isDown` and `Behaviour.onKey`.
export namespace Key {
    export const space: i32 = 32;
    export const a: i32 = 65;
    export const d: i32 = 68;
    export const e: i32 = 69;
    export const q: i32 = 81;
    export const s: i32 = 83;
    export const w: i32 = 87;
    export const escape: i32 = 256;
    export const enter: i32 = 257;
    export const right: i32 = 262;
    export const left: i32 = 263;
    export const down: i32 = 264;
    export const up: i32 = 265;
}

/// The optics of the camera the riv is seen through. A script changes the
/// view by writing these; they are read every frame.
export class Camera {
    /// In mm, on a full-frame sensor: 24 is wide, 85 is long.
    focalLength: f32 = 35;
    /// The f-number. The lower it is, the more what is out of focus blurs.
    aperture: f32 = 2.8;
    /// How far from the camera things are sharp, in scene units, taken as
    /// metres.
    focusDistance: f32 = 5;
    /// False draws everything sharp, whatever the aperture.
    depthOfField: bool = true;
    near: f32 = 0.1;
    far: f32 = 200;
}

/// One object of the scene. Move it by writing its position, rotation
/// (degrees, applied in XYZ order) and scale; `world` is recomputed from
/// them and the parent's every frame, after every behaviour has updated.
export class Entity {
    name: string = "";
    tags: Array<string> = [];
    parent: Entity? = null;
    x: f32 = 0;
    y: f32 = 0;
    z: f32 = 0;
    rotationX: f32 = 0;
    rotationY: f32 = 0;
    rotationZ: f32 = 0;
    scaleX: f32 = 1;
    scaleY: f32 = 1;
    scaleZ: f32 = 1;
    /// A hidden entity, and everything under it, is not drawn and gives no light.
    visible: bool = true;
    /// Set on the entity the riv is seen from, and null on every other.
    camera: Camera? = null;
    world: Mat4 = Mat4.identity();
    /// False when this entity or one above it is not visible.
    shown: bool = true;

    hasTag(tag: string): bool {
        return this.tags.indexOf(tag) >= 0;
    }

    /// Turns the entity so its forward (-Z) axis points at a position given
    /// in its parent's space, keeping +Y up. Cameras and directional lights
    /// look along forward.
    lookAt(tx: f32, ty: f32, tz: f32): void {
        let zx = this.x - tx, zy = this.y - ty, zz = this.z - tz;
        let zl = Mathf.sqrt(zx * zx + zy * zy + zz * zz);
        if (zl < 0.000001) {
            return;
        }
        zx /= zl; zy /= zl; zz /= zl;
        // right = up x back
        let xx = zz, xz = -zx;
        let xl = Mathf.sqrt(xx * xx + xz * xz);
        if (xl < 0.000001) {
            // Looking straight up or down: any right axis will do.
            xx = 1; xz = 0; xl = 1;
        }
        xx /= xl; xz /= xl;
        // up = back x right; only its x component is needed below.
        let yx = zy * xz;
        this.rotationY = Mathf.asin(Mathf.max(-1, Mathf.min(1, zx))) / DEG;
        this.rotationX = Mathf.atan2(-zy, zz) / DEG;
        this.rotationZ = Mathf.atan2(-yx, xx) / DEG;
    }

    updateWorld(): void {
        let local = Mat4.fromTranslation(this.x, this.y, this.z)
            * Mat4.fromRotationX(this.rotationX * DEG)
            * Mat4.fromRotationY(this.rotationY * DEG)
            * Mat4.fromRotationZ(this.rotationZ * DEG)
            * Mat4.fromScale(this.scaleX, this.scaleY, this.scaleZ);
        let parent = this.parent;
        if (parent != null) {
            this.world = parent.world * local;
            this.shown = this.visible && parent.shown;
        } else {
            this.world = local;
            this.shown = this.visible;
        }
    }
}

/// The pointer and keyboard as they stand this frame.
export class Input {
    /// Pointer position in riv pixels, from the top left.
    pointerX: f32 = 0;
    pointerY: f32 = 0;
    /// How far the pointer moved since the last frame.
    pointerDeltaX: f32 = 0;
    pointerDeltaY: f32 = 0;
    pointerDown: bool = false;
    held: Array<i32> = [];

    /// True while the key with this code is held; see `Key`.
    isDown(key: i32): bool {
        return this.held.indexOf(key) >= 0;
    }
}

/// A field of a behaviour that follows a property of the riv's view model.
/// The compiler writes these for exposed fields; scripts do not use them.
export class Binding {
    attach(): void {}
    detach(): void {}
}

export class Scene {
    /// The scene's name in the project.
    name: string = "";
    /// Parents come before their children.
    entities: Array<Entity> = [];
    input: Input = new Input();
    /// Seconds since the scene started.
    time: f32 = 0;
    /// Size of the riv in pixels.
    width: f32 = 0;
    height: f32 = 0;

    /// True when the app around the riv has its view model bound, so exposed
    /// fields follow it and events reach it.
    hosted: bool = false;
    /// The scene `load` asked for, until the frame ends and it is loaded.
    pending: string = "";
    /// Events emitted this frame, for the runtime to pass to the host.
    events: Array<string> = [];
    bindings: Array<Binding> = [];

    /// Leaves this scene for another of the riv, by name, once this frame's
    /// updates are done. Everything in this scene goes; the other starts
    /// from its beginning. A name the riv has no scene for is logged and
    /// ignored.
    load(name: string): void {
        this.pending = name;
    }

    /// The first entity with this tag, or null.
    findWithTag(tag: string): Entity? {
        let entities = this.entities;
        for (let i = 0; i < entities.length; i++) {
            if (entities[i].hasTag(tag)) {
                return entities[i];
            }
        }
        return null;
    }

    /// Every entity with this tag, in scene order.
    findAllWithTag(tag: string): Array<Entity> {
        let out = new Array<Entity>();
        let entities = this.entities;
        for (let i = 0; i < entities.length; i++) {
            if (entities[i].hasTag(tag)) {
                out.push(entities[i]);
            }
        }
        return out;
    }

    /// The first entity with this name, or null.
    find(name: string): Entity? {
        let entities = this.entities;
        for (let i = 0; i < entities.length; i++) {
            if (entities[i].name == name) {
                return entities[i];
            }
        }
        return null;
    }
}

/// The base of every component script. Override what you need.
export class Behaviour {
    /// The entity this component is on. Set before `start`.
    entity: Entity = new Entity();
    scene: Scene = new Scene();

    /// Tells the app around the riv that something happened, by firing the
    /// trigger property of that name. The name must be one of the `events`
    /// in the component's definition.
    emit(event: string): void {
        this.scene.events.push(event);
    }

    /// Called once, after the whole scene has loaded.
    start(): void {}

    /// Called every frame with the seconds since the last one.
    update(dt: f32): void {}

    onPointerDown(x: f32, y: f32): void {}
    onPointerMove(x: f32, y: f32): void {}
    onPointerUp(x: f32, y: f32): void {}

    /// A key went down (`down` true) or up. See `Key` for codes.
    onKey(key: i32, down: bool): void {}
}
