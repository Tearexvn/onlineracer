import * as THREE from 'three';
import {
  AID_STATION_DISTANCES,
  AID_SUB_TABLE_OFFSETS_M,
  AID_WARNING_DISTANCE,
  RACE_DISTANCE_M,
  TRACK_WIDTH,
  WORLD_Z_PER_METER,
} from '../constants';
import { createSignTexture } from '../utils';

export function buildRaceTrack(scene: THREE.Scene): void {
  const totalZ = RACE_DISTANCE_M * WORLD_Z_PER_METER; // 1400 units
  const startBufferZ = 40;
  const endBufferZ = 90;
  const fullLength = totalZ + startBufferZ + endBufferZ;
  const centerZ = -(totalZ - startBufferZ + endBufferZ) / 2;

  // 1. Ground / Bright Sunlit Grass Plane
  const groundGeo = new THREE.PlaneGeometry(260, fullLength);
  const groundMat = new THREE.MeshLambertMaterial({ color: 0x5ca946 });
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, -0.04, centerZ);
  scene.add(ground);

  // Sidewalk / Shoulder strips
  const shoulderGeo = new THREE.PlaneGeometry(TRACK_WIDTH + 4.4, fullLength);
  const shoulderMat = new THREE.MeshLambertMaterial({ color: 0xcbd5e1 });
  const shoulder = new THREE.Mesh(shoulderGeo, shoulderMat);
  shoulder.rotation.x = -Math.PI / 2;
  shoulder.position.set(0, -0.02, centerZ);
  scene.add(shoulder);

  // 2. Main Asphalt Road
  const roadGeo = new THREE.PlaneGeometry(TRACK_WIDTH, fullLength);
  const roadMat = new THREE.MeshLambertMaterial({ color: 0x333b48 });
  const road = new THREE.Mesh(roadGeo, roadMat);
  road.rotation.x = -Math.PI / 2;
  road.position.set(0, 0, centerZ);
  scene.add(road);

  // Solid white road edge lines
  const edgeGeo = new THREE.PlaneGeometry(0.18, fullLength);
  const whiteLineMat = new THREE.MeshBasicMaterial({ color: 0xf1f5f9 });
  for (const side of [-1, 1]) {
    const edge = new THREE.Mesh(edgeGeo, whiteLineMat);
    edge.rotation.x = -Math.PI / 2;
    edge.position.set(side * (TRACK_WIDTH / 2 - 0.25), 0.01, centerZ);
    scene.add(edge);
  }

  // 3. Dashed Lane Markings (Instanced)
  const laneXs = [-2.7, 0, 2.7];
  const dashStep = 10;
  const dashCountPerLane = Math.floor(fullLength / dashStep);
  const dashGeo = new THREE.PlaneGeometry(0.12, 3.8);
  const dashMat = new THREE.MeshBasicMaterial({ color: 0xcbd5e1 });
  const dashInst = new THREE.InstancedMesh(
    dashGeo,
    dashMat,
    laneXs.length * dashCountPerLane
  );
  const dummy = new THREE.Object3D();
  let dashIdx = 0;
  for (const lx of laneXs) {
    for (let i = 0; i < dashCountPerLane; i++) {
      const z = startBufferZ - i * dashStep;
      dummy.position.set(lx, 0.012, z);
      dummy.rotation.set(-Math.PI / 2, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      dashInst.setMatrixAt(dashIdx++, dummy.matrix);
    }
  }
  dashInst.instanceMatrix.needsUpdate = true;
  scene.add(dashInst);

  // 4. START & FINISH Gantries + Checkered Road Strips
  buildGantry(scene, 0, 'START', '5.00 KM ROAD RACE', '#10b981', '#022c22');
  buildGantry(scene, -totalZ, 'FINISH', '5.00 KM • VẠCH ĐÍCH', '#f59e0b', '#1e293b');
  buildCheckeredStrip(scene, 0);
  buildCheckeredStrip(scene, -totalZ);

  // 5. Distance Markers every 500m (500m .. 5.0 km) — shared pole/board geometries & materials
  const markerBoardGeo = new THREE.BoxGeometry(1.7, 1.05, 0.12);
  const markerSideMat = new THREE.MeshLambertMaterial({ color: 0x334155 });
  const markerPoleGeo = new THREE.CylinderGeometry(0.06, 0.06, 2.3, 6);
  const markerPoleMat = new THREE.MeshLambertMaterial({ color: 0xcbd5e1 });

  for (let m = 500; m <= RACE_DISTANCE_M; m += 500) {
    const z = -m * WORLD_Z_PER_METER;
    const label = m < 1000 ? `${m}m` : `${(m / 1000).toFixed(1)} km`;
    const isFullKm = m % 1000 === 0;
    buildDistanceMarker(
      scene,
      z,
      label,
      isFullKm,
      markerBoardGeo,
      markerSideMat,
      markerPoleGeo,
      markerPoleMat
    );
  }

  // 6. Three Official Aid Stations (1.5km, 3.0km, 4.2km) — 4 separate spaced sub-tables each + shared assets
  const aidShared = createSharedAidAssets();
  for (const stationM of AID_STATION_DISTANCES) {
    const stationZ = -stationM * WORLD_Z_PER_METER;
    buildAidStation(scene, stationZ, `${(stationM / 1000).toFixed(1)} KM`, aidShared);

    const warnZ = -(stationM - AID_WARNING_DISTANCE) * WORLD_Z_PER_METER;
    buildAidWarningSign(scene, warnZ);
  }

  // 7. Guardrails / Barriers along both sides (Instanced)
  buildBarriers(scene, startBufferZ, totalZ + endBufferZ);

  // 8. Low-Poly Trees & Minimalist City/Park Skyline (Instanced)
  buildScenery(scene, startBufferZ, totalZ + endBufferZ);

  // 9. Minimalist Low-Poly Spectators (Instanced)
  buildSpectators(scene, totalZ);

  // 10. Crisp Low-Poly Daytime Clouds (Instanced)
  buildClouds(scene, startBufferZ, totalZ + endBufferZ);
}

