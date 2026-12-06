// A lit checkerboard laid out in world space, for floors and scale reference.
//
// @property cellSize: f32 = 1.0 range(0.1, 10)
// @property contrast: f32 = 0.45 range(0, 1)
// @property tint: color = #ffffff
fn shade(s: Surface) -> vec3<f32> {
    let cell = floor(s.worldPos.xz / material.cellSize + vec2<f32>(0.0001));
    let odd = abs(cell.x + cell.y) % 2.0;
    // Every other square is darkened by the contrast, towards the tint.
    let tone = mix(vec3<f32>(1.0 - material.contrast) * material.tint, vec3<f32>(1.0), odd);
    return s.color * tone * lighting(s);
}
