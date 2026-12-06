// Lit surface with a glowing edge where it turns away from the camera.
//
// @property rimColor: color = #9fe3ff
// @property rimPower: f32 = 3.0 range(0.5, 8)
// @property rimStrength: f32 = 1.5 range(0, 5)
fn shade(s: Surface) -> vec3<f32> {
    let facing = max(dot(s.normal, s.viewDir), 0.0);
    let rim = pow(1.0 - facing, material.rimPower);
    return s.color * lighting(s) + material.rimColor * rim * material.rimStrength;
}
