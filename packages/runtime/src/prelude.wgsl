// rive3d shader prelude. The compiler puts this in front of every surface
// shader. A surface shader supplies one function:
//
//     fn shade(s: Surface) -> vec3<f32>
//
// returning a linear colour. `lighting(s)` gives the scene's lights on the
// surface, and `frame` holds the uniforms below.
//
// A shader declares what its materials can set in comments:
//
//     // @property cellSize: f32 = 1.0 range(0.1, 10)
//     // @property dark: color = #8c8c8c
//
// with a type of f32, bool (an f32 of 0 or 1), vec2, vec3, vec4 or color (a
// linear vec3), and reads each as `material.cellSize`.

struct Frame {
    viewProj: mat4x4<f32>,
    cameraPos: vec4<f32>,
    ambient: vec4<f32>,
    // x: light count, y: time in seconds
    info: vec4<f32>,
    // xyz: direction to the light (directional) or position (point), w: 0 or 1
    lightVec: array<vec4<f32>, 4>,
    // rgb: colour times intensity, w: range of a point light
    lightColor: array<vec4<f32>, 4>,
    // xyz: the way the camera looks
    cameraDir: vec4<f32>,
    // x: distance in focus, y: blur far behind it, in the widest blur drawn;
    // 0 when the camera has no depth of field
    focus: vec4<f32>,
};

// The compiler writes `struct Material` on the next line: the model matrix,
// the material's colour, then the properties the shader declares.
//#material

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> material: Material;
// The base colour texture; plain white when the surface has none.
@group(0) @binding(2) var baseTexture: texture_2d<f32>;
@group(0) @binding(3) var baseSampler: sampler;

struct Surface {
    worldPos: vec3<f32>,
    normal: vec3<f32>,
    uv: vec2<f32>,
    // Base colour, linear: the material's colour times its texture.
    color: vec3<f32>,
    viewDir: vec3<f32>,
    time: f32,
};

struct VOut {
    @builtin(position) position: vec4<f32>,
    @location(0) worldPos: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
};

fn toLinear(c: vec3<f32>) -> vec3<f32> {
    return pow(max(c, vec3<f32>(0.0)), vec3<f32>(2.2));
}

fn toSrgb(c: vec3<f32>) -> vec3<f32> {
    return pow(max(c, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
}

// Diffuse light arriving at the surface: ambient plus every scene light.
fn lighting(s: Surface) -> vec3<f32> {
    var total = frame.ambient.rgb;
    let count = i32(frame.info.x);
    for (var i = 0; i < count; i++) {
        let v = frame.lightVec[i];
        let c = frame.lightColor[i];
        if (v.w < 0.5) {
            total += c.rgb * max(dot(s.normal, normalize(v.xyz)), 0.0);
        } else {
            let toLight = v.xyz - s.worldPos;
            let dist = length(toLight);
            let falloff = clamp(1.0 - dist / max(c.w, 0.0001), 0.0, 1.0);
            total += c.rgb * max(dot(s.normal, toLight / max(dist, 0.0001)), 0.0) * falloff * falloff;
        }
    }
    return total;
}

// How far out of focus a point is: 0.5 in focus, towards 0 in front of it and
// towards 1 behind. The depth of field passes read it from the alpha of what
// was drawn. Without depth of field it is 1, and the alpha is opacity.
fn focusAlpha(worldPos: vec3<f32>) -> f32 {
    let depth = max(dot(worldPos - frame.cameraPos.xyz, frame.cameraDir.xyz), 0.0001);
    let blur = clamp(frame.focus.y * (depth - frame.focus.x) / depth, -1.0, 1.0);
    return select(1.0, blur * 0.5 + 0.5, frame.focus.y > 0.0);
}

@vertex fn vs(
    @location(0) position: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
) -> VOut {
    var out: VOut;
    let world = material.model * vec4<f32>(position, 1.0);
    out.position = frame.viewProj * world;
    out.worldPos = world.xyz;
    // The cofactor matrix keeps normals right under non-uniform scale.
    let a = material.model[0].xyz;
    let b = material.model[1].xyz;
    let c = material.model[2].xyz;
    out.normal = cross(b, c) * normal.x + cross(c, a) * normal.y + cross(a, b) * normal.z;
    out.uv = uv;
    return out;
}

@fragment fn fs(in: VOut) -> @location(0) vec4<f32> {
    var s: Surface;
    s.worldPos = in.worldPos;
    s.normal = normalize(in.normal);
    s.uv = in.uv;
    let texel = textureSample(baseTexture, baseSampler, in.uv);
    // An image's view is rgba8unorm, so a sample is still sRGB-encoded.
    s.color = toLinear(material.color.rgb) * toLinear(texel.rgb);
    s.viewDir = normalize(frame.cameraPos.xyz - in.worldPos);
    s.time = frame.info.y;
    return vec4<f32>(toSrgb(shade(s)), focusAlpha(in.worldPos));
}
