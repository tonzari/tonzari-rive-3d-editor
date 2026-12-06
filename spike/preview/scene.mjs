// The spike's stand-in for the editor's scene document, and its packing into
// the blob the Rive runtime script reads (layout in rive-project/main.as).

export const HEADER_FLOATS = 8;
export const ENTITY_FLOATS = 16;

export function defaultScene() {
  return {
    camera: { eye: [5, 4, 7], target: [0, 0.5, 0], fov: 50 },
    entities: [
      { name: "Ground", position: [0, -0.1, 0], rotation: [0, 0, 0], scale: [10, 0.2, 10], color: [0.25, 0.27, 0.3], spin: 0 },
      { name: "Cube", position: [0, 1, 0], rotation: [0, 0, 0], scale: [1.5, 1.5, 1.5], color: [0.95, 0.45, 0.15], spin: 0.8 },
      { name: "Pillar", position: [-2.5, 1.25, -1], rotation: [0, 0.4, 0], scale: [0.8, 2.5, 0.8], color: [0.2, 0.6, 0.95], spin: 0 },
      { name: "Block", position: [2.4, 0.5, 1.2], rotation: [0, -0.3, 0], scale: [1.2, 1, 1.2], color: [0.35, 0.8, 0.45], spin: -0.4 },
    ],
  };
}

export function packScene(scene) {
  const floats = new Float32Array(HEADER_FLOATS + scene.entities.length * ENTITY_FLOATS);
  floats[0] = scene.entities.length;
  floats.set(scene.camera.eye, 1);
  floats.set(scene.camera.target, 4);
  floats[7] = scene.camera.fov;
  scene.entities.forEach((e, i) => {
    const at = HEADER_FLOATS + i * ENTITY_FLOATS;
    floats.set(e.position, at);
    floats.set(e.rotation, at + 3);
    floats.set(e.scale, at + 6);
    floats.set(e.color, at + 9);
    floats[at + 12] = e.spin;
  });
  return Buffer.from(floats.buffer);
}