function buildCheckeredStrip(scene: THREE.Scene, zPos: number): void {
  // Single CanvasTexture plane instead of 24 individual box/plane draw calls
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 48;
  const ctx = canvas.getContext('2d')!;
  const cols = 12;
  const rows = 2;
  const w = canvas.width / cols;
  const h = canvas.height / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? '#ffffff' : '#0f172a';
      ctx.fillRect(c * w, r * h, Math.ceil(w), Math.ceil(h));
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;

  const strip = new THREE.Mesh(
    new THREE.PlaneGeometry(TRACK_WIDTH, (TRACK_WIDTH / cols) * rows),
    new THREE.MeshBasicMaterial({ map: tex })
  );
  strip.rotation.x = -Math.PI / 2;
  strip.position.set(0, 0.015, zPos);
  scene.add(strip);
}

function buildGantry(
  scene: THREE.Scene,
  zPos: number,
  title: string,
  subtitle: string,
  accentColor: string,
  bgColor: string
): void {
  const group = new THREE.Group();
  group.position.set(0, 0, zPos);

  const pillarX = TRACK_WIDTH / 2 + 0.7;
  const pillarHeight = 5.4;
  const pillarMat = new THREE.MeshLambertMaterial({ color: 0xe2e8f0 });
  const pillarGeo = new THREE.BoxGeometry(0.45, pillarHeight, 0.45);

  for (const side of [-1, 1]) {
    const pillar = new THREE.Mesh(pillarGeo, pillarMat);
    pillar.position.set(side * pillarX, pillarHeight / 2, 0);
    group.add(pillar);
  }

  const bannerWidth = pillarX * 2 + 0.6;
  const bannerGeo = new THREE.BoxGeometry(bannerWidth, 1.5, 0.5);
  const tex = createSignTexture(title, subtitle, bgColor, '#ffffff', accentColor, 1024, 256);
  const sideMat = new THREE.MeshLambertMaterial({ color: bgColor });
  const faceMat = new THREE.MeshBasicMaterial({ map: tex });
  const banner = new THREE.Mesh(bannerGeo, [
    sideMat,
    sideMat,
    sideMat,
    sideMat,
    faceMat,
    faceMat,
  ]);
  banner.position.set(0, pillarHeight - 0.4, 0);
  group.add(banner);

  scene.add(group);
}

