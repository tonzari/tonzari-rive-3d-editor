// rive3d runtime. Draws one compiled scene at a time (a `scene<N>` blob, JSON
// written by @rive3d/compiler) into a GPU canvas: GLB meshes, a camera, up
// to four lights, and one pipeline per surface shader. Component scripts
// from packages run as behaviours on the scene's entities.
//
// scene<N>.json:
//   name
//   background [r,g,b]   ambient [r,g,b]
//   entities [{ name, parent (index or -1), t [position, rotation, scale], tags? }]
//   camera { entity, focalLength (mm, full frame), aperture (f-number), focusDistance, depthOfField, near, far }
//   lights [{ entity, type 0|1, color [r,g,b], range }]
//   draws  [{ entity, mesh, color [r,g,b], shader, texture, props? }]
//
// `props` holds the values of the properties the draw's shader declares, as
// the floats that follow the model matrix and the colour in its uniform.
//
// `mesh`, `shader` and `texture` are indices into the generated `assets` module, which
// names every blob, shader and image as a literal the build can see. The generated
// `behaviours` module creates the component scripts with their props.
//
// The artboard's view model is how the app around the riv reaches in: the
// `scene` property names the current scene and changes it when set, exposed
// fields follow their properties, and events fire trigger properties.
import { Layout, Context } from "rive/host";
import { Renderer } from "rive/renderer";
import { BlendMode } from "rive/paint";
import { Image, ImageSampler, ImageWrap, ImageFilter } from "rive/image";
import { PointerEvent, KeyboardEvent } from "rive/events";
import { Mat4 } from "rive/mat4";
import {
    GPUBuffer, GPUTexture, GPUTextureDesc, GPUTextureView, GPUPipeline,
    GPUPipelineDesc, GPUColorTargetDesc, GPUVertexAttribute,
    GPUVertexBufferLayout, GPUDepthStencilDesc, GPUBindGroup, GPUBindGroupUBO,
    GPUBindGroupTexture, GPUBindGroupSampler, GPUSampler, GPUColorAttachment,
    GPUPassDesc, GPUCanvas,
} from "rive/gpu";
import {
    BufferUsage, TextureFormat, VertexFormat, CullMode, CompareFunction,
    IndexFormat, LoadOp, StoreOp, Filter, WrapMode,
} from "rive/gpu_enums";
import { GLBLoader, GLBData, JsonValue, parseJSON } from "./glb_loader";
import { ViewModel, PropertyString } from "rive/data";
import {
    SCENE_COUNT, MESH_COUNT, TEXTURE_COUNT, sceneName, sceneBlob, meshBlob, meshTexture, surfaceShader,
    textureImage, dofShader,
} from "./assets";
import { Behaviour, Camera, Entity, Scene } from "./engine";
import { createBehaviours } from "./behaviours";

const FRAME_BYTES: u32 = 272;
const DOF_BYTES: u32 = 32;
/// The widest blur the depth of field draws, as a radius in the picture's
/// height. More than this is drawn as this much.
const MAX_BLUR: f32 = 0.028;
/// A full-frame sensor is 24 mm tall.
const SENSOR_HEIGHT: f32 = 24;
/// The model matrix and the colour, which every material's uniform starts with.
const OBJECT_FLOATS: i32 = 20;
const VERTEX_FLOATS: i32 = 8;
const MAX_LIGHTS: i32 = 4;

function writeF32(data: ArrayBuffer, index: i32, value: f32): void {
    store<f32>(changetype<usize>(data) + <usize>index * 4, value);
}

function mat4From(values: Array<f64>?): Mat4 {
    let m = Mat4.identity();
    if (values != null && values.length >= 16) {
        for (let i = 0; i < 16; i++) {
            m.m[i] = <f32>values[i];
        }
    }
    return m;
}

function component(values: Array<f64>?, index: i32, fallback: f32): f32 {
    return values != null && values.length > index ? <f32>values[index] : fallback;
}

// One glTF primitive on the GPU, with the transform of the node it hangs on
// inside its file.
class Part {
    vertices: GPUBuffer;
    indices: GPUBuffer;
    indexCount: u32;
    local: Mat4;
    r: f32 = 1;
    g: f32 = 1;
    b: f32 = 1;
    /// Index of the model's own texture for this part, or -1.
    texture: i32 = -1;

    constructor(vertices: GPUBuffer, indices: GPUBuffer, indexCount: u32, local: Mat4) {
        this.vertices = vertices;
        this.indices = indices;
        this.indexCount = indexCount;
        this.local = local;
    }
}

class Model {
    parts: Array<Part> = [];
}

class Light {
    entity: Entity;
    point: bool = false;
    r: f32 = 1;
    g: f32 = 1;
    b: f32 = 1;
    range: f32 = 10;

    constructor(entity: Entity) {
        this.entity = entity;
    }
}

// One part of one placed mesh: what a draw call needs.
class Draw {
    entity: Entity;
    part: Part;
    r: f32 = 1;
    g: f32 = 1;
    b: f32 = 1;
    pipeline: GPUPipeline;
    /// The material's uniform: the model matrix, the colour, then the values
    /// of the shader's properties, which are written once.
    data: ArrayBuffer;
    ubo: GPUBuffer;
    /// Index of the texture to draw with, or -1 for none.
    texture: i32 = -1;
    /// Made on first draw, and again once the texture has decoded.
    group: GPUBindGroup? = null;
    /// True once `group` holds the real texture rather than the white stand-in.
    textured: bool = false;

