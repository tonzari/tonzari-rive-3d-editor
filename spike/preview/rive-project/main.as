// Preview spike runtime: draws the cubes described by the `scene` blob into a
// GPU canvas with a depth buffer. Dragging the pointer orbits the camera.
//
// scene.bin layout, little-endian f32:
//   header (8):  count, eye xyz, target xyz, fovY degrees
//   entity (16): position xyz, euler rotation xyz (radians), scale xyz,
//                colour rgb, spin (radians per second about y), 3 unused
import { Layout, Context } from "rive/host";
import { Renderer } from "rive/renderer";
import { BlendMode } from "rive/paint";
import { ImageSampler, ImageWrap, ImageFilter } from "rive/image";
import { PointerEvent } from "rive/events";
import { Mat4 } from "rive/mat4";
import {
    GPUBuffer, GPUTexture, GPUTextureDesc, GPUTextureView, GPUPipeline,
    GPUPipelineDesc, GPUColorTargetDesc, GPUVertexAttribute,
    GPUVertexBufferLayout, GPUDepthStencilDesc, GPUBindGroup, GPUBindGroupUBO,
    GPUColorAttachment, GPUPassDesc, GPUCanvas,
} from "rive/gpu";
import {
    BufferUsage, TextureFormat, VertexFormat, CullMode, CompareFunction,
    IndexFormat, LoadOp, StoreOp,
} from "rive/gpu_enums";

const HEADER_FLOATS: i32 = 8;
const ENTITY_FLOATS: i32 = 16;
const UBO_BYTES: u32 = 144;

class Entity {
    px: f32 = 0; py: f32 = 0; pz: f32 = 0;
    rx: f32 = 0; ry: f32 = 0; rz: f32 = 0;
    sx: f32 = 1; sy: f32 = 1; sz: f32 = 1;
    r: f32 = 1; g: f32 = 1; b: f32 = 1;
    spin: f32 = 0;
    ubo: GPUBuffer = new GPUBuffer(BufferUsage.uniform, UBO_BYTES);
    group: GPUBindGroup? = null;
}

function readF32(data: ArrayBuffer, index: i32): f32 {
    return load<f32>(changetype<usize>(data) + <usize>index * 4);
}

function writeF32(data: ArrayBuffer, index: i32, value: f32): void {
    store<f32>(changetype<usize>(data) + <usize>index * 4, value);
}

export class Main extends Layout {
    canvas: GPUCanvas? = null;
    depth: GPUTexture? = null;
    depthView: GPUTextureView? = null;
    pipeline: GPUPipeline? = null;
    vertices: GPUBuffer? = null;
    indices: GPUBuffer? = null;
    entities: Array<Entity> = [];
    sampler: ImageSampler = ImageSampler(ImageWrap.clamp, ImageWrap.clamp, ImageFilter.bilinear);
    scratch: ArrayBuffer = new ArrayBuffer(UBO_BYTES);
    passDesc: GPUPassDesc = new GPUPassDesc();

    width: u32 = 960;
    height: u32 = 540;
    time: f32 = 0;

    // Orbit camera around the target.
    tx: f32 = 0; ty: f32 = 0; tz: f32 = 0;
    yaw: f32 = 0;
    pitch: f32 = 0.4;
    distance: f32 = 8;
    fov: f32 = 0.9;
    dragging: bool = false;
    lastX: f32 = 0;
    lastY: f32 = 0;

