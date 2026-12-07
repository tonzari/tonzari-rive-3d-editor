import { Behaviour } from "rive3d";

// Hands its values to the camera on the same entity, every frame, so that
// exposing them lets the app around the riv work the lens.
export class CameraControl extends Behaviour {
    focalLength: f32 = 35;
    aperture: f32 = 2.8;
    focusDistance: f32 = 5;

    override update(dt: f32): void {
        let camera = this.entity.camera;
        if (camera == null) {
            return;
        }
        camera.focalLength = Mathf.max(1, this.focalLength);
        camera.aperture = Mathf.max(0.5, this.aperture);
        camera.focusDistance = Mathf.max(0.01, this.focusDistance);
    }
}