    constructor(entity: Entity, part: Part, pipeline: GPUPipeline, props: Array<f64>?) {
        this.entity = entity;
        this.part = part;
        this.pipeline = pipeline;
        let extra = props != null ? props.length : 0;
        let bytes = (OBJECT_FLOATS + extra) * 4;
        this.data = new ArrayBuffer(bytes);
        this.ubo = new GPUBuffer(BufferUsage.uniform, <u32>bytes);
        if (props != null) {
            for (let i = 0; i < extra; i++) {
                writeF32(this.data, OBJECT_FLOATS + i, <f32>props[i]);
            }
        }
    }
}

export class Main extends Layout {
    context: Context? = null;
    canvas: GPUCanvas? = null;
    depthView: GPUTextureView? = null;
    frameUbo: GPUBuffer = new GPUBuffer(BufferUsage.uniform, FRAME_BYTES);
    frameData: ArrayBuffer = new ArrayBuffer(FRAME_BYTES);
    passDesc: GPUPassDesc = new GPUPassDesc();
    sceneColor: GPUColorAttachment = new GPUColorAttachment();

    // Depth of field. The scene is drawn into `sceneCanvas` with each
    // pixel's blur in its alpha, then `dof.wgsl` halves it, blurs the half
    // and lays that over the sharp picture, into `canvas`. All of it is made
    // the first time a camera asks for it.
    sceneCanvas: GPUCanvas? = null;
    dofUbo: GPUBuffer = new GPUBuffer(BufferUsage.uniform, DOF_BYTES);
    dofData: ArrayBuffer = new ArrayBuffer(DOF_BYTES);
    dofSampler: GPUSampler = new GPUSampler(
        Filter.linear, Filter.linear, Filter.nearest, WrapMode.clampToEdge, WrapMode.clampToEdge,
        <CompareFunction>0xFFFFFFFF, 1, 0, 0);
    /// One for each pass: prefilter, blur, combine.
    dofPipelines: Array<GPUPipeline> = [];
    /// What each pass reads and where the first two draw. Made again after a resize.
    dofGroups: Array<GPUBindGroup> = [];
    dofViews: Array<GPUTextureView> = [];
    dofColor: GPUColorAttachment = new GPUColorAttachment();
    dofPass: GPUPassDesc = new GPUPassDesc();
    /// This host could not make it, so everything is drawn sharp.
    dofFailed: bool = false;
    sampler: ImageSampler = ImageSampler(ImageWrap.clamp, ImageWrap.clamp, ImageFilter.bilinear);

    pipelineIds: Array<i32> = [];
    pipelines: Array<GPUPipeline> = [];
    draws: Array<Draw> = [];
    lights: Array<Light> = [];
    scene: Scene = new Scene();
    behaviours: Array<Behaviour> = [];
    images: Array<Image?> = [];
    textureViews: Array<GPUTextureView?> = [];
    whiteView: GPUTextureView? = null;
    // Mip 0 only: an image asset's lower mips read as black here, which
    // darkens any surface seen at an angle.
    textureSampler: GPUSampler = new GPUSampler(
        Filter.linear, Filter.linear, Filter.nearest, WrapMode.repeat, WrapMode.repeat,
        <CompareFunction>0xFFFFFFFF, 1, 0, 0);
    started: bool = false;
    /// Each mesh once a scene has needed it; null until then, or if it failed.
    models: Array<Model?> = [];
    modelTried: Array<bool> = [];
    sceneIndex: i32 = -1;
    viewModel: ViewModel? = null;
    sceneProperty: PropertyString? = null;

    cameraEntity: Entity? = null;
    camera: Camera = new Camera();
    width: u32 = 960;
    height: u32 = 540;

    override init(context: Context): bool {
        this.context = context;
        let canvas = context.gpuCanvas(this.width, this.height);
        if (canvas == null) {
            context.log("rive3d: no GPU canvas on this host");
            return false;
        }
        this.canvas = canvas;
        this.makeDepth();

        let whitePixel = new ArrayBuffer(4);
        store<u32>(changetype<usize>(whitePixel), 0xFFFFFFFF);
        let white = Image.fromPixels(1, 1, whitePixel);
        if (white != null) {
            this.whiteView = white.view();
        }
        for (let i = 0; i < TEXTURE_COUNT; i++) {
            this.images.push(textureImage(context, i));
            this.textureViews.push(null);
        }
        for (let i = 0; i < MESH_COUNT; i++) {
            this.models.push(null);
            this.modelTried.push(false);
        }

        // The host may have named a scene before the riv started.
        let first = 0;
        let vm = context.viewModel();
        this.viewModel = vm;
        if (vm != null) {
            let property = vm.getString("scene");
            if (property != null) {
                let asked = this.indexOfScene(property.value);
                if (asked >= 0) {
                    first = asked;
                }
                this.sceneProperty = property;
                property.addListenerWith(this, Main.sceneAsked);
            }
        }
        return this.openScene(first);
    }

