// rive3d depth of field. The scene is drawn with how far out of focus each
// pixel is in its alpha (see `focusAlpha` in the prelude), and three passes
// turn that into blur:
//
//   prefilter  halves the picture, keeping the strongest blur of each four
//   blur       gathers a disc of the half picture around every pixel
//   combine    lays the blurred half over the sharp picture where it is due
//
// The compiler writes one shader per `//#pass`, each with what comes before
// the first of them in front. Blur is signed: negative in front of what is
// in focus, positive behind it, and 1 is the widest blur drawn. The half
// pictures hold linear colour, stored as its square root.

struct Dof {
    // xy: one pixel of the full picture in uv, zw: one of the half picture
    texel: vec4<f32>,
    // xy: the widest blur's radius in uv
    radius: vec4<f32>,
};

@group(0) @binding(0) var<uniform> dof: Dof;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var sampling: sampler;

struct VOut {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

// One triangle that covers the target.
@vertex fn vs(@builtin(vertex_index) index: u32) -> VOut {
    var out: VOut;
    let p = vec2<f32>(f32((index << 1u) & 2u), f32(index & 2u)) * 2.0 - 1.0;
    out.position = vec4<f32>(p, 0.0, 1.0);
    out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
    return out;
}

fn toLinear(c: vec3<f32>) -> vec3<f32> {
    return pow(max(c, vec3<f32>(0.0)), vec3<f32>(2.2));
}

fn toSrgb(c: vec3<f32>) -> vec3<f32> {
    return pow(max(c, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
}

// The blur an alpha stands for, as a radius in uv of the picture's height.
fn blurOf(alpha: f32) -> f32 {
    return (alpha * 2.0 - 1.0) * dof.radius.y;
}

//#pass prefilter
@fragment fn fs(in: VOut) -> @location(0) vec4<f32> {
    let o = dof.texel.xy * 0.5;
    let a = textureSample(source, sampling, in.uv + vec2<f32>(-o.x, -o.y));
    let b = textureSample(source, sampling, in.uv + vec2<f32>(o.x, -o.y));
    let c = textureSample(source, sampling, in.uv + vec2<f32>(-o.x, o.y));
    let d = textureSample(source, sampling, in.uv + vec2<f32>(o.x, o.y));
    let nearest = min(min(a.a, b.a), min(c.a, d.a));
    let farthest = max(max(a.a, b.a), max(c.a, d.a));
    let alpha = select(farthest, nearest, 0.5 - nearest > farthest - 0.5);
    // Each of the four counts by its own blur, and what is in focus is
    // dimmed, so that nothing sharp leaks into the blur around it.
    let weights = abs(vec4<f32>(blurOf(a.a), blurOf(b.a), blurOf(c.a), blurOf(d.a)));
    let color = (toLinear(a.rgb) * weights.x + toLinear(b.rgb) * weights.y + toLinear(c.rgb) * weights.z + toLinear(d.rgb) * weights.w)
        / max(weights.x + weights.y + weights.z + weights.w, 0.00001);
    let dim = smoothstep(0.0, dof.texel.y * 2.0, abs(blurOf(alpha)));
    return vec4<f32>(sqrt(color * dim), alpha);
}

//#pass blur
// The disc is the pixel itself and three rings of 7, 14 and 21 taps.
const RINGS: i32 = 3;
const TAPS: f32 = 43.0;

struct Gather {
    back: vec4<f32>,
    front: vec4<f32>,
    // How much of the pixel what is in front of the focus covers.
    cover: f32,
};

// Adds one tap, `reach` away in uv of the picture's height. Behind the
// focus a tap counts when both it and the pixel are blurred that far, so
// that nothing sharp spreads; in front of it a tap counts when its own blur
// reaches the pixel, so that what is near spreads over what is behind it.
fn gather(sum: Gather, tap: vec4<f32>, here: f32, reach: f32) -> Gather {
    let margin = dof.texel.w;
    let there = blurOf(tap.a);
    let color = vec4<f32>(tap.rgb * tap.rgb, 1.0);
    let back = clamp((max(min(here, there), 0.0) - reach + margin) / margin, 0.0, 1.0);
    let front = clamp((-there - reach + margin) / margin, 0.0, 1.0) * smoothstep(margin, margin * 2.0, -there);
    // A tap's light is spread over its whole disc, so it covers each pixel
    // of it by one in as many taps as the disc holds.
    let wide = there / dof.radius.y;
    var out: Gather;
    out.back = sum.back + color * back;
    out.front = sum.front + color * front;
    out.cover = sum.cover + front / max(TAPS * wide * wide, 1.0);
    return out;
}

@fragment fn fs(in: VOut) -> @location(0) vec4<f32> {
    let center = textureSampleLevel(source, sampling, in.uv, 0.0);
    let here = blurOf(center.a);
    var sum: Gather;
    sum.back = vec4<f32>(0.0);
    sum.front = vec4<f32>(0.0);
    sum.cover = 0.0;
    sum = gather(sum, center, here, 0.0);
    for (var ring = 1; ring <= RINGS; ring++) {
        let count = ring * 7;
        let turn = 6.2831853 / f32(count);
        let c = cos(turn);
        let s = sin(turn);
        let reach = f32(ring) / f32(RINGS);
        // Each ring starts at another angle, so the taps do not line up.
        var dir = vec2<f32>(cos(f32(ring) * 0.9), sin(f32(ring) * 0.9));
        for (var i = 0; i < count; i++) {
            let tap = textureSampleLevel(source, sampling, in.uv + dir * reach * dof.radius.xy, 0.0);
            sum = gather(sum, tap, here, reach * dof.radius.y);
            dir = vec2<f32>(dir.x * c - dir.y * s, dir.x * s + dir.y * c);
        }
    }
    let back = sum.back.rgb / max(sum.back.a, 0.0001);
    let front = sum.front.rgb / max(sum.front.a, 0.0001);
    // A disc between two rings holds fewer taps than its size would have.
    let cover = clamp(sum.cover * 1.3, 0.0, 1.0);
    return vec4<f32>(sqrt(mix(back, front, cover)), cover);
}

//#pass combine
@group(0) @binding(3) var blurred: texture_2d<f32>;

@fragment fn fs(in: VOut) -> @location(0) vec4<f32> {
    let sharp = textureSample(source, sampling, in.uv);
    // Four taps between the pixels of the half picture soften the steps
    // its disc leaves.
    let o = dof.texel.zw * 0.5;
    let soft = (textureSample(blurred, sampling, in.uv + vec2<f32>(-o.x, -o.y))
        + textureSample(blurred, sampling, in.uv + vec2<f32>(o.x, -o.y))
        + textureSample(blurred, sampling, in.uv + vec2<f32>(-o.x, o.y))
        + textureSample(blurred, sampling, in.uv + vec2<f32>(o.x, o.y))) * 0.25;
    // Blur under two pixels is left sharp: the half picture cannot show it.
    let behind = smoothstep(dof.texel.y * 2.0, dof.texel.y * 4.0, blurOf(sharp.a));
    let amount = behind + soft.a - behind * soft.a;
    let color = mix(toLinear(sharp.rgb), soft.rgb * soft.rgb, amount);
    return vec4<f32>(toSrgb(color), 1.0);
}
