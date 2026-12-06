import { Behaviour } from "rive3d";

export class Spin extends Behaviour {
    speed: f32 = 45;
    axis: string = "y";

    override update(dt: f32): void {
        let step = this.speed * dt;
        if (this.axis == "x") {
            this.entity.rotationX += step;
        } else if (this.axis == "z") {
            this.entity.rotationZ += step;
        } else {
            this.entity.rotationY += step;
        }
    }
}