    private indexOfScene(name: string): i32 {
        for (let i = 0; i < SCENE_COUNT; i++) {
            if (sceneName(i) == name) {
                return i;
            }
        }
        return -1;
    }

    /// The host set the `scene` property.
    static sceneAsked(self: Main): void {
        let property = self.sceneProperty;
        if (property != null && property.value != self.scene.name) {
            self.scene.load(property.value);
            let context = self.context;
            if (context != null) {
                context.markNeedsUpdate();
            }
        }
    }

    /// Replaces the current scene with another of the riv. Meshes, textures
    /// and pipelines already made are kept for it.
    private openScene(index: i32): bool {
        let context = this.context;
        if (context == null) {
            return false;
        }
        let blob = sceneBlob(context, index);
        if (blob == null) {
            context.log("rive3d: no scene " + index.toString());
            return false;
        }
        let bytes = blob.toArrayBuffer();
        let chars = new Array<i32>(bytes.byteLength);
        for (let i = 0; i < bytes.byteLength; i++) {
            chars[i] = <i32>load<u8>(changetype<usize>(bytes) + <usize>i);
        }
        let json = parseJSON(String.fromCharCodes(chars));
        if (json == null) {
            context.log("rive3d: scene " + index.toString() + " is not JSON");
            return false;
        }

        let bindings = this.scene.bindings;
        for (let i = 0; i < bindings.length; i++) {
            bindings[i].detach();
        }
        let previous = this.scene.input;
        this.scene = new Scene();
        // The pointer is where it was; keys held across the change are not
        // this scene's.
        this.scene.input.pointerX = previous.pointerX;
        this.scene.input.pointerY = previous.pointerY;
        this.draws = [];
        this.lights = [];
        this.behaviours = [];
        this.cameraEntity = null;
        this.started = false;
        this.sceneIndex = index;
        this.loadScene(context, json);

        let property = this.sceneProperty;
        if (property != null && property.value != this.scene.name) {
            property.value = this.scene.name;
        }
        return true;
    }

    private loadScene(context: Context, scene: JsonValue): void {
        let background = scene.numbers("background");
        let attachment = this.sceneColor;
        attachment.loadOp = LoadOp.clear;
        attachment.storeOp = StoreOp.store;
        attachment.clearR = component(background, 0, 0.08);
        attachment.clearG = component(background, 1, 0.08);
        attachment.clearB = component(background, 2, 0.1);
        this.passDesc.color = [attachment];
        this.passDesc.depthLoadOp = LoadOp.clear;
        this.passDesc.depthStoreOp = StoreOp.discard;

        let world = this.scene;
        world.name = scene.stringOr("name", "");
        world.width = <f32>this.width;
        world.height = <f32>this.height;
        let entities = scene.get("entities");
        if (entities != null) {
            for (let i = 0; i < entities.length; i++) {
                let json = entities.at(i);
                let t = json.numbers("t");
                let entity = new Entity();
                entity.name = json.stringOr("name", "");
                let parent = json.intOr("parent", -1);
                if (parent >= 0 && parent < world.entities.length) {
                    entity.parent = world.entities[parent];
                }
                entity.x = component(t, 0, 0);
                entity.y = component(t, 1, 0);
                entity.z = component(t, 2, 0);
                entity.rotationX = component(t, 3, 0);
                entity.rotationY = component(t, 4, 0);
                entity.rotationZ = component(t, 5, 0);
                entity.scaleX = component(t, 6, 1);
                entity.scaleY = component(t, 7, 1);
                entity.scaleZ = component(t, 8, 1);
                let tags = json.get("tags");
                if (tags != null) {
                    for (let k = 0; k < tags.length; k++) {
                        entity.tags.push(tags.at(k).str);
                    }
                }
                world.entities.push(entity);
            }
        }

        let camera = scene.get("camera");
        if (camera != null) {
            let optics = new Camera();
            optics.focalLength = <f32>camera.numberOr("focalLength", 35);
            optics.aperture = <f32>camera.numberOr("aperture", 2.8);
            optics.focusDistance = <f32>camera.numberOr("focusDistance", 5);
            optics.depthOfField = camera.numberOr("depthOfField", 0) > 0;
            optics.near = <f32>camera.numberOr("near", 0.1);
            optics.far = <f32>camera.numberOr("far", 200);
            this.camera = optics;
            let cameraEntity = this.entityAt(camera.intOr("entity", -1));
            this.cameraEntity = cameraEntity;
            if (cameraEntity != null) {
                cameraEntity.camera = optics;
            }
        }

        let frame = this.frameData;
        let ambient = scene.numbers("ambient");
        writeF32(frame, 20, component(ambient, 0, 0.2));
        writeF32(frame, 21, component(ambient, 1, 0.2));
        writeF32(frame, 22, component(ambient, 2, 0.2));
        let lights = scene.get("lights");
        if (lights != null) {
            for (let i = 0; i < lights.length && this.lights.length < MAX_LIGHTS; i++) {
                let json = lights.at(i);
                let entity = this.entityAt(json.intOr("entity", -1));
                if (entity == null) {
                    continue;
                }
                let color = json.numbers("color");
                let light = new Light(entity);
                light.point = json.intOr("type", 0) == 1;
                light.r = component(color, 0, 1);
                light.g = component(color, 1, 1);
                light.b = component(color, 2, 1);
                light.range = <f32>json.numberOr("range", 10);
                this.lights.push(light);
            }
        }

        let draws = scene.get("draws");
        if (draws != null) {
            for (let i = 0; i < draws.length; i++) {
                let entry = draws.at(i);
                let meshIndex = entry.intOr("mesh", -1);
                let entity = this.entityAt(entry.intOr("entity", -1));
                if (entity == null) {
                    continue;
                }
                let model = this.modelAt(context, meshIndex);
                let pipeline = this.pipelineFor(context, entry.intOr("shader", 0));
                if (model == null || pipeline == null) {
                    continue;
                }
                let color = entry.numbers("color");
                let props = entry.numbers("props");
                for (let p = 0; p < model.parts.length; p++) {
                    let part = model.parts[p];
                    let draw = new Draw(entity, part, pipeline, props);
                    // A material's texture replaces the model's own.
                    let override = entry.intOr("texture", -1);
                    draw.texture = override >= 0 ? override : part.texture;
                    draw.r = component(color, 0, 1) * part.r;
                    draw.g = component(color, 1, 1) * part.g;
                    draw.b = component(color, 2, 1) * part.b;
                    this.draws.push(draw);
                }
            }
        }

        this.behaviours = createBehaviours(this.sceneIndex, world, this.viewModel);
        for (let i = 0; i < world.bindings.length; i++) {
            world.bindings[i].attach();
        }
        this.updateWorlds();
    }

