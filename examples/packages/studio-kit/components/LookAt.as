import { Behaviour, Entity } from "rive3d";

// Turns the entity toward its target every frame. `lookAt` works in the
// space of the entity's parent, so the two should share one, or have none.
export class LookAt extends Behaviour {
    target: Entity? = null;
    offsetY: f32 = 0;

    override update(dt: f32): void {
        let target = this.target;
        if (target != null) {
            this.entity.lookAt(target.x, target.y + this.offsetY, target.z);
        }
    }
}
