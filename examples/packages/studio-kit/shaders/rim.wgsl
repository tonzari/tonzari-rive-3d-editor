// Lit surface with a glowing edge where it turns away from the camera.
fn shade(s: Surface) -> vec3<f32> {
    let facing = max(dot(s.normal, s.viewDir), 0.0);
    let rim = pow(1.0 - facing, 3.0);
    return s.color * lighting(s) + vec3<f32>(0.35, 0.75, 1.0) * rim * 1.5;
}
