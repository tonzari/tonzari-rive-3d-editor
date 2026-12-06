import { Behaviour } from "rive3d";

const DEG: f32 = 0.017453292;

// Orbits the entity around (0, targetY, 0), starting from wherever the
// scene placed it, and keeps it looking at that point.
export class OrbitCamera extends Behaviour {
    targetY: f32 = 1;
    sensitivity: f32 = 0.4;

    yaw: f32 = 0;
    pitch: f32 = 0;
    distance: f32 = 5;

    override start(): void {
        let e = this.entity;
        let dy = e.y - this.targetY;
        this.distance = Mathf.sqrt(e.x * e.x + dy * dy + e.z * e.z);
        if (this.distance < 0.001) {
            this.distance = 5;
        }
        this.yaw = Mathf.atan2(e.x, e.z) / DEG;
        this.pitch = Mathf.asin(dy / this.distance) / DEG;
    }

    override update(dt: f32): void {
        let input = this.scene.input;
        if (!input.pointerDown) {
            return;
        }
        this.yaw -= input.pointerDeltaX * this.sensitivity;
        this.pitch += input.pointerDeltaY * this.sensitivity;
        this.pitch = Mathf.max(-5, Mathf.min(85, this.pitch));
        let e = this.entity;
        let flat = this.distance * Mathf.cos(this.pitch * DEG);
        e.x = flat * Mathf.sin(this.yaw * DEG);
        e.y = this.targetY + this.distance * Mathf.sin(this.pitch * DEG);
        e.z = flat * Mathf.cos(this.yaw * DEG);
        e.lookAt(0, this.targetY, 0);
    }
}