    override init(context: Context): bool {
        let shader = context.shader("mesh");
        let canvas = context.gpuCanvas(this.width, this.height);
        if (shader == null || canvas == null) {
            context.log("no shader or no GPU canvas");
            return false;
        }
        this.canvas = canvas;
        this.makeDepth();
        this.makeCube();

        let layout = new GPUVertexBufferLayout();
        layout.stride = 24;
        layout.attributes = [
            new GPUVertexAttribute(VertexFormat.float3, 0, 0),
            new GPUVertexAttribute(VertexFormat.float3, 1, 12),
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
        desc.colorTargets = [color];
        desc.vertexBuffers = [layout];
        desc.depthStencil = depth;
        desc.cullMode = CullMode.back;
        let pipeline = new GPUPipeline(desc);
        this.pipeline = pipeline;

        let attachment = new GPUColorAttachment();
        attachment.loadOp = LoadOp.clear;
        attachment.storeOp = StoreOp.store;
        attachment.clearR = 0.078;
        attachment.clearG = 0.086;
        attachment.clearB = 0.102;
        this.passDesc.color = [attachment];
        this.passDesc.depthLoadOp = LoadOp.clear;
        this.passDesc.depthStoreOp = StoreOp.discard;

        let blob = context.blob("scene");
        if (blob == null) {
            context.log("no scene blob");
            return false;
        }
        this.loadScene(blob.toArrayBuffer(), pipeline);
        return true;
    }

    private loadScene(data: ArrayBuffer, pipeline: GPUPipeline): void {
        let count = <i32>readF32(data, 0);
        let ex = readF32(data, 1), ey = readF32(data, 2), ez = readF32(data, 3);
        this.tx = readF32(data, 4);
        this.ty = readF32(data, 5);
        this.tz = readF32(data, 6);
        this.fov = readF32(data, 7) * Mathf.PI / 180;
        let dx = ex - this.tx, dy = ey - this.ty, dz = ez - this.tz;
        this.distance = Mathf.sqrt(dx * dx + dy * dy + dz * dz);
        this.yaw = Mathf.atan2(dx, dz);
        this.pitch = Mathf.asin(dy / this.distance);

        let layout = pipeline.getBindGroupLayout(0);
        for (let i = 0; i < count; i++) {
            let at = HEADER_FLOATS + i * ENTITY_FLOATS;
            let e = new Entity();
            e.px = readF32(data, at); e.py = readF32(data, at + 1); e.pz = readF32(data, at + 2);
            e.rx = readF32(data, at + 3); e.ry = readF32(data, at + 4); e.rz = readF32(data, at + 5);
            e.sx = readF32(data, at + 6); e.sy = readF32(data, at + 7); e.sz = readF32(data, at + 8);
            e.r = readF32(data, at + 9); e.g = readF32(data, at + 10); e.b = readF32(data, at + 11);
            e.spin = readF32(data, at + 12);
            e.group = new GPUBindGroup(layout, [new GPUBindGroupUBO(0, e.ubo)]);
            this.entities.push(e);
        }
    }

    private makeDepth(): void {
        let desc = new GPUTextureDesc();
        desc.width = this.width;
        desc.height = this.height;
        desc.format = TextureFormat.depth32float;
        desc.renderTarget = true;
        let depth = new GPUTexture(desc);
        this.depth = depth;
        this.depthView = depth.view();
    }

    // A unit cube centred on the origin: 24 vertices of position and normal,
    // 36 indices, counter clockwise seen from outside.
    private makeCube(): void {
        // Per face: normal, then the two tangent axes with u x v = normal.
        let faces: StaticArray<f32> = [
            1, 0, 0,   0, 1, 0,   0, 0, 1,
            -1, 0, 0,  0, 0, 1,   0, 1, 0,
            0, 1, 0,   0, 0, 1,   1, 0, 0,
            0, -1, 0,  1, 0, 0,   0, 0, 1,
            0, 0, 1,   1, 0, 0,   0, 1, 0,
            0, 0, -1,  0, 1, 0,   1, 0, 0,
        ];
        let vertexData = new ArrayBuffer(24 * 24);
        let indexData = new ArrayBuffer(36 * 2);
        for (let f = 0; f < 6; f++) {
            let nx = faces[f * 9], ny = faces[f * 9 + 1], nz = faces[f * 9 + 2];
            let ux = faces[f * 9 + 3], uy = faces[f * 9 + 4], uz = faces[f * 9 + 5];
            let vx = faces[f * 9 + 6], vy = faces[f * 9 + 7], vz = faces[f * 9 + 8];
            for (let c = 0; c < 4; c++) {
                let su: f32 = (c == 1 || c == 2) ? 0.5 : -0.5;
                let sv: f32 = (c >= 2) ? 0.5 : -0.5;
                let at = (f * 4 + c) * 6;
                writeF32(vertexData, at, nx * 0.5 + ux * su + vx * sv);
                writeF32(vertexData, at + 1, ny * 0.5 + uy * su + vy * sv);
                writeF32(vertexData, at + 2, nz * 0.5 + uz * su + vz * sv);
                writeF32(vertexData, at + 3, nx);
                writeF32(vertexData, at + 4, ny);
                writeF32(vertexData, at + 5, nz);
            }
            let base = <u16>(f * 4);
            let ip = changetype<usize>(indexData) + <usize>f * 12;
            store<u16>(ip, base);
            store<u16>(ip, base + 1, 2);
            store<u16>(ip, base + 2, 4);
            store<u16>(ip, base, 6);
            store<u16>(ip, base + 2, 8);
            store<u16>(ip, base + 3, 10);
        }
        this.vertices = new GPUBuffer(BufferUsage.vertex, 24 * 24, vertexData);
        this.indices = new GPUBuffer(BufferUsage.index, 36 * 2, indexData);
    }

    override resize(width: f64, height: f64, scale: f64): void {
        let w = <u32>Math.max(1, Math.round(width));
        let h = <u32>Math.max(1, Math.round(height));
        if (w == this.width && h == this.height) {
            return;
        }
        this.width = w;
        this.height = h;
        let canvas = this.canvas;
        if (canvas != null) {
            canvas.resize(w, h);
            this.makeDepth();
        }
    }

    override advance(seconds: f64): bool {
        this.time += <f32>seconds;
        return true;
    }

    override pointerDown(event: PointerEvent): void {
        this.dragging = true;
        this.lastX = event.position.x;
        this.lastY = event.position.y;
        event.hit();
    }

    override pointerMove(event: PointerEvent): void {
        if (!this.dragging) {
            return;
        }
        let x = event.position.x, y = event.position.y;
        this.yaw -= (x - this.lastX) * 0.01;
        this.pitch += (y - this.lastY) * 0.01;
        this.pitch = Mathf.max(-1.5, Mathf.min(1.5, this.pitch));
        this.lastX = x;
        this.lastY = y;
        event.hit();
    }

    override pointerUp(event: PointerEvent): void {
        this.dragging = false;
        event.hit();
    }

    override draw(renderer: Renderer): void {
        let canvas = this.canvas;
        let pipeline = this.pipeline;
        let vertices = this.vertices;
        let indices = this.indices;
        let depthView = this.depthView;
        if (canvas == null || pipeline == null || vertices == null || indices == null || depthView == null) {
            return;
        }
        let cp = Mathf.cos(this.pitch);
        let ex = this.tx + this.distance * cp * Mathf.sin(this.yaw);
        let ey = this.ty + this.distance * Mathf.sin(this.pitch);
        let ez = this.tz + this.distance * cp * Mathf.cos(this.yaw);
        let aspect = <f32>this.width / <f32>this.height;
        let proj = Mat4.perspective(this.fov, aspect, 0.1, 200);
        let view = Mat4.lookAt(ex, ey, ez, this.tx, this.ty, this.tz, 0, 1, 0);
        let viewProj = proj * view;

        let scratch = this.scratch;
        let entities = this.entities;
        for (let i = 0; i < entities.length; i++) {
            let e = entities[i];
            let model = Mat4.fromTranslation(e.px, e.py, e.pz)
                * Mat4.fromRotationY(e.ry + e.spin * this.time)
                * Mat4.fromRotationX(e.rx)
                * Mat4.fromRotationZ(e.rz)
                * Mat4.fromScale(e.sx, e.sy, e.sz);
            (viewProj * model).writeToBuffer(scratch, 0);
            model.writeToBuffer(scratch, 64);
            writeF32(scratch, 32, e.r);
            writeF32(scratch, 33, e.g);
            writeF32(scratch, 34, e.b);
            writeF32(scratch, 35, 1);
            e.ubo.update(0, scratch);
        }

        this.passDesc.depthView = depthView;
        let pass = canvas.beginRenderPass(this.passDesc);
        pass.setPipeline(pipeline);
        pass.setVertexBuffer(0, vertices);
        pass.setIndexBuffer(indices, <u32>IndexFormat.uint16);
        for (let i = 0; i < entities.length; i++) {
            let group = entities[i].group;
            if (group != null) {
                pass.setBindGroup(0, group);
                pass.drawIndexed(36);
            }
        }
        pass.finish();
        renderer.drawImage(canvas.image, this.sampler, BlendMode.srcOver, 1);
    }
}
