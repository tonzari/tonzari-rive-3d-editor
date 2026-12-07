// The hand-editing view: the open scene drawn with three.js, with orbit
// navigation, optional fly navigation, and a transform gizmo on the selection. It approximates the
// runtime's look; the Riv Render panel is the truth.
import { DEFAULT_LENS, type Entity, MESH_RENDERER, cameraOptics, type SceneDoc, fovFromLens, resolvedProps } from "@rive3d/core";
import { GizmoHelper, GizmoViewport, Grid, OrbitControls, TransformControls, useGLTF } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Move3d, Plane, Rotate3d, Scaling } from "lucide-react";
import { Button } from "@/components/ui/button";
import { assetUrl } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  ASSET_DRAG_TYPE, type GizmoMode, applyAsset, componentDef, loadLens, loadMaterial, resolveAsset, select, setFly, setGizmo, setTransform,
  useEditor,
} from "@/store/editor";

const DEG = Math.PI / 180;
/** The three.js object of each entity, for the gizmo and the selection box. */
const objects = new Map<string, THREE.Object3D>();

function Model({ guid, materialRef }: { guid: string; materialRef: unknown }) {
  const gltf = useGLTF(assetUrl(guid));
  const materialAsset = resolveAsset(materialRef);
  const material = useEditor((s) => (materialAsset ? s.materials[materialAsset.guid] : undefined));
  useEffect(() => {
    if (materialAsset) void loadMaterial(materialAsset.guid);
  }, [materialAsset]);

  // Laid out as the runtime samples it: glTF texture coordinates, repeating.
  const textureAsset = resolveAsset(material?.texture);
  const [texture, setTexture] = useState<THREE.Texture | null>(null);
  useEffect(() => {
    if (!textureAsset) {
      setTexture(null);
      return;
    }
    let live = true;
    const loaded = new THREE.TextureLoader().load(assetUrl(textureAsset.guid), (t) => {
      if (live) setTexture(t);
    });
    loaded.colorSpace = THREE.SRGBColorSpace;
    loaded.flipY = false;
    loaded.wrapS = loaded.wrapT = THREE.RepeatWrapping;
    return () => {
      live = false;
      loaded.dispose();
    };
  }, [textureAsset?.guid]);

  // The runtime shades with diffuse light only, so Lambert is the closest
  // stock material; the tint multiplies the model's own colours as it does there.
  const scene = useMemo(() => {
    const tint = material?.color ?? [1, 1, 1];
    const clone = gltf.scene.clone(true);
    clone.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const source = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
      const base = source?.color ?? new THREE.Color(1, 1, 1);
      const color = new THREE.Color().setRGB(tint[0], tint[1], tint[2], THREE.SRGBColorSpace).multiply(base);
      // A material's texture replaces the one that came with the model.
      mesh.material = new THREE.MeshLambertMaterial({ color, map: textureAsset ? texture : (source?.map ?? null) });
    });
    return clone;
  }, [gltf, material, texture, textureAsset?.guid]);
  return <primitive object={scene} />;
}

function CameraGizmo({ props }: { props: Record<string, unknown> }) {
  const ref = useRef<THREE.PerspectiveCamera>(null);
  const helper = useRef<THREE.CameraHelper | null>(null);
  const scene = useThree((s) => s.scene);
  const { width, height } = useEditor((s) => s.project!.manifest.render);
  const lensAsset = resolveAsset(props.lens);
  const lens = useEditor((s) => (lensAsset ? s.lenses[lensAsset.guid] : undefined)) ?? DEFAULT_LENS;
  useEffect(() => {
    if (lensAsset) void loadLens(lensAsset.guid);
  }, [lensAsset]);
  const fov = fovFromLens(cameraOptics(lens, props).focalLength);
  useEffect(() => {
    if (!ref.current) return;
    const h = new THREE.CameraHelper(ref.current);
    helper.current = h;
    scene.add(h);
    return () => {
      scene.remove(h);
      h.dispose();
    };
  }, [scene]);
  useFrame(() => {
    ref.current?.updateProjectionMatrix();
    helper.current?.update();
  });
  // What is in focus, as the frame the camera sees at that distance.
  const focus = Number(props.focusDistance);
  const focusFrame = useMemo(() => {
    const y = Math.tan(THREE.MathUtils.degToRad(fov / 2)) * focus;
    const x = y * (width / height);
    return new THREE.BufferGeometry().setFromPoints([[-x, -y], [x, -y], [x, y], [-x, y]].map(([px, py]) => new THREE.Vector3(px, py, -focus)));
  }, [fov, focus, width, height]);
  useEffect(() => () => focusFrame.dispose(), [focusFrame]);
  // Far is clamped so the frustum drawing stays a readable size.
  return (
    <>
      <perspectiveCamera ref={ref} fov={fov} aspect={width / height} near={Number(props.near)} far={Math.min(Number(props.far), 4)} />
      {props.depthOfField !== false && focus > 0 && (
        <lineLoop geometry={focusFrame} raycast={() => null}>
          <lineBasicMaterial color="#5eead4" transparent opacity={0.7} />
        </lineLoop>
      )}
    </>
  );
}

