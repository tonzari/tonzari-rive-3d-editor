// The default surface: diffuse lighting on the base colour.
fn shade(s: Surface) -> vec3<f32> {
    return s.color * lighting(s);
}