    // A mesh is read from its blob the first time a scene draws it.
    private modelAt(context: Context, index: i32): Model? {
        if (index < 0 || index >= this.models.length) {
            return null;
        }
        if (!this.modelTried[index]) {
            this.modelTried[index] = true;
            let model = this.loadModel(context, index);
            if (model != null) {
                for (let p = 0; p < model.parts.length; p++) {
                    let part = model.parts[p];
                    part.texture = part.texture >= 0 ? meshTexture(index, part.texture) : -1;
                }
            }
            this.models[index] = model;
        }
        return this.models[index];
    }

    private entityAt(index: i32): Entity? {
        return index >= 0 && index < this.scene.entities.length ? this.scene.entities[index] : null;
    }

    private updateWorlds(): void {
        let entities = this.scene.entities;
        for (let i = 0; i < entities.length; i++) {
            entities[i].updateWorld();
        }
    }

    private pipelineFor(context: Context, id: i32): GPUPipeline? {
        for (let i = 0; i < this.pipelineIds.length; i++) {
            if (this.pipelineIds[i] == id) {
                return this.pipelines[i];
            }
        }
        let canvas = this.canvas;
        let shader = surfaceShader(context, id);
        if (shader == null || canvas == null) {
            context.log("rive3d: surface shader " + id.toString() + " is missing");
            return null;
        }
        let layout = new GPUVertexBufferLayout();
        layout.stride = <u32>VERTEX_FLOATS * 4;
        layout.attributes = [
            new GPUVertexAttribute(VertexFormat.float3, 0, 0),
            new GPUVertexAttribute(VertexFormat.float3, 1, 12),
            new GPUVertexAttribute(VertexFormat.float2, 2, 24),
        ];
        let color = new GPUColorTargetDesc();
        color.format = <TextureFormat>canvas.format;
        let depth = new GPUDepthStencilDesc();
        depth.format = TextureFormat.depth32float;
        depth.compare = CompareFunction.less;
        depth.write = true;
        let desc = new GPUPipelineDesc();
        desc.vertexModule = shader;
        desc.fragmentModule = shader;
        desc.vertexEntryPoint = "vs";
        desc.fragmentEntryPoint = "fs";
        desc.colorTargets = [color];
        desc.vertexBuffers = [layout];
        desc.depthStencil = depth;
        desc.cullMode = CullMode.back;
        let pipeline = new GPUPipeline(desc);
        this.pipelineIds.push(id);
        this.pipelines.push(pipeline);
        return pipeline;
    }

    // Reads every mesh primitive of a .glb blob into interleaved position,
    // normal and uv buffers, keeping each node's transform within the file.
    private loadModel(context: Context, index: i32): Model? {
        let name = "mesh " + index.toString();
        let blob = meshBlob(context, index);
        if (blob == null) {
            context.log("rive3d: " + name + " is missing");
            return null;
        }
        let result = GLBLoader.parse(blob.toArrayBuffer());
        if (!result.success) {
            context.log("rive3d: " + name + ": " + result.error);
            return null;
        }
        let glb = result.data!;
        let nodeCount = glb.nodes.length;
        let isChild = new Array<bool>(nodeCount);
        for (let i = 0; i < nodeCount; i++) {
            let children = glb.nodes[i].children;
            if (children != null) {
                for (let c = 0; c < children.length; c++) {
                    if (children[c] >= 0 && children[c] < nodeCount) {
                        isChild[children[c]] = true;
                    }
                }
            }
        }
        let model = new Model();
        for (let i = 0; i < nodeCount; i++) {
            if (!isChild[i]) {
                this.visitNode(glb, i, Mat4.identity(), model, 0);
            }
        }
        return model;
    }