function LightGizmo({ props }: { props: Record<string, unknown> }) {
  const light = useRef<THREE.DirectionalLight>(null);
  const target = useRef<THREE.Object3D>(null);
  const [r, g, b] = props.color as number[];
  const color = useMemo(() => new THREE.Color(r, g, b), [r, g, b]);
  // three.js divides diffuse light by pi where the runtime does not.
  const intensity = Number(props.intensity) * Math.PI;
  useLayoutEffect(() => {
    if (light.current && target.current) light.current.target = target.current;
  }, []);
  if (props.type === "point") {
    return (
      <>
        <pointLight color={color} intensity={intensity} distance={Number(props.range)} decay={0} />
        <mesh>
          <sphereGeometry args={[0.12, 12, 8]} />
          <meshBasicMaterial color={color} wireframe />
        </mesh>
      </>
    );
  }
  return (
    <>
      <directionalLight ref={light} color={color} intensity={intensity} />
      <object3D ref={target} position={[0, 0, -1]} />
      <mesh>
        <sphereGeometry args={[0.12, 12, 8]} />
        <meshBasicMaterial color={color} wireframe />
      </mesh>
      <arrowHelper args={[new THREE.Vector3(0, 0, -1), new THREE.Vector3(), 0.9, color, 0.2, 0.1]} />
    </>
  );
}

function EntityNode({ entity, scene }: { entity: Entity; scene: SceneDoc }) {
  const children = scene.entities.filter((e) => e.parent === entity.id);
  const { position, rotation, scale } = entity.transform;
  if (!entity.enabled) return null;
  return (
    <group
      ref={(object) => {
        if (object) objects.set(entity.id, object);
        else objects.delete(entity.id);
      }}
      position={position}
      rotation={[rotation[0] * DEG, rotation[1] * DEG, rotation[2] * DEG]}
      scale={scale}
      onClick={(event) => {
        event.stopPropagation();
        select(entity.id);
      }}
    >
      {entity.components.map((component, index) => {
        const def = componentDef(component.type);
        const props = resolvedProps(def, component);
        if (component.type === MESH_RENDERER) {
          const mesh = resolveAsset(props.mesh);
          return mesh ? (
            <Suspense key={index} fallback={null}>
              <Model guid={mesh.guid} materialRef={props.material} />
            </Suspense>
          ) : null;
        }
        if (def?.preview === "camera") return <CameraGizmo key={index} props={props} />;
        if (def?.preview === "light") return <LightGizmo key={index} props={props} />;
        return null;
      })}
      {children.map((child) => <EntityNode key={child.id} entity={child} scene={scene} />)}
    </group>
  );
}

function SelectionBox() {
  const selectedId = useEditor((s) => s.selectedId);
  const helper = useMemo(() => new THREE.Box3Helper(new THREE.Box3(), 0x4d9bff), []);
  useFrame(() => {
    const object = selectedId ? objects.get(selectedId) : undefined;
    helper.visible = false;
    if (!object) return;
    helper.box.setFromObject(object);
    helper.visible = !helper.box.isEmpty();
  });
  return <primitive object={helper} />;
}

function Gizmo() {
  const selectedId = useEditor((s) => s.selectedId);
  const mode = useEditor((s) => s.gizmo);
  // Re-read after the entity's group has mounted.
  const scene = useEditor((s) => s.view);
  const exists = scene?.entities.some((e) => e.id === selectedId && e.enabled);
  const object = selectedId && exists ? objects.get(selectedId) : undefined;
  // An undo can remove the selected entity; its object leaves the graph first.
  if (!selectedId || !object?.parent) return null;
  return (
    <TransformControls
      object={object}
      mode={mode}
      size={0.8}
      onObjectChange={() => {
        const round = (n: number) => Math.round(n * 1000) / 1000;
        setTransform(selectedId, {
          position: object.position.toArray().map(round) as [number, number, number],
          rotation: [object.rotation.x, object.rotation.y, object.rotation.z].map((r) => round(r / DEG)) as [number, number, number],
          scale: object.scale.toArray().map(round) as [number, number, number],
        }, "gizmo");
      }}
    />
  );
}

