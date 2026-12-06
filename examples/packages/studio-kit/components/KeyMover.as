import { Behaviour, Key } from "rive3d";

export class KeyMover extends Behaviour {
    speed: f32 = 3;

    override update(dt: f32): void {
        let input = this.scene.input;
        let step = this.speed * dt;
        if (input.isDown(Key.a) || input.isDown(Key.left)) {
            this.entity.x -= step;
        }
        if (input.isDown(Key.d) || input.isDown(Key.right)) {
            this.entity.x += step;
        }
        if (input.isDown(Key.w) || input.isDown(Key.up)) {
            this.entity.z -= step;
        }
        if (input.isDown(Key.s) || input.isDown(Key.down)) {
            this.entity.z += step;
        }
    }
}
