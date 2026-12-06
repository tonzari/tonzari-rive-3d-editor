// A lit checkerboard laid out in world space, for floors and scale reference.
fn shade(s: Surface) -> vec3<f32> {
    let cell = floor(s.worldPos.xz + vec2<f32>(0.0001));
    let odd = abs(cell.x + cell.y) % 2.0;
    let tone = mix(0.55, 1.0, odd);
    return s.color * tone * lighting(s);
}