function buildDistanceMarker(
  scene: THREE.Scene,
  zPos: number,
  label: string,
  isFullKm: boolean,
  boardGeo: THREE.BoxGeometry,
  sideMat: THREE.MeshLambertMaterial,
  poleGeo: THREE.CylinderGeometry,
  poleMat: THREE.MeshLambertMaterial
): void {
  const bg = isFullKm ? '#0f172a' : '#1e293b';
  const border = isFullKm ? '#34d399' : '#94a3b8';
  const tex = createSignTexture(label, isFullKm ? 'MỐC CỰ LY' : null, bg, '#ffffff', border, 256, 160);
  const faceMat = new THREE.MeshBasicMaterial({ map: tex });

  // Place on left side (and right side on full km for easy spotting)
  const sides = isFullKm ? [-1, 1] : [-1];
  for (const side of sides) {
    const group = new THREE.Group();
    group.position.set(side * (TRACK_WIDTH / 2 + 1.35), 0, zPos);

    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.y = 1.15;
    group.add(pole);

    const board = new THREE.Mesh(boardGeo, [
      sideMat,
      sideMat,
      sideMat,
      sideMat,
      faceMat,
      faceMat,
    ]);
    board.position.y = 2.35;
    group.add(board);

    scene.add(group);
  }
}

function buildAidWarningSign(scene: THREE.Scene, zPos: number): void {
  const group = new THREE.Group();
  group.position.set(TRACK_WIDTH / 2 + 1.45, 0, zPos);

  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.06, 0.06, 2.2, 6),
    new THREE.MeshLambertMaterial({ color: 0x38bdf8 })
  );
  pole.position.y = 1.1;
  group.add(pole);

  const tex = createSignTexture('TRẠM NƯỚC', '200m → LÀN PHẢI', '#0369a1', '#ffffff', '#7dd3fc', 384, 192);
  const sideMat = new THREE.MeshLambertMaterial({ color: 0x0369a1 });
  const faceMat = new THREE.MeshBasicMaterial({ map: tex });
  const board = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.05, 0.12), [
    sideMat,
    sideMat,
    sideMat,
    sideMat,
    faceMat,
    faceMat,
  ]);
  board.position.y = 2.35;
  group.add(board);

  scene.add(group);
}

interface SharedAidAssets {
  laneStripGeo: THREE.PlaneGeometry;
  laneStripMat: THREE.MeshBasicMaterial;
  tableGeo: THREE.BoxGeometry;
  tableMat: THREE.MeshLambertMaterial;
  clothGeo: THREE.BoxGeometry;
  clothMat: THREE.MeshLambertMaterial;
  cupGeo: THREE.CylinderGeometry;
  cupMat: THREE.MeshLambertMaterial;
  volBodyGeo: THREE.BoxGeometry;
  volBodyMat: THREE.MeshLambertMaterial;
  volHeadGeo: THREE.SphereGeometry;
  volHeadMat: THREE.MeshLambertMaterial;
  roofGeo: THREE.ConeGeometry;
  roofMat: THREE.MeshLambertMaterial;
  poleGeo: THREE.CylinderGeometry;
  poleMat: THREE.MeshLambertMaterial;
  signBoardGeo: THREE.BoxGeometry;
  signSideMat: THREE.MeshLambertMaterial;
}

function createSharedAidAssets(): SharedAidAssets {
  return {
    laneStripGeo: new THREE.PlaneGeometry(3.2, 5.2),
    laneStripMat: new THREE.MeshBasicMaterial({ color: 0x0284c7, transparent: true, opacity: 0.42 }),
    tableGeo: new THREE.BoxGeometry(1.1, 0.12, 2.6),
    tableMat: new THREE.MeshLambertMaterial({ color: 0xe2e8f0 }),
    clothGeo: new THREE.BoxGeometry(1.06, 0.85, 2.52),
    clothMat: new THREE.MeshLambertMaterial({ color: 0x0ea5e9 }),
    cupGeo: new THREE.CylinderGeometry(0.06, 0.045, 0.15, 6),
    cupMat: new THREE.MeshLambertMaterial({ color: 0xf8fafc }),
    volBodyGeo: new THREE.BoxGeometry(0.45, 0.85, 0.35),
    volBodyMat: new THREE.MeshLambertMaterial({ color: 0x38bdf8 }),
    volHeadGeo: new THREE.SphereGeometry(0.18, 6, 5),
    volHeadMat: new THREE.MeshLambertMaterial({ color: 0xf1c27d }),
    roofGeo: new THREE.ConeGeometry(2.1, 0.95, 4),
    roofMat: new THREE.MeshLambertMaterial({ color: 0x0284c7 }),
    poleGeo: new THREE.CylinderGeometry(0.045, 0.045, 2.45, 5),
    poleMat: new THREE.MeshLambertMaterial({ color: 0xf1f5f9 }),
    signBoardGeo: new THREE.BoxGeometry(2.6, 1.2, 0.16),
    signSideMat: new THREE.MeshLambertMaterial({ color: 0x0284c7 }),
  };
}

