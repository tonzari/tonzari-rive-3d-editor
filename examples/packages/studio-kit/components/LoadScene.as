import { Behaviour } from "rive3d";

// Loads another scene. `to` arrives as that scene's name. What causes
// `load` is chosen in the inspector, under When.
export class LoadScene extends Behaviour {
    to: string = "";

    load(): void {
        if (this.to != "") {
            this.emit("sceneLeft");
            this.scene.load(this.to);
        }
    }
}