function SceneContents() {
  // The view, so a prefab instance shows as the entities it stands for.
  const scene = useEditor((s) => s.view);
  if (!scene) return null;
  const [br, bg, bb] = scene.settings.background;
  const [ar, ag, ab] = scene.settings.ambient;
  return (
    <>
      <color attach="background" args={[new THREE.Color().setRGB(br, bg, bb, THREE.SRGBColorSpace)]} />
      <ambientLight color={new THREE.Color(ar, ag, ab)} intensity={Math.PI} />
      {scene.entities.filter((e) => e.parent === null || !scene.entities.some((p) => p.id === e.parent)).map((entity) => (
        <EntityNode key={entity.id} entity={entity} scene={scene} />
      ))}
    </>
  );
}

/** Movement of each fly key: x and z along the camera's axes, y along the world's. */
const FLY_KEYS: Record<string, [number, number, number]> = {
  KeyW: [0, 0, -1], KeyS: [0, 0, 1], KeyA: [-1, 0, 0], KeyD: [1, 0, 0], KeyQ: [0, -1, 0], KeyE: [0, 1, 0],
};
const FLY_SPEED = 5;
const FLY_BOOST = 3;
const LOOK_SPEED = 0.0025;
const PITCH_LIMIT = Math.PI / 2 - 0.01;
/** Orbit navigation without the right-button pan, which flying takes over. */
const FLY_MOUSE_BUTTONS = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY };
const ORBIT_MOUSE_BUTTONS = { ...FLY_MOUSE_BUTTONS, RIGHT: THREE.MOUSE.PAN };

/**
 * Flying, as game editors have it: while the right mouse button is held the
 * mouse looks around and WASD moves, Q and E go down and up, Shift goes faster
 * and the wheel changes the speed. The orbit controls rest for the duration.
 */