function buildAidStation(
  scene: THREE.Scene,
  zPos: number,
  kmLabel: string,
  shared: SharedAidAssets
): void {
  const group = new THREE.Group();
  group.position.set(0, 0, zPos);

  const dummy = new THREE.Object3D();
  const tableCount = AID_SUB_TABLE_OFFSETS_M.length; // 4 distinct spaced sub-tables
  const tableX = TRACK_WIDTH / 2 + 0.85;

  // 4 clearly separated painted blue capture strips + 4 tables + 4 cloths + 20 cups + 4 volunteers + 4 mini-canopies
  const laneInst = new THREE.InstancedMesh(shared.laneStripGeo, shared.laneStripMat, tableCount);
  const tableInst = new THREE.InstancedMesh(shared.tableGeo, shared.tableMat, tableCount);
  const clothInst = new THREE.InstancedMesh(shared.clothGeo, shared.clothMat, tableCount);
  const cupInst = new THREE.InstancedMesh(shared.cupGeo, shared.cupMat, tableCount * 5);
  const volBodyInst = new THREE.InstancedMesh(shared.volBodyGeo, shared.volBodyMat, tableCount);
  const volHeadInst = new THREE.InstancedMesh(shared.volHeadGeo, shared.volHeadMat, tableCount);
  const roofInst = new THREE.InstancedMesh(shared.roofGeo, shared.roofMat, tableCount);
  const poleInst = new THREE.InstancedMesh(shared.poleGeo, shared.poleMat, tableCount * 4);

  let cIdx = 0;
  let pIdx = 0;

  for (let i = 0; i < tableCount; i++) {
    // Sub-table local Z relative to stationZ (forward is -Z)
    const tz = -AID_SUB_TABLE_OFFSETS_M[i] * WORLD_Z_PER_METER;

    // Individual blue capture zone strip on right lane for this sub-table
    dummy.position.set(TRACK_WIDTH / 2 - 1.7, 0.016, tz);
    dummy.rotation.set(-Math.PI / 2, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    laneInst.setMatrixAt(i, dummy.matrix);

    // Table top & cloth
    dummy.rotation.set(0, 0, 0);
    dummy.position.set(tableX, 0.92, tz);
    dummy.updateMatrix();
    tableInst.setMatrixAt(i, dummy.matrix);

    dummy.position.set(tableX, 0.44, tz);
    dummy.updateMatrix();
    clothInst.setMatrixAt(i, dummy.matrix);

    // Volunteer behind each table
    dummy.position.set(tableX + 0.95, 1.05, tz);
    dummy.updateMatrix();
    volBodyInst.setMatrixAt(i, dummy.matrix);

    dummy.position.set(tableX + 0.95, 1.66, tz);
    dummy.updateMatrix();
    volHeadInst.setMatrixAt(i, dummy.matrix);

    // 5 paper cups lined along each table
    for (let c = -2; c <= 2; c++) {
      dummy.position.set(tableX - 0.25, 1.05, tz + c * 0.44);
      dummy.updateMatrix();
      cupInst.setMatrixAt(cIdx++, dummy.matrix);
    }

    // Individual canopy tent over each separated table
    dummy.position.set(tableX + 1.15, 2.9, tz);
    dummy.rotation.set(0, Math.PI / 4, 0);
    dummy.updateMatrix();
    roofInst.setMatrixAt(i, dummy.matrix);

    dummy.rotation.set(0, 0, 0);
    for (const dx of [-1.1, 1.1]) {
      for (const dz of [-1.1, 1.1]) {
        dummy.position.set(tableX + 1.15 + dx, 1.22, tz + dz);
        dummy.updateMatrix();
        poleInst.setMatrixAt(pIdx++, dummy.matrix);
      }
    }
  }

  laneInst.instanceMatrix.needsUpdate = true;
  tableInst.instanceMatrix.needsUpdate = true;
  clothInst.instanceMatrix.needsUpdate = true;
  cupInst.instanceMatrix.needsUpdate = true;
  volBodyInst.instanceMatrix.needsUpdate = true;
  volHeadInst.instanceMatrix.needsUpdate = true;
  roofInst.instanceMatrix.needsUpdate = true;
  poleInst.instanceMatrix.needsUpdate = true;

  group.add(laneInst, tableInst, clothInst, cupInst, volBodyInst, volHeadInst, roofInst, poleInst);

  // Station entry sign right ahead of Table 1/4
  const signTex = createSignTexture('TIẾP NƯỚC', `TRẠM ${kmLabel} • 4 BÀN`, '#0284c7', '#ffffff', '#e0f2fe', 384, 192);
  const faceMat = new THREE.MeshBasicMaterial({ map: signTex });
  const signBoard = new THREE.Mesh(shared.signBoardGeo, [
    shared.signSideMat,
    shared.signSideMat,
    shared.signSideMat,
    shared.signSideMat,
    faceMat,
    faceMat,
  ]);
  signBoard.position.set(tableX + 0.8, 3.35, 14.5);
  group.add(signBoard);

  scene.add(group);
}

function buildBarriers(scene: THREE.Scene, startZ: number, totalSpan: number): void {
  const step = 6;
  const count = Math.floor(totalSpan / step);
  const railGeo = new THREE.BoxGeometry(0.12, 0.78, 5.4);
  const railMat = new THREE.MeshLambertMaterial({ color: 0xdbeafe });
  const inst = new THREE.InstancedMesh(railGeo, railMat, count * 2);

  const aidZs = AID_STATION_DISTANCES.map((m) => -m * WORLD_Z_PER_METER);
  const dummy = new THREE.Object3D();
  let idx = 0;

  for (let i = 0; i < count; i++) {
    const z = startZ - 10 - i * step;
    for (const side of [-1, 1]) {
      // Leave open gap on right side covering all 4 separated sub-tables (+15 .. -24 around stationZ)
      if (side === 1 && aidZs.some((az) => z <= az + 15 && z >= az - 24)) {
        dummy.position.set(0, -10, 0);
        dummy.scale.set(0.001, 0.001, 0.001);
        dummy.updateMatrix();
        inst.setMatrixAt(idx++, dummy.matrix);
        continue;
      }
      dummy.position.set(side * (TRACK_WIDTH / 2 + 0.55), 0.42, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(idx++, dummy.matrix);
    }
  }
  inst.instanceMatrix.needsUpdate = true;
  scene.add(inst);
}

function buildScenery(scene: THREE.Scene, startZ: number, totalSpan: number): void {
  // Deterministic pseudo-random helper
  let seed = 421337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Low-poly trees (trunks + foliage cones)
  const treeCount = 260;
  const trunkGeo = new THREE.CylinderGeometry(0.18, 0.28, 1.8, 6);
  const trunkMat = new THREE.MeshLambertMaterial({ color: 0x6b4423 });
  const crownGeo = new THREE.ConeGeometry(1.55, 3.8, 7);
  const crownMat = new THREE.MeshLambertMaterial({ color: 0x2d6a3e });

  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
  const crownInst = new THREE.InstancedMesh(crownGeo, crownMat, treeCount);
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  for (let i = 0; i < treeCount; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const z = startZ - rand() * totalSpan;
    const x = side * (TRACK_WIDTH / 2 + 5.5 + rand() * 24);
    const scale = 0.8 + rand() * 0.85;

    dummy.position.set(x, 0.9 * scale, z);
    dummy.rotation.set(0, rand() * Math.PI, 0);
    dummy.scale.set(scale, scale, scale);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);

    dummy.position.set(x, 3.3 * scale, z);
    dummy.updateMatrix();
    crownInst.setMatrixAt(i, dummy.matrix);

    color.setHSL(0.35 + (rand() - 0.5) * 0.06, 0.45, 0.28 + rand() * 0.12);
    crownInst.setColorAt(i, color);
  }
  trunkInst.instanceMatrix.needsUpdate = true;
  crownInst.instanceMatrix.needsUpdate = true;
  if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
  scene.add(trunkInst, crownInst);

  // Distant minimalist urban skyline blocks
  const bldgCount = 90;
  const bldgGeo = new THREE.BoxGeometry(1, 1, 1);
  const bldgMat = new THREE.MeshLambertMaterial({ color: 0x64748b });
  const bldgInst = new THREE.InstancedMesh(bldgGeo, bldgMat, bldgCount);

  for (let i = 0; i < bldgCount; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const z = startZ - rand() * totalSpan;
    const x = side * (36 + rand() * 45);
    const w = 6 + rand() * 10;
    const h = 8 + rand() * 26;
    const d = 6 + rand() * 12;

    dummy.position.set(x, h / 2 - 0.05, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(w, h, d);
    dummy.updateMatrix();
    bldgInst.setMatrixAt(i, dummy.matrix);

    const shade = 0.45 + rand() * 0.25;
    color.setRGB(shade * 0.82, shade * 0.88, shade);
    bldgInst.setColorAt(i, color);
  }
  bldgInst.instanceMatrix.needsUpdate = true;
  if (bldgInst.instanceColor) bldgInst.instanceColor.needsUpdate = true;
  scene.add(bldgInst);
}

function buildSpectators(scene: THREE.Scene, totalZ: number): void {
  let seed = 9001;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const positions: { x: number; z: number }[] = [];

  // Dense crowds near START & FINISH
  for (let i = 0; i < 60; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    positions.push({
      x: side * (TRACK_WIDTH / 2 + 1.4 + rand() * 2.2),
      z: 8 - rand() * 32,
    });
    positions.push({
      x: side * (TRACK_WIDTH / 2 + 1.4 + rand() * 2.2),
      z: -totalZ + 22 - rand() * 34,
    });
  }

  // Scattered spectators along the course
  const aidZs = AID_STATION_DISTANCES.map((m) => -m * WORLD_Z_PER_METER);
  for (let i = 0; i < 180; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const z = -25 - rand() * (totalZ - 50);
    if (side === 1 && aidZs.some((az) => Math.abs(z - az) < 16)) continue;
    positions.push({
      x: side * (TRACK_WIDTH / 2 + 1.3 + rand() * 2.0),
      z,
    });
  }

  const bodyGeo = new THREE.BoxGeometry(0.42, 0.95, 0.28);
  const headGeo = new THREE.SphereGeometry(0.17, 6, 5);
  const bodyMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const headMat = new THREE.MeshLambertMaterial({ color: 0xf1c27d });

  const bodyInst = new THREE.InstancedMesh(bodyGeo, bodyMat, positions.length);
  const headInst = new THREE.InstancedMesh(headGeo, headMat, positions.length);

  const palette = [0xef4444, 0x3b82f6, 0x10b981, 0xf59e0b, 0x8b5cf6, 0xec4899, 0xe2e8f0, 0x14b8a6];
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  positions.forEach((p, idx) => {
    const hScale = 0.88 + rand() * 0.22;
    dummy.position.set(p.x, 0.55 * hScale, p.z);
    dummy.rotation.set(0, p.x > 0 ? -Math.PI / 2 : Math.PI / 2, 0);
    dummy.scale.set(1, hScale, 1);
    dummy.updateMatrix();
    bodyInst.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(p.x, 1.2 * hScale, p.z);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    headInst.setMatrixAt(idx, dummy.matrix);

    color.setHex(palette[Math.floor(rand() * palette.length)]);
    bodyInst.setColorAt(idx, color);
  });

  bodyInst.instanceMatrix.needsUpdate = true;
  headInst.instanceMatrix.needsUpdate = true;
  if (bodyInst.instanceColor) bodyInst.instanceColor.needsUpdate = true;
  scene.add(bodyInst, headInst);
}

function buildClouds(scene: THREE.Scene, startZ: number, totalSpan: number): void {
  let seed = 7771;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const cloudClusters = 55;
  const puffsPerCluster = 3;
  const puffGeo = new THREE.BoxGeometry(1, 1, 1);
  const puffMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const inst = new THREE.InstancedMesh(puffGeo, puffMat, cloudClusters * puffsPerCluster);
  const dummy = new THREE.Object3D();
  let idx = 0;

  for (let i = 0; i < cloudClusters; i++) {
    const cx = (rand() - 0.5) * 150;
    const cy = 22 + rand() * 14;
    const cz = startZ - rand() * totalSpan;
    for (let p = 0; p < puffsPerCluster; p++) {
      const w = 5 + rand() * 6;
      const h = 1.8 + rand() * 1.4;
      const d = 3.5 + rand() * 3.5;
      dummy.position.set(cx + (p - 1) * 3.5, cy + (p === 1 ? 0.9 : 0), cz + (rand() - 0.5) * 2.2);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(w, h, d);
      dummy.updateMatrix();
      inst.setMatrixAt(idx++, dummy.matrix);
    }
  }
  inst.instanceMatrix.needsUpdate = true;
  scene.add(inst);
}