    private visitNode(glb: GLBData, index: i32, parent: Mat4, model: Model, depth: i32): void {
        if (depth > 64) {
            return;
        }
        let node = glb.nodes[index];
        let world = parent * this.nodeMatrix(node.matrix, node.translation, node.rotation, node.scale);
        if (node.mesh >= 0 && node.mesh < glb.meshes.length) {
            let primitives = glb.meshes[node.mesh].primitives;
            for (let p = 0; p < primitives.length; p++) {
                let prim = primitives[p];
                if (prim.mode != 4) {
                    continue;
                }
                let part = this.makePart(glb, prim.attribute("POSITION"), prim.attribute("NORMAL"),
                    prim.attribute("TEXCOORD_0"), prim.indices, world);
                if (part != null) {
                    if (prim.material >= 0 && prim.material < glb.materials.length) {
                        // Holds the material index until `modelAt` turns
                        // it into a texture index.
                        part.texture = prim.material;
                        let material = glb.materials[prim.material];
                        // glTF colours are linear; the object colour the
                        // shader receives is sRGB, like a material's tint.
                        part.r = Mathf.pow(material.r, 1.0 / 2.2);
                        part.g = Mathf.pow(material.g, 1.0 / 2.2);
                        part.b = Mathf.pow(material.b, 1.0 / 2.2);
                    }
                    model.parts.push(part);
                }
            }
        }
        let children = node.children;
        if (children != null) {
            for (let c = 0; c < children.length; c++) {
                if (children[c] >= 0 && children[c] < glb.nodes.length) {
                    this.visitNode(glb, children[c], world, model, depth + 1);
                }
            }
        }
    }

    private nodeMatrix(matrix: Array<f64>?, t: Array<f64>?, r: Array<f64>?, s: Array<f64>?): Mat4 {
        if (matrix != null && matrix.length >= 16) {
            return mat4From(matrix);
        }
        let x = component(r, 0, 0), y = component(r, 1, 0), z = component(r, 2, 0), w = component(r, 3, 1);
        let sx = component(s, 0, 1), sy = component(s, 1, 1), sz = component(s, 2, 1);
        return Mat4.values(
            (1 - 2 * (y * y + z * z)) * sx, (2 * (x * y + z * w)) * sx, (2 * (x * z - y * w)) * sx, 0,
            (2 * (x * y - z * w)) * sy, (1 - 2 * (x * x + z * z)) * sy, (2 * (y * z + x * w)) * sy, 0,
            (2 * (x * z + y * w)) * sz, (2 * (y * z - x * w)) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
            component(t, 0, 0), component(t, 1, 0), component(t, 2, 0), 1,
        );
    }

    private makePart(glb: GLBData, posAccessor: i32, normalAccessor: i32, uvAccessor: i32,
        indexAccessor: i32, local: Mat4): Part? {
        if (posAccessor < 0) {
            return null;
        }
        let positions = GLBLoader.readAccessorFloats(glb, posAccessor);
        if (positions == null) {
            return null;
        }
        let normals: Array<f32>? = normalAccessor >= 0 ? GLBLoader.readAccessorFloats(glb, normalAccessor) : null;
        let uvs: Array<f32>? = uvAccessor >= 0 ? GLBLoader.readAccessorFloats(glb, uvAccessor) : null;
        let count = positions.length / 3;
        if (count == 0) {
            return null;
        }
        let vertexData = new ArrayBuffer(count * VERTEX_FLOATS * 4);
        for (let i = 0; i < count; i++) {
            let at = i * VERTEX_FLOATS;
            writeF32(vertexData, at, positions[i * 3]);
            writeF32(vertexData, at + 1, positions[i * 3 + 1]);
            writeF32(vertexData, at + 2, positions[i * 3 + 2]);
            if (normals != null && normals.length >= (i + 1) * 3) {
                writeF32(vertexData, at + 3, normals[i * 3]);
                writeF32(vertexData, at + 4, normals[i * 3 + 1]);
                writeF32(vertexData, at + 5, normals[i * 3 + 2]);
            } else {
                writeF32(vertexData, at + 4, 1);
            }
            if (uvs != null && uvs.length >= (i + 1) * 2) {
                writeF32(vertexData, at + 6, uvs[i * 2]);
                writeF32(vertexData, at + 7, uvs[i * 2 + 1]);
            }
        }
        let indices: Array<i32>? = indexAccessor >= 0 ? GLBLoader.readIndices(glb, indexAccessor) : null;
        let indexCount = indices != null ? indices.length : count;
        if (indexCount == 0) {
            return null;
        }
        let indexData = new ArrayBuffer(indexCount * 4);
        for (let i = 0; i < indexCount; i++) {
            store<u32>(changetype<usize>(indexData) + <usize>i * 4, indices != null ? <u32>indices[i] : <u32>i);
        }
        return new Part(
            new GPUBuffer(BufferUsage.vertex, <u32>vertexData.byteLength, vertexData),
            new GPUBuffer(BufferUsage.index, <u32>indexData.byteLength, indexData),
            <u32>indexCount,
            local,
        );
    }

