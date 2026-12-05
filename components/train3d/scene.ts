import * as THREE from "three";
import { CSS2DObject, CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import type { Level } from "@/lib/schemas";

/**
 * Line-art, top-down model of a 3-car Pune-Metro-style train (DMC – TC – DMC) at a side platform.
 * Flat fills + black outlines (illustration style), fixed orthographic camera looking straight down,
 * tilted slightly towards the platform so the door side reads. Roof view only — no interior.
 *
 * Modelled in metres: ~21 m car bodies, 2.9 m wide, 4 double-leaf doors per side, sloped cab noses,
 * roof-mounted AC units with grilles and fans, roof hatches, gangway bellows, 750 V DC third rail
 * (no pantograph). Door status shows on the door leaves, on the roof-edge door lamps and as
 * markings on the platform: green = board here, yellow = room to stand, red = crowded.
 */
export const DIM = {
  L: 21,
  N: 1.8,
  G: 0.8,
  W: 2.9,
  SKIRT: 0.95,
  FLOOR: 1.1,
  STRIPE0: 1.9,
  STRIPE1: 2.05,
  WIN1: 3.05,
  EAVE: 3.3,
  CROWN: 0.4,
  DOOR_W: 1.4,
} as const;

/** 4 doors per side, evenly spaced along the car. */
export const DOOR_FRACTIONS = [0.125, 0.375, 0.625, 0.875] as const;

const { L, N, G, W, SKIRT, FLOOR, STRIPE0, STRIPE1, WIN1, EAVE, CROWN, DOOR_W } = DIM;
const TOTAL = 3 * L + 2 * G + 2 * N;
const DOOR_X = DOOR_FRACTIONS.map((f) => (f - 0.5) * L);
const PLATFORM_Z = W / 2 + 0.14;
const PLATFORM_D = 6;

const C = {
  ink: 0x141416,
  body: 0xffffff,
  roof: 0xf7f7f8,
  roofSlope: 0xe7e7ea,
  band: 0x1c1c1f,
  glass: 0x46464d,
  stripe: 0x7e5fb5,
  ac: 0xe0e0e4,
  acTop: 0xd2d2d7,
  fan: 0xbdbdc4,
  bellows: 0x4a4a51,
  bellowsLight: 0x6b6b73,
  deck: 0xededef,
  sleeper: 0xd6d6db,
  rail: 0x8f8f97,
  thirdRail: 0xc9c9cf,
  platform: 0xf3f3f4,
  tactile: 0xf2d675,
  bench: 0xdcdce1,
  green: 0x3fbf62,
  yellow: 0xf2c14e,
  red: 0xec5f57,
  door: 0xf4f4f5,
};

export type DoorStatus = "recommended" | "standing" | "crowded";

export interface CoachViewState {
  coach_no: number;
  level: Level;
  load_pct: number;
  seats_free: number;
  seats_total: number;
  people: number;
  live: boolean;
  doors: Array<{ index: number; status: DoorStatus; standing_near: number; free_seats_near: number }>;
}

export interface TrainViewState {
  coaches: CoachViewState[];
  activeCoach: number | null;
  destination: string;
  stationName?: string;
  recommended: { coach_no: number; door_index: number; free_seats_near: number } | null;
}

export interface TrainScene {
  update(s: TrainViewState): void;
  dispose(): void;
}

interface Options {
  reducedMotion: boolean;
  /** "full": whole train in frame (dashboard). "hero": tighter crop, rear coach runs off-frame (landing). */
  framing: "full" | "hero";
  /** Small "Coach n" tags + "Front →" label (dashboard). */
  coachTags: boolean;
  /** Hover tooltips + click-to-select. */
  interactive: boolean;
  onSelect?: (coachNo: number) => void;
}

const STATUS_HEX: Record<DoorStatus, number> = { recommended: C.green, standing: C.yellow, crowded: C.red };

/** Throws if WebGL is unavailable — callers render a 2D fallback. */
export function createTrainScene(host: HTMLElement, opts: Options): TrainScene {
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const texs: THREE.Texture[] = [];
  const g = <T extends THREE.BufferGeometry>(x: T) => (geos.push(x), x);
  /** Flat, unlit fill (vector-illustration look); pushed back so outlines always win the depth test. */
  const flat = (color: number, extra: THREE.MeshBasicMaterialParameters = {}) => {
    const m = new THREE.MeshBasicMaterial({ color, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, ...extra });
    mats.push(m);
    return m;
  };

  /* ----------------------------- renderer ----------------------------- */
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setClearColor(0x000000, 0);
  Object.assign(renderer.domElement.style, { display: "block", width: "100%", height: "100%" });
  renderer.domElement.setAttribute("aria-hidden", "true");
  host.appendChild(renderer.domElement);

  const labels = new CSS2DRenderer();
  Object.assign(labels.domElement.style, { position: "absolute", inset: "0", pointerEvents: "none" });
  host.appendChild(labels.domElement);

  const tip = document.createElement("div");
  tip.className =
    "pointer-events-none absolute z-10 hidden min-w-[150px] rounded-xl border border-black/5 bg-white/95 px-3 py-2 text-xs text-zinc-800 shadow-float backdrop-blur";
  host.appendChild(tip);

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 500);

  /* ------------------------------ outlines ------------------------------ */
  const ink = new LineMaterial({ color: C.ink, linewidth: 1.4, worldUnits: false });
  const fine = new LineMaterial({ color: 0x7c7c85, linewidth: 1, worldUnits: false });
  mats.push(ink, fine);
  const lineCache = new Map<THREE.BufferGeometry, LineSegmentsGeometry>();
  /** Attach black edge lines to a mesh (shared per geometry). */
  const outline = (mesh: THREE.Mesh, mat: LineMaterial = ink, threshold = 28) => {
    let lg = lineCache.get(mesh.geometry);
    if (!lg) {
      const eg = new THREE.EdgesGeometry(mesh.geometry, threshold);
      lg = g(new LineSegmentsGeometry().fromEdgesGeometry(eg));
      eg.dispose();
      lineCache.set(mesh.geometry, lg);
    }
    mesh.add(new LineSegments2(lg, mat));
    return mesh;
  };

  const unitBox = g(new THREE.BoxGeometry(1, 1, 1));
  /** Outlined box: w (x, along the train) × h (y, up) × d (z, across). */
  const box = (
    parent: THREE.Object3D,
    mat: THREE.Material,
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    line: LineMaterial | null = ink,
  ) => {
    const mesh = new THREE.Mesh(unitBox, mat);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    if (line) outline(mesh, line);
    return mesh;
  };

  const textTexture = (w: number, h: number) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    texs.push(t);
    return { t, c, ctx: c.getContext("2d")! };
  };

  const M = {
    body: flat(C.body),
    roof: flat(C.roof),
    roofSlope: flat(C.roofSlope),
    band: flat(C.band),
    glass: flat(C.glass),
    stripe: flat(C.stripe),
    ac: flat(C.ac),
    acTop: flat(C.acTop),
    fan: flat(C.fan),
    bellows: flat(C.bellows),
    bellowsLight: flat(C.bellowsLight),
    deck: flat(C.deck),
    sleeper: flat(C.sleeper),
    rail: flat(C.rail),
    thirdRail: flat(C.thirdRail),
    platform: flat(C.platform),
    tactile: flat(C.tactile),
    bench: flat(C.bench),
    white: flat(0xffffff),
    head: flat(0xfff7d6),
    tail: flat(0xff5a5a),
    hit: new THREE.MeshBasicMaterial({ visible: false }),
  };
  mats.push(M.hit);

  const root = new THREE.Group();
  scene.add(root);

  /* --------------------------- track & platform --------------------------- */
  const deckLen = TOTAL + 24;
  box(root, M.deck, deckLen, 0.3, 4.4, 0, -0.35, -0.5);
  {
    const n = Math.floor((deckLen - 1) / 0.65);
    const sleepers = new THREE.InstancedMesh(unitBox, M.sleeper, n);
    const mtx = new THREE.Matrix4();
    for (let i = 0; i < n; i++) {
      mtx.compose(new THREE.Vector3(-deckLen / 2 + 0.6 + i * 0.65, -0.14, 0), new THREE.Quaternion(), new THREE.Vector3(0.26, 0.1, 2.4));
      sleepers.setMatrixAt(i, mtx);
    }
    root.add(sleepers);
  }
  for (const z of [-0.7175, 0.7175]) box(root, M.rail, deckLen - 0.6, 0.15, 0.08, 0, -0.06, z);
  box(root, M.thirdRail, deckLen - 0.6, 0.06, 0.32, 0, 0.12, -1.6); // third-rail cover board
  box(root, M.rail, deckLen - 0.6, 0.12, 0.08, 0, 0.0, -1.6, null);

  const platLen = TOTAL + 14;
  const platTop = FLOOR - 0.02;
  box(root, M.platform, platLen, platTop + 0.5, PLATFORM_D, 0, (platTop - 0.5) / 2, PLATFORM_Z + PLATFORM_D / 2);
  box(root, M.white, platLen, 0.01, 0.08, 0, platTop + 0.006, PLATFORM_Z + 0.06, null); // edge line
  box(root, M.tactile, platLen - 0.4, 0.01, 0.55, 0, platTop + 0.006, PLATFORM_Z + 0.55, fine);
  // benches + columns along the back of the platform
  for (let x = -platLen / 2 + 8; x < platLen / 2 - 4; x += 12) {
    box(root, M.bench, 2.4, 0.45, 0.6, x, platTop + 0.22, PLATFORM_Z + PLATFORM_D - 1.1);
    const col = new THREE.Mesh(g(new THREE.CylinderGeometry(0.28, 0.28, 0.6, 24)), M.bench);
    col.position.set(x + 6, platTop + 0.3, PLATFORM_Z + PLATFORM_D - 0.9);
    root.add(outline(col));
  }
  // painted station name on the platform floor
  const nameTex = textTexture(2048, 160);
  const nameMat = new THREE.MeshBasicMaterial({ map: nameTex.t, transparent: true, depthWrite: false });
  mats.push(nameMat);
  const namePlane = new THREE.Mesh(g(new THREE.PlaneGeometry(26, 2.03)), nameMat);
  namePlane.rotation.x = -Math.PI / 2;
  namePlane.position.set(0, platTop + 0.012, PLATFORM_Z + PLATFORM_D - 2.6);
  root.add(namePlane);

  /* ------------------------------- cars ------------------------------- */
  interface Car {
    coachNo: number;
    group: THREE.Group;
    leaves: THREE.MeshBasicMaterial[];
    lamps: THREE.MeshBasicMaterial[];
    markers: THREE.MeshBasicMaterial[];
    roofMat: THREE.MeshBasicMaterial;
    tag?: HTMLDivElement;
    hit: THREE.Mesh;
    doorHits: THREE.Mesh[];
    board?: ReturnType<typeof textTexture>;
  }
  const cars: Car[] = [];

  const segEdges = [-L / 2, ...DOOR_X.flatMap((x) => [x - DOOR_W / 2, x + DOOR_W / 2]), L / 2];
  const segments: Array<[number, number]> = [];
  for (let i = 0; i < segEdges.length; i += 2) segments.push([segEdges[i], segEdges[i + 1]]);

  const slopeW = 0.62;
  const slopeAng = Math.atan2(CROWN, slopeW);
  const slopeLen = Math.hypot(CROWN, slopeW);

  /** Thin detail lines (panel seams, gutters) as one fat-line geometry. */
  function detailLines(parent: THREE.Object3D, segs: number[]) {
    const lg = g(new LineSegmentsGeometry().setPositions(segs));
    parent.add(new LineSegments2(lg, fine));
  }

  /** Roof (centre panel + two curved-edge slopes) over [x0, x1], with panel seams and rain gutters. */
  function roof(parent: THREE.Object3D, x0: number, x1: number, panel: THREE.Material = M.roof, seams = true) {
    const len = x1 - x0;
    const cx = (x0 + x1) / 2;
    const top = EAVE + CROWN;
    box(parent, panel, len, 0.08, W - 2 * slopeW, cx, top - 0.04, 0);
    for (const s of [1, -1]) {
      const m = box(parent, M.roofSlope, len, 0.06, slopeLen, cx, EAVE + CROWN / 2, s * (W / 2 - slopeW / 2));
      m.rotation.x = s * slopeAng;
    }
    const segs: number[] = [];
    const hz = W / 2 - slopeW;
    // rain gutters just inside the roof edge
    for (const s of [1, -1]) segs.push(x0 + 0.1, EAVE + 0.06, s * (W / 2 - 0.08), x1 - 0.1, EAVE + 0.06, s * (W / 2 - 0.08));
    // transverse panel seams every ~1.75 m
    if (seams) for (let x = x0 + 1.75; x < x1 - 0.5; x += 1.75) segs.push(x, top + 0.002, -hz, x, top + 0.002, hz);
    detailLines(parent, segs);
  }

  /** Plan-shaped extrusion (x along the train, z across) rising from y0 to y1. */
  function planSlab(parent: THREE.Object3D, shape: THREE.Shape, y0: number, y1: number, mat: THREE.Material) {
    const geo = g(new THREE.ExtrudeGeometry(shape, { depth: y1 - y0, bevelEnabled: false, curveSegments: 12 }));
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, y0, 0);
    const mesh = new THREE.Mesh(geo, mat);
    parent.add(outline(mesh, ink, 35));
    return mesh;
  }

  const noseShape = (len: number, halfW: number, r: number) => {
    const s = new THREE.Shape();
    s.moveTo(0, -halfW);
    s.lineTo(len - r, -halfW);
    s.quadraticCurveTo(len, -halfW, len, -halfW + r);
    s.lineTo(len, halfW - r);
    s.quadraticCurveTo(len, halfW, len - r, halfW);
    s.lineTo(0, halfW);
    s.closePath();
    return s;
  };

  function buildNose(parent: THREE.Group, front: boolean, roofMat: THREE.Material): Car["board"] {
    const nose = new THREE.Group();
    nose.position.x = front ? L / 2 : -L / 2;
    if (!front) nose.rotation.y = Math.PI;
    parent.add(nose);
    // lower body + waist stripe follow a rounded plan
    planSlab(nose, noseShape(N, W / 2, 0.75), SKIRT, STRIPE0, M.body);
    planSlab(nose, noseShape(N - 0.06, W / 2, 0.72), STRIPE0, STRIPE1, M.stripe);
    // raked windscreen (side-profile extrusion), narrower than the body: white A-pillars either side
    const ws = new THREE.Shape([new THREE.Vector2(0, STRIPE1), new THREE.Vector2(N - 0.12, STRIPE1), new THREE.Vector2(N - 0.9, EAVE), new THREE.Vector2(0, EAVE)]);
    for (const [mat, depth] of [
      [M.body, W - 0.16],
      [M.band, W - 0.7],
    ] as const) {
      const geo = g(new THREE.ExtrudeGeometry(ws, { depth, bevelEnabled: false }));
      geo.translate(0, 0, -depth / 2);
      const mesh = new THREE.Mesh(geo, mat);
      if (mat === M.band) mesh.position.y = 0.012;
      if (mat === M.band) mesh.position.x = 0.01;
      nose.add(outline(mesh));
    }
    // cab roof continues the car roof, ending at the top of the windscreen
    roof(nose, -0.02, N - 0.9, roofMat);
    // head / tail lights + coupler cover
    for (const z of [-0.9, 0.9]) box(nose, front ? M.head : M.tail, 0.08, 0.16, 0.42, N - 0.02, 1.5, z);
    box(nose, M.band, 0.2, 0.25, 0.7, N + 0.02, SKIRT + 0.1, 0);
    // LED destination board just below the roof line
    const board = textTexture(512, 96);
    const bm = new THREE.MeshBasicMaterial({ map: board.t });
    mats.push(bm);
    const slope = Math.atan2(EAVE - STRIPE1, 0.78);
    const plane = new THREE.Mesh(g(new THREE.PlaneGeometry(1.3, 0.24)), bm);
    const t = 0.8;
    plane.position.set(N - 0.12 - t * 0.78 + Math.sin(slope) * 0.03, STRIPE1 + t * (EAVE - STRIPE1) + Math.cos(slope) * 0.03, 0);
    plane.rotation.set(0, Math.PI / 2, 0);
    plane.rotateOnWorldAxis(new THREE.Vector3(0, 0, 1), Math.PI / 2 - slope);
    nose.add(plane);
    return board;
  }

  for (let ci = 0; ci < 3; ci++) {
    const coachNo = ci + 1;
    const group = new THREE.Group();
    group.position.x = (1 - ci) * (L + G); // coach 1 = front (+x, right of screen)
    root.add(group);
    const cab = coachNo === 1 ? 1 : coachNo === 3 ? -1 : 0;

    const roofMat = flat(C.roof);
    const leaves: THREE.MeshBasicMaterial[] = [];
    const lamps: THREE.MeshBasicMaterial[] = [];
    const markers: THREE.MeshBasicMaterial[] = [];
    const doorHits: THREE.Mesh[] = [];
    for (let d = 0; d < 4; d++) {
      leaves.push(flat(C.door));
      lamps.push(flat(C.yellow));
      markers.push(flat(C.yellow, { transparent: true, opacity: 0.9 }));
    }

    // body sides: white skirt, purple waist stripe, continuous black window band with grey glass, white cant rail
    for (const s of [1, -1] as const) {
      const z = s * (W / 2 - 0.05);
      box(group, M.body, L, STRIPE0 - SKIRT, 0.1, 0, (SKIRT + STRIPE0) / 2, z);
      box(group, M.stripe, L, STRIPE1 - STRIPE0, 0.11, 0, (STRIPE0 + STRIPE1) / 2, z);
      box(group, M.band, L, WIN1 - STRIPE1, 0.1, 0, (STRIPE1 + WIN1) / 2, z);
      box(group, M.body, L, EAVE - WIN1, 0.1, 0, (WIN1 + EAVE) / 2, z);
      for (const [a, b] of segments) {
        const inset = 0.22;
        const usable = b - a - 2 * inset;
        const panes = usable > 3 ? 2 : 1;
        const pw = (usable - (panes - 1) * 0.18) / panes;
        for (let k = 0; k < panes; k++) {
          const px = a + inset + pw / 2 + k * (pw + 0.18);
          box(group, M.glass, pw, WIN1 - STRIPE1 - 0.26, 0.02, px, (STRIPE1 + WIN1) / 2 + 0.02, z + s * 0.06, null);
        }
      }
      DOOR_X.forEach((dx, d) => {
        for (const off of [-DOOR_W / 4, DOOR_W / 4]) {
          box(group, leaves[d], DOOR_W / 2 - 0.03, WIN1 - FLOOR, 0.04, dx + off, (FLOOR + WIN1) / 2, z + s * 0.07);
          box(group, M.glass, DOOR_W / 2 - 0.26, 0.85, 0.02, dx + off, 2.48, z + s * 0.1, null);
        }
        // door-status lamp on the roof edge, visible from above
        box(group, lamps[d], DOOR_W * 0.7, 0.06, 0.2, dx, EAVE + 0.04, s * (W / 2 - 0.12));
        if (s === 1) {
          const mk = new THREE.Mesh(g(new THREE.PlaneGeometry(DOOR_W + 0.4, 1.7)), markers[d]);
          mk.rotation.x = -Math.PI / 2;
          mk.position.set(dx, platTop + 0.018, PLATFORM_Z + 1.55);
          group.add(outline(mk));
          const dh = new THREE.Mesh(unitBox, M.hit);
          dh.scale.set(DOOR_W + 0.5, EAVE + 1, 3.4);
          dh.position.set(dx, (EAVE + 1) / 2, W / 2 + 1.2);
          dh.userData = { coachNo, door: d + 1 };
          group.add(dh);
          doorHits.push(dh);
        }
      });
    }

    // roof + equipment
    roof(group, -L / 2, L / 2, roofMat);
    for (const x of [-L / 4, L / 4]) {
      box(group, M.ac, 2.8, 0.34, 1.72, x, EAVE + CROWN + 0.13, 0);
      box(group, M.acTop, 2.5, 0.04, 1.5, x, EAVE + CROWN + 0.31, 0, fine);
      for (let k = 0; k < 7; k++) box(group, M.ac, 0.05, 0.02, 0.62, x - 1.05 + k * 0.12, EAVE + CROWN + 0.34, 0.38, fine);
      for (const fx of [0.5, 1.0]) {
        const fan = new THREE.Mesh(g(new THREE.CylinderGeometry(0.26, 0.26, 0.04, 28)), M.fan);
        fan.position.set(x - 0.75 + fx, EAVE + CROWN + 0.35, -0.38);
        group.add(outline(fan, ink, 40));
        const hub = new THREE.Mesh(g(new THREE.CylinderGeometry(0.06, 0.06, 0.05, 16)), M.bellows);
        hub.position.set(x - 0.75 + fx, EAVE + CROWN + 0.37, -0.38);
        group.add(hub);
      }
    }
    for (const x of [-(L / 2 - 2.2), L / 2 - 2.2]) {
      box(group, M.roof, 0.9, 0.06, 0.9, x, EAVE + CROWN + 0.03, 0); // roof hatch
      box(group, M.acTop, 0.6, 0.02, 0.6, x, EAVE + CROWN + 0.07, 0, fine);
    }
    // centre walkway between the AC units + rows of small exhaust vents
    box(group, M.roofSlope, L / 2 - 3.6, 0.02, 0.5, 0, EAVE + CROWN + 0.012, 0, fine);
    for (const x of [-L / 2 + 6.4, -L / 2 + 7.4, L / 2 - 7.4, L / 2 - 6.4, -1.2, 1.2])
      for (const z of [-0.62, 0.62]) box(group, M.acTop, 0.42, 0.05, 0.24, x, EAVE + CROWN + 0.025, z, fine);
    if (cab) {
      const ax = cab * (L / 2 - 1.2);
      box(group, M.band, 0.5, 0.08, 0.28, ax, EAVE + CROWN + 0.04, -0.55); // radio antenna base
      box(group, M.band, 0.08, 0.5, 0.08, ax, EAVE + CROWN + 0.3, -0.55);
    }
    // end walls; gangway bellows towards the next car
    for (const end of [-1, 1]) if (end !== cab) box(group, M.body, 0.08, EAVE - SKIRT, W, end * (L / 2 - 0.04), (SKIRT + EAVE) / 2, 0);
    if (coachNo < 3) {
      for (let k = 0; k < 6; k++) {
        const x = -L / 2 - 0.08 - k * ((G - 0.16) / 5);
        box(group, k % 2 ? M.bellowsLight : M.bellows, 0.13, 3.0 - SKIRT, W - 0.5, x, (SKIRT + 3.0) / 2, 0);
      }
    }

    const board = cab ? buildNose(group, cab === 1, roofMat) : undefined;

    // click / hover target
    const hit = new THREE.Mesh(unitBox, M.hit);
    hit.scale.set(L + (cab ? N : 0), EAVE + 1, W + 0.2);
    hit.position.set((cab * N) / 2, (EAVE + 1) / 2, 0);
    hit.userData = { coachNo };
    group.add(hit);

    let tag: HTMLDivElement | undefined;
    if (opts.coachTags) {
      tag = document.createElement("div");
      tag.className = "whitespace-nowrap rounded-full border border-black/10 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-zinc-800 shadow-soft";
      tag.textContent = `Coach ${coachNo}`;
      const to = new CSS2DObject(tag);
      to.center.set(0.5, 1);
      to.position.set((cab * N) / 2, EAVE, -W / 2 - 1.1);
      group.add(to);
    }

    cars.push({ coachNo, group, leaves, lamps, markers, roofMat, tag, hit, doorHits, board });
  }

  // "Board here" pin + front label
  const pinEl = document.createElement("div");
  pinEl.className = "flex flex-col items-center";
  pinEl.innerHTML =
    '<div class="flex items-center gap-1.5 whitespace-nowrap rounded-full bg-zinc-950 px-3 py-1.5 text-[11px] font-semibold text-white shadow-pill"><span class="h-2 w-2 rounded-full bg-emerald-400"></span><span data-pin></span></div><div class="h-3 w-0.5 bg-zinc-950"></div><div class="h-2 w-2 rounded-full border-2 border-zinc-950 bg-white"></div>';
  const pin = new CSS2DObject(pinEl);
  pin.center.set(0.5, 1);
  scene.add(pin);
  const frontEl = document.createElement("div");
  frontEl.className = "whitespace-nowrap rounded-full border border-black/10 bg-white px-2.5 py-0.5 text-[11px] font-medium text-zinc-600 shadow-soft";
  const front = new CSS2DObject(frontEl);
  front.center.set(0, 0.5);
  front.position.set(TOTAL / 2 + 1.2, FLOOR, 0);
  front.visible = opts.coachTags;
  scene.add(front);

  /* ------------------------------- camera ------------------------------- */
  let width = 1;
  let height = 1;
  let dirty = true;
  const TILT = THREE.MathUtils.degToRad(18); // from vertical, towards the platform
  const tmp = new THREE.Vector3();
  function fit() {
    const narrow = width / height < 1.2;
    const x0 = narrow ? TOTAL / 2 - 1.1 * L : opts.framing === "hero" ? -TOTAL / 2 + 0.62 * L : -TOTAL / 2 - 0.5;
    const x1 = TOTAL / 2 + (opts.coachTags ? 4.5 : 0.8);
    const z0 = opts.coachTags ? -W / 2 - 2.6 : -2.4;
    const z1 = PLATFORM_Z + (opts.framing === "hero" ? PLATFORM_D : 3.6);
    const tgt = new THREE.Vector3((x0 + x1) / 2, FLOOR, (z0 + z1) / 2);
    camera.position.copy(tgt).add(new THREE.Vector3(0, Math.cos(TILT), Math.sin(TILT)).multiplyScalar(150));
    camera.up.set(0, 1, 0);
    camera.lookAt(tgt);
    camera.updateMatrixWorld();
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const x of [x0, x1])
      for (const y of [-0.4, EAVE + CROWN + 0.6])
        for (const z of [z0, z1]) {
          tmp.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
          minX = Math.min(minX, tmp.x);
          maxX = Math.max(maxX, tmp.x);
          minY = Math.min(minY, tmp.y);
          maxY = Math.max(maxY, tmp.y);
        }
    const aspect = width / height;
    let hw = (maxX - minX) / 2;
    let hh = (maxY - minY) / 2;
    if (hw / hh > aspect) hh = hw / aspect;
    else hw = hh * aspect;
    hw *= 1.03;
    hh *= 1.03;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    Object.assign(camera, { left: cx - hw, right: cx + hw, top: cy + hh, bottom: cy - hh, near: 1, far: 400 });
    camera.updateProjectionMatrix();
    dirty = true;
  }

  const resize = () => {
    const r = host.getBoundingClientRect();
    width = Math.max(1, Math.round(r.width));
    height = Math.max(1, Math.round(r.height));
    renderer.setSize(width, height);
    labels.setSize(width, height);
    ink.resolution.set(width, height);
    fine.resolution.set(width, height);
    const compact = width < 520;
    for (const car of cars) if (car.tag) car.tag.style.visibility = compact ? "hidden" : "";
    fit();
  };
  resize();
  const ro = new ResizeObserver(resize);
  ro.observe(host);

  /* ---------------------------- interaction ---------------------------- */
  let state: TrainViewState | null = null;
  const ray = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const pick = (e: PointerEvent | MouseEvent) => {
    const r = renderer.domElement.getBoundingClientRect();
    pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(pointer, camera);
    const doorHit = ray.intersectObjects(cars.flatMap((c) => c.doorHits), false)[0];
    if (doorHit) return doorHit.object.userData as { coachNo: number; door?: number };
    const carHit = ray.intersectObjects(cars.map((c) => c.hit), false)[0];
    return carHit ? (carHit.object.userData as { coachNo: number; door?: number }) : null;
  };
  const LEVEL_DOT: Record<Level, string> = { low: "#22c55e", medium: "#f59e0b", high: "#f97316", crush: "#ef4444" };
  const onMove = (e: PointerEvent) => {
    const hitInfo = pick(e);
    const c = hitInfo ? state?.coaches.find((k) => k.coach_no === hitInfo.coachNo) : undefined;
    renderer.domElement.style.cursor = hitInfo && opts.onSelect ? "pointer" : "default";
    if (!hitInfo || !c) {
      tip.classList.add("hidden");
      return;
    }
    const door = hitInfo.door ? c.doors.find((d) => d.index === hitInfo.door) : undefined;
    tip.replaceChildren();
    const line = (text: string, cls: string) => {
      const el = document.createElement("div");
      el.className = cls;
      el.textContent = text;
      tip.append(el);
      return el;
    };
    if (door) {
      line(`Coach ${c.coach_no} · Door ${door.index}`, "font-semibold");
      line(
        door.status === "recommended" ? "Board here" : door.status === "crowded" ? "Crowded door" : "Room to stand",
        `mt-0.5 font-medium ${door.status === "recommended" ? "text-emerald-600" : door.status === "crowded" ? "text-red-600" : "text-amber-600"}`,
      );
      line(`${door.standing_near} standing · ${door.free_seats_near} free seat${door.free_seats_near === 1 ? "" : "s"} nearby`, "mt-0.5 text-zinc-500");
    } else {
      const head = line(`Coach ${c.coach_no}${c.coach_no === 1 ? " · front" : ""}`, "flex items-center gap-1.5 font-semibold");
      const dot = document.createElement("span");
      dot.className = "h-2 w-2 rounded-full";
      dot.style.background = LEVEL_DOT[c.level];
      head.prepend(dot);
      line(`${Math.round(c.load_pct)}% load · ${c.level}`, "mt-0.5 text-zinc-500");
      line(`${c.seats_free} of ${c.seats_total} seats free · ${c.people} people`, "text-zinc-500");
      line(c.live ? "camera" : "simulated", `mt-0.5 text-[10px] uppercase tracking-wide ${c.live ? "text-emerald-600" : "text-zinc-400"}`);
    }
    const r = host.getBoundingClientRect();
    tip.classList.remove("hidden");
    tip.style.left = `${Math.min(r.width - tip.offsetWidth - 8, e.clientX - r.left + 14)}px`;
    tip.style.top = `${Math.max(8, Math.min(r.height - tip.offsetHeight - 8, e.clientY - r.top - tip.offsetHeight - 10))}px`;
  };
  const onLeave = () => tip.classList.add("hidden");
  const onClick = (e: MouseEvent) => {
    const h = pick(e);
    if (h) opts.onSelect?.(h.coachNo);
  };
  if (opts.interactive) {
    renderer.domElement.addEventListener("pointermove", onMove);
    renderer.domElement.addEventListener("pointerleave", onLeave);
    renderer.domElement.addEventListener("click", onClick);
  }

  /* ------------------------------ animate ------------------------------ */
  let visible = true;
  const io = new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    dirty = true;
  });
  io.observe(host);
  let rec: { car: Car; door: number } | null = null;
  renderer.setAnimationLoop((t) => {
    if (!visible || document.hidden) return;
    // Static scene: redraw only when data changes, plus a gentle pulse on the "board here" marker.
    const pulsing = !!rec && !opts.reducedMotion;
    if (!dirty && !pulsing) return;
    if (rec && pulsing) rec.car.markers[rec.door].opacity = 0.7 + 0.3 * (0.5 + 0.5 * Math.sin(t / 420));
    renderer.render(scene, camera);
    labels.render(scene, camera);
    dirty = false;
  });

  /* ------------------------------- update ------------------------------ */
  let lastDest: string | null = null;
  let lastStation: string | null = null;

  function update(s: TrainViewState) {
    state = s;
    rec = null;
    for (const car of cars) {
      const c = s.coaches.find((k) => k.coach_no === car.coachNo);
      const active = s.activeCoach === car.coachNo;
      car.roofMat.color.setHex(active ? 0xe9e1fa : C.roof); // selected coach: lavender roof
      if (car.tag) {
        car.tag.style.background = active ? "#18181b" : "";
        car.tag.style.color = active ? "#fff" : "";
      }
      for (let d = 0; d < 4; d++) {
        const st: DoorStatus = c?.doors.find((x) => x.index === d + 1)?.status ?? "standing";
        const hex = c ? STATUS_HEX[st] : C.door;
        car.leaves[d].color.setHex(hex);
        car.lamps[d].color.setHex(c ? hex : C.roofSlope);
        car.markers[d].color.setHex(hex);
        car.markers[d].opacity = c ? 0.9 : 0;
        if (st === "recommended") rec = { car, door: d };
      }
      if (car.board && s.destination !== lastDest) {
        const { ctx, c: cv, t } = car.board;
        ctx.fillStyle = "#111113";
        ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.fillStyle = car.coachNo === 1 ? "#ffb347" : "#6b6156";
        ctx.font = "bold 64px ui-monospace, Menlo, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(car.coachNo === 1 ? s.destination || "METRO" : "METRO", cv.width / 2, cv.height / 2 + 4);
        t.needsUpdate = true;
      }
    }
    lastDest = s.destination;

    const station = (s.stationName ?? "").toUpperCase();
    if (station !== lastStation) {
      const { ctx, c: cv, t } = nameTex;
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.fillStyle = "rgba(20,20,22,0.16)";
      ctx.font = "800 120px 'Inter Tight', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(station, cv.width / 2, cv.height / 2 + 6, cv.width - 40);
      t.needsUpdate = true;
      lastStation = station;
    }

    if (s.recommended) {
      const car = cars.find((k) => k.coachNo === s.recommended!.coach_no);
      const dx = DOOR_X[s.recommended.door_index - 1];
      if (car && dx !== undefined) {
        pin.position.set(car.group.position.x + dx, platTop, PLATFORM_Z + 1.55);
        const el = pinEl.querySelector("[data-pin]");
        if (el) el.textContent = `Board here · Coach ${s.recommended.coach_no}, Door ${s.recommended.door_index}`;
        pin.visible = true;
      }
    } else {
      pin.visible = false;
    }
    frontEl.textContent = `Front → ${s.destination}`;
    dirty = true;
  }

  return {
    update,
    dispose() {
      renderer.setAnimationLoop(null);
      ro.disconnect();
      io.disconnect();
      renderer.domElement.removeEventListener("pointermove", onMove);
      renderer.domElement.removeEventListener("pointerleave", onLeave);
      renderer.domElement.removeEventListener("click", onClick);
      for (const x of geos) x.dispose();
      for (const x of mats) x.dispose();
      for (const x of texs) x.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      labels.domElement.remove();
      tip.remove();
    },
  };
}