function FlyNavigation() {
  const camera = useThree((s) => s.camera);
  const dom = useThree((s) => s.gl.domElement);
  const controls = useThree((s) => s.controls) as unknown as { enabled: boolean; target: THREE.Vector3; update(): void } | null;
  const flight = useRef<{ keys: Set<string>; pivot: number } | null>(null);
  const speed = useRef(FLY_SPEED);

  useEffect(() => {
    if (!controls) return;
    const look = new THREE.Euler(0, 0, 0, "YXZ");
    const start = (event: PointerEvent) => {
      if (event.button !== 2 || flight.current) return;
      // Keys are for flying now, not for a field that was being typed in.
      (document.activeElement as HTMLElement | null)?.blur?.();
      flight.current = { keys: new Set(), pivot: camera.position.distanceTo(controls.target) };
      controls.enabled = false;
      // Locked, the pointer cannot run into the edge of the screen. Looking works without it too.
      try {
        dom.setPointerCapture(event.pointerId);
        void Promise.resolve(dom.requestPointerLock()).catch(() => undefined);
      } catch { /* Not available here. */ }
    };
    const stop = () => {
      if (!flight.current) return;
      // Orbiting carries on about a point as far ahead as its pivot was before.
      controls.target.copy(camera.position).add(camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(flight.current.pivot));
      flight.current = null;
      controls.enabled = true;
      controls.update();
      if (document.pointerLockElement === dom) document.exitPointerLock();
    };
    const onUp = (event: PointerEvent) => {
      if (event.button === 2) stop();
    };
    const onMove = (event: PointerEvent) => {
      if (!flight.current) return;
      look.setFromQuaternion(camera.quaternion);
      look.y -= event.movementX * LOOK_SPEED;
      look.x = THREE.MathUtils.clamp(look.x - event.movementY * LOOK_SPEED, -PITCH_LIMIT, PITCH_LIMIT);
      look.z = 0;
      camera.quaternion.setFromEuler(look);
    };
    const onWheel = (event: WheelEvent) => {
      if (!flight.current) return;
      event.preventDefault();
      speed.current = THREE.MathUtils.clamp(speed.current * Math.exp(-event.deltaY * 0.002), 0.2, 200);
    };
    // Capturing, so a fly key does not also reach the editor's shortcuts (W, E).
    const onKeyDown = (event: KeyboardEvent) => {
      if (!flight.current || event.metaKey || event.ctrlKey) return;
      flight.current.keys.add(event.code);
      if (event.code in FLY_KEYS) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const onKeyUp = (event: KeyboardEvent) => flight.current?.keys.delete(event.code);
    const onContextMenu = (event: Event) => event.preventDefault();

    dom.addEventListener("pointerdown", start);
    dom.addEventListener("pointermove", onMove);
    dom.addEventListener("pointerup", onUp);
    dom.addEventListener("pointercancel", stop);
    dom.addEventListener("wheel", onWheel, { passive: false });
    dom.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", stop);
    return () => {
      stop();
      dom.removeEventListener("pointerdown", start);
      dom.removeEventListener("pointermove", onMove);
      dom.removeEventListener("pointerup", onUp);
      dom.removeEventListener("pointercancel", stop);
      dom.removeEventListener("wheel", onWheel);
      dom.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", stop);
    };
  }, [camera, dom, controls]);

  const move = useMemo(() => new THREE.Vector3(), []);
  useFrame((_, delta) => {
    const keys = flight.current?.keys;
    if (!keys?.size) return;
    let rise = 0;
    move.set(0, 0, 0);
    for (const code of keys) {
      const axis = FLY_KEYS[code];
      if (!axis) continue;
      move.x += axis[0];
      move.z += axis[2];
      rise += axis[1];
    }
    move.applyQuaternion(camera.quaternion);
    move.y += rise;
    if (move.lengthSq() === 0) return;
    const boost = keys.has("ShiftLeft") || keys.has("ShiftRight") ? FLY_BOOST : 1;
    // A long frame, as after a stall, should not throw the camera across the scene.
    camera.position.addScaledVector(move.normalize(), speed.current * boost * Math.min(delta, 0.1));
  });
  return null;
}

const GIZMOS: Array<{ mode: GizmoMode; icon: typeof Move3d; label: string; key: string }> = [
  { mode: "translate", icon: Move3d, label: "Move", key: "W" },
  { mode: "rotate", icon: Rotate3d, label: "Rotate", key: "E" },
  { mode: "scale", icon: Scaling, label: "Scale", key: "R" },
];

/** Which gizmo the selection gets, in the corner of the view. */
function GizmoPicker() {
  const gizmo = useEditor((s) => s.gizmo);
  return (
    <div className="flex gap-0.5 rounded-md border bg-panel/90 p-0.5 shadow-sm">
      {GIZMOS.map(({ mode, icon: Icon, label, key }) => (
        <Button
          key={mode}
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-pressed={gizmo === mode}
          title={`${label} (${key})`}
          className={cn(gizmo === mode && "bg-accent text-foreground")}
          onClick={() => setGizmo(mode)}
        >
          <Icon />
        </Button>
      ))}
    </div>
  );
}

const FLY_HELP = "Hold the right mouse button to look, W A S D to move, Q and E for down and up, Shift to go faster, wheel to change speed";

/** Whether the right mouse button flies. */
function FlyToggle() {
  const fly = useEditor((s) => s.fly);
  return (
    <div className="flex rounded-md border bg-panel/90 p-0.5 shadow-sm">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Fly navigation"
        aria-pressed={fly}
        title={`Fly navigation. ${FLY_HELP}.`}
        className={cn(fly && "bg-accent text-foreground")}
        onClick={() => setFly(!fly)}
      >
        <Plane />
      </Button>
    </div>
  );
}

export function SceneView() {
  const fly = useEditor((s) => s.fly);
  return (
    <div
      className="relative h-full w-full"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes(ASSET_DRAG_TYPE)) event.preventDefault();
      }}
      onDrop={(event) => {
        const guid = event.dataTransfer.getData(ASSET_DRAG_TYPE);
        if (guid) void applyAsset(guid);
      }}
    >
      <Canvas flat camera={{ position: [7, 5.5, 10], fov: 45, near: 0.05, far: 2000 }} onPointerMissed={() => select(null)}>
        <SceneContents />
        <Grid infiniteGrid cellSize={1} sectionSize={5} cellColor="#3a3d44" sectionColor="#50545c" fadeDistance={60} position={[0, -0.001, 0]} />
        <SelectionBox />
        <Gizmo />
        <OrbitControls makeDefault target={[0, 1, 0]} mouseButtons={fly ? FLY_MOUSE_BUTTONS : ORBIT_MOUSE_BUTTONS} />
        {fly && <FlyNavigation />}
        <GizmoHelper alignment="top-right" margin={[56, 56]}>
          <GizmoViewport labelColor="#111" axisHeadScale={0.9} />
        </GizmoHelper>
      </Canvas>
      <div className="absolute top-2 left-2 z-10 flex gap-1.5">
        <GizmoPicker />
        <FlyToggle />
      </div>
      {fly && (
        <div className="pointer-events-none absolute bottom-2 left-2 z-10 rounded-md border bg-panel/90 px-2 py-1 text-xs text-muted-foreground shadow-sm">
          Fly: hold right mouse · WASD move · Q/E down/up · Shift faster · wheel speed
        </div>
      )}
    </div>
  );
}