    // The view of a texture once its image has decoded, else null.
    private textureView(index: i32): GPUTextureView? {
        if (index < 0 || index >= this.images.length) {
            return null;
        }
        let view = this.textureViews[index];
        if (view == null) {
            let image = this.images[index];
            if (image != null && image.width > 0) {
                view = image.view();
                this.textureViews[index] = view;
            }
        }
        return view;
    }

    // Gives the draw a bind group. Images can decode after the first frames,
    // so a textured draw starts on the white stand-in and is rebound once.
    private bind(draw: Draw): void {
        if (draw.group != null && (draw.textured || draw.texture < 0)) {
            return;
        }
        let view = this.textureView(draw.texture);
        if (view == null && draw.group != null) {
            return;
        }
        let textured = view != null;
        if (view == null) {
            view = this.whiteView;
        }
        if (view == null) {
            return;
        }
        draw.group = new GPUBindGroup(draw.pipeline.getBindGroupLayout(0), [
            new GPUBindGroupUBO(0, this.frameUbo),
            new GPUBindGroupUBO(1, draw.ubo),
        ], [new GPUBindGroupTexture(2, view)], [new GPUBindGroupSampler(3, this.textureSampler)]);
        draw.textured = textured;
    }

    // One pass of the depth of field, drawing into a target of this format.
    private dofPipeline(context: Context, index: i32, format: TextureFormat): GPUPipeline? {
        let shader = dofShader(context, index);
        if (shader == null) {
            return null;
        }
        let color = new GPUColorTargetDesc();
        color.format = format;
        let desc = new GPUPipelineDesc();
        desc.vertexModule = shader;
        desc.fragmentModule = shader;
        desc.vertexEntryPoint = "vs";
        desc.fragmentEntryPoint = "fs";
        desc.colorTargets = [color];
        return new GPUPipeline(desc);
    }

    // Makes what the depth of field draws with, or what a resize took from
    // it. False when this host cannot, and then the scene is drawn sharp.
    private prepareDof(): bool {
        let context = this.context;
        let canvas = this.canvas;
        if (this.dofFailed || context == null || canvas == null) {
            return false;
        }
        let sceneCanvas = this.sceneCanvas;
        if (sceneCanvas == null) {
            sceneCanvas = context.gpuCanvas(this.width, this.height);
            let prefilter = this.dofPipeline(context, 0, TextureFormat.rgba8unorm);
            let blur = this.dofPipeline(context, 1, TextureFormat.rgba8unorm);
            let combine = this.dofPipeline(context, 2, <TextureFormat>canvas.format);
            if (sceneCanvas == null || prefilter == null || blur == null || combine == null) {
                context.log("rive3d: depth of field is not available on this host");
                this.dofFailed = true;
                return false;
            }
            this.sceneCanvas = sceneCanvas;
            this.dofPipelines = [prefilter, blur, combine];
            this.dofColor.loadOp = LoadOp.clear;
            this.dofColor.storeOp = StoreOp.store;
            this.dofPass.color = [this.dofColor];
        }
        if (this.dofGroups.length == 0) {
            let halfWidth = (this.width + 1) / 2;
            let halfHeight = (this.height + 1) / 2;
            let desc = new GPUTextureDesc();
            desc.width = halfWidth;
            desc.height = halfHeight;
            desc.format = TextureFormat.rgba8unorm;
            desc.renderTarget = true;
            let halved = new GPUTexture(desc).view();
            let blurred = new GPUTexture(desc).view();
            let sharp = sceneCanvas.colorView();
            let pipelines = this.dofPipelines;
            let ubo = [new GPUBindGroupUBO(0, this.dofUbo)];
            let sampler = [new GPUBindGroupSampler(2, this.dofSampler)];
            this.dofViews = [halved, blurred];
            this.dofGroups = [
                new GPUBindGroup(pipelines[0].getBindGroupLayout(0), ubo, [new GPUBindGroupTexture(1, sharp)], sampler),
                new GPUBindGroup(pipelines[1].getBindGroupLayout(0), ubo, [new GPUBindGroupTexture(1, halved)], sampler),
                new GPUBindGroup(pipelines[2].getBindGroupLayout(0), ubo,
                    [new GPUBindGroupTexture(1, sharp), new GPUBindGroupTexture(3, blurred)], sampler),
            ];
            let data = this.dofData;
            let aspect = <f32>this.height / <f32>this.width;
            writeF32(data, 0, 1 / <f32>this.width);
            writeF32(data, 1, 1 / <f32>this.height);
            writeF32(data, 2, 1 / <f32>halfWidth);
            writeF32(data, 3, 1 / <f32>halfHeight);
            writeF32(data, 4, MAX_BLUR * aspect);
            writeF32(data, 5, MAX_BLUR);
            this.dofUbo.update(0, data);
        }
        return true;
    }

