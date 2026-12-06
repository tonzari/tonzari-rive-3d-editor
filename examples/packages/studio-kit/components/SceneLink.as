import { Behaviour, Key } from "rive3d";

// Leaves for another scene. `to` arrives as that scene's name. Expose
// `go` in the inspector and the app around the riv can call it too.
export class SceneLink extends Behaviour {
    to: string = "";
    on: string = "click";

    go(): void {
        if (this.to != "") {
            this.emit("sceneLeft");
            this.scene.load(this.to);
        }
    }

    override onPointerDown(x: f32, y: f32): void {
        if (this.on == "click") {
            this.go();
        }
    }

    override onKey(key: i32, down: bool): void {
        if (down && ((this.on == "space" && key == Key.space) || (this.on == "enter" && key == Key.enter))) {
            this.go();
        }
    }
}