    // Blurs what was drawn into `sceneCanvas` by how far out of focus it
    // is, into `canvas`.
    private drawDof(canvas: GPUCanvas): void {
        let views = this.dofViews;
        for (let i = 0; i < 3; i++) {
            // The last pass draws into the canvas itself.
            this.dofColor.view = i < 2 ? views[i] : null;
            let pass = canvas.beginRenderPass(this.dofPass);
            pass.setPipeline(this.dofPipelines[i]);
            pass.setBindGroup(0, this.dofGroups[i]);
            pass.draw(3);
            pass.finish();
        }
    }

    private makeDepth(): void {
        let desc = new GPUTextureDesc();
        desc.width = this.width;
        desc.height = this.height;
        desc.format = TextureFormat.depth32float;
        desc.renderTarget = true;
        this.depthView = new GPUTexture(desc).view();
    }

    override resize(width: f64, height: f64, scale: f64): void {
        let w = <u32>Math.max(1, Math.round(width));
        let h = <u32>Math.max(1, Math.round(height));
        if (w == this.width && h == this.height) {
            return;
        }
        this.width = w;
        this.height = h;
        this.scene.width = <f32>w;
        this.scene.height = <f32>h;
        let canvas = this.canvas;
        if (canvas != null) {
            canvas.resize(w, h);
            this.makeDepth();
            let sceneCanvas = this.sceneCanvas;
            if (sceneCanvas != null) {
                sceneCanvas.resize(w, h);
            }
            this.dofGroups = [];
            this.dofViews = [];
        }
    }

    override advance(seconds: f64): bool {
        let scene = this.scene;
        let behaviours = this.behaviours;
        if (!this.started) {
            this.started = true;
            for (let i = 0; i < behaviours.length; i++) {
                behaviours[i].start();
            }
        }
        let dt = <f32>seconds;
        scene.time += dt;
        for (let i = 0; i < behaviours.length; i++) {
            behaviours[i].update(dt);
        }
        scene.input.pointerDeltaX = 0;
        scene.input.pointerDeltaY = 0;
        this.updateWorlds();

        let events = scene.events;
        let vm = this.viewModel;
        if (events.length > 0) {
            if (vm != null) {
                for (let i = 0; i < events.length; i++) {
                    let trigger = vm.getTrigger(events[i]);
                    if (trigger != null) {
                        trigger.fire();
                    }
                }
            }
            scene.events = [];
        }

        let pending = scene.pending;
        if (pending != "") {
            scene.pending = "";
            let index = this.indexOfScene(pending);
            if (index < 0) {
                let context = this.context;
                if (context != null) {
                    context.log("rive3d: no scene named " + pending);
                }
                // Says what the scene still is to a host that asked for another.
                let property = this.sceneProperty;
                if (property != null && property.value != scene.name) {
                    property.value = scene.name;
                }
            } else {
                // Loading the scene it is already in starts it over.
                this.openScene(index);
            }
        }
        return true;
    }

    private movePointer(event: PointerEvent): void {
        let input = this.scene.input;
        input.pointerDeltaX += event.position.x - input.pointerX;
        input.pointerDeltaY += event.position.y - input.pointerY;
        input.pointerX = event.position.x;
        input.pointerY = event.position.y;
    }

    override pointerDown(event: PointerEvent): void {
        let input = this.scene.input;
        // A press is not a move: it must not read as a jump from wherever
        // the pointer last was.
        input.pointerX = event.position.x;
        input.pointerY = event.position.y;
        // Nor is whatever it moved before the press part of the drag: a
        // touch, or a click in a page, arrives with no moves leading to it.
        input.pointerDeltaX = 0;
        input.pointerDeltaY = 0;
        input.pointerDown = true;
        for (let i = 0; i < this.behaviours.length; i++) {
            this.behaviours[i].onPointerDown(input.pointerX, input.pointerY);
        }
        event.hit();
    }

    override pointerMove(event: PointerEvent): void {
        this.movePointer(event);
        let input = this.scene.input;
        for (let i = 0; i < this.behaviours.length; i++) {
            this.behaviours[i].onPointerMove(input.pointerX, input.pointerY);
        }
        event.hit();
    }

    override pointerUp(event: PointerEvent): void {
        this.movePointer(event);
        let input = this.scene.input;
        input.pointerDown = false;
        for (let i = 0; i < this.behaviours.length; i++) {
            this.behaviours[i].onPointerUp(input.pointerX, input.pointerY);
        }
        event.hit();
    }

    override keyboardEvent(event: KeyboardEvent): bool {
        if (event.phase == "repeat") {
            return true;
        }
        let key = <i32>event.key;
        let down = event.phase == "down";
        let held = this.scene.input.held;
        let at = held.indexOf(key);
        if (down && at < 0) {
            held.push(key);
        } else if (!down && at >= 0) {
            held.splice(at, 1);
        }
        for (let i = 0; i < this.behaviours.length; i++) {
            this.behaviours[i].onKey(key, down);
        }
        return true;
    }

    override draw(renderer: Renderer): void {
        let canvas = this.canvas;
        let depthView = this.depthView;
        if (canvas == null || depthView == null) {
            return;
        }
        // The view is rigid: scale on the camera's entity must not skew it.
        let eye = Mat4.identity();
        let cameraEntity = this.cameraEntity;
        if (cameraEntity != null) {
            let m = cameraEntity.world.m;
            for (let c = 0; c < 3; c++) {
                let x = m[c * 4], y = m[c * 4 + 1], z = m[c * 4 + 2];
                let length = Mathf.sqrt(x * x + y * y + z * z);
                if (length < 0.000001) {
                    length = 1;
                }
                eye.m[c * 4] = x / length;
                eye.m[c * 4 + 1] = y / length;
                eye.m[c * 4 + 2] = z / length;
            }
            eye.m[12] = m[12];
            eye.m[13] = m[13];
            eye.m[14] = m[14];
        }
        let view = eye.invertAffine();
        if (view == null) {
            view = Mat4.identity();
        }
        let aspect = <f32>this.width / <f32>this.height;
        let optics = this.camera;
        let focalLength = Mathf.max(optics.focalLength, 1);
        let fov = 2 * Mathf.atan2(SENSOR_HEIGHT / 2, focalLength);
        let viewProj = Mat4.perspective(fov, aspect, optics.near, optics.far) * view;
        let frame = this.frameData;
        viewProj.writeToBuffer(frame, 0);
        writeF32(frame, 16, eye.m[12]);
        writeF32(frame, 17, eye.m[13]);
        writeF32(frame, 18, eye.m[14]);
        writeF32(frame, 19, 1);
        writeF32(frame, 25, this.scene.time);
        // The camera looks along -Z.
        writeF32(frame, 60, -eye.m[8]);
        writeF32(frame, 61, -eye.m[9]);
        writeF32(frame, 62, -eye.m[10]);

        // A thin lens focused at s blurs a point at depth d into a disc of
        // f * f * (d - s) / (N * d * (s - f)) on the sensor. All but
        // (d - s) / d is the same for every point, and is the disc of one
        // infinitely far: here in the widest blur drawn, as the shader has it.
        let blurScale: f32 = 0;
        // No lens focuses nearer than this: at twice its focal length the
        // picture is as large as the thing itself.
        let focus = Mathf.max(optics.focusDistance, focalLength * 0.002);
        if (optics.depthOfField && this.prepareDof()) {
            let disc = focalLength * focalLength / (Mathf.max(optics.aperture, 0.5) * (focus * 1000 - focalLength));
            blurScale = disc / SENSOR_HEIGHT / 2 / MAX_BLUR;
        }
        let blurred = blurScale > 0;
        writeF32(frame, 64, focus);
        writeF32(frame, 65, blurScale);
        // What is behind everything is as far as can be.
        this.sceneColor.clearA = blurred ? Mathf.min(blurScale, 1) * 0.5 + 0.5 : 1;

        let lightCount = 0;
        for (let i = 0; i < this.lights.length; i++) {
            let light = this.lights[i];
            if (!light.entity.shown) {
                continue;
            }
            let m = light.entity.world.m;
            let at = lightCount * 4;
            if (light.point) {
                writeF32(frame, 28 + at, m[12]);
                writeF32(frame, 29 + at, m[13]);
                writeF32(frame, 30 + at, m[14]);
                writeF32(frame, 31 + at, 1);
            } else {
                // A directional light shines along -Z, so the way to it is +Z.
                writeF32(frame, 28 + at, m[8]);
                writeF32(frame, 29 + at, m[9]);
                writeF32(frame, 30 + at, m[10]);
                writeF32(frame, 31 + at, 0);
            }
            writeF32(frame, 44 + at, light.r);
            writeF32(frame, 45 + at, light.g);
            writeF32(frame, 46 + at, light.b);
            writeF32(frame, 47 + at, light.range);
            lightCount++;
        }
        writeF32(frame, 24, <f32>lightCount);
        this.frameUbo.update(0, frame);

        let draws = this.draws;
        for (let i = 0; i < draws.length; i++) {
            let draw = draws[i];
            if (!draw.entity.shown) {
                continue;
            }
            this.bind(draw);
            let data = draw.data;
            (draw.entity.world * draw.part.local).writeToBuffer(data, 0);
            writeF32(data, 16, draw.r);
            writeF32(data, 17, draw.g);
            writeF32(data, 18, draw.b);
            writeF32(data, 19, 1);
            draw.ubo.update(0, data);
        }

        this.passDesc.depthView = depthView;
        let sceneCanvas = this.sceneCanvas;
        let target: GPUCanvas = blurred && sceneCanvas != null ? sceneCanvas : canvas;
        let pass = target.beginRenderPass(this.passDesc);
        let current: GPUPipeline? = null;
        for (let i = 0; i < draws.length; i++) {
            let draw = draws[i];
            let group = draw.group;
            if (!draw.entity.shown || group == null) {
                continue;
            }
            if (draw.pipeline != current) {
                current = draw.pipeline;
                pass.setPipeline(draw.pipeline);
            }
            pass.setBindGroup(0, group);
            pass.setVertexBuffer(0, draw.part.vertices);
            pass.setIndexBuffer(draw.part.indices, <u32>IndexFormat.uint32);
            pass.drawIndexed(draw.part.indexCount);
        }
        pass.finish();
        if (blurred) {
            this.drawDof(canvas);
        }
        renderer.drawImage(canvas.image, this.sampler, BlendMode.srcOver, 1);
    }
}
