import * as THREE from 'three';
import { RunnerProfile } from '../types';
import { createNameTagTexture } from '../utils';
import { WakeRibbonMesh } from './WakeRibbonMesh';

export interface RunnerMeshOptions {
  name?: string;
  profile?: RunnerProfile;
  singletColor?: number;
  showNameTag?: boolean;
  includeWake?: boolean;
  /** Subtle white headband accent to distinguish real human players on track */
  isRemoteHuman?: boolean;
}

// =========================================================
// Shared Geometry & Material Cache for 30+ Bot Performance
// =========================================================
interface SharedRunnerAssets {
  torsoGeo: THREE.BoxGeometry;
  bibGeo: THREE.PlaneGeometry;
  shortsGeo: THREE.BoxGeometry;
  headGeo: THREE.BoxGeometry;
  hairGeo: THREE.BoxGeometry;
  headbandGeo: THREE.BoxGeometry;
  armUpperGeo: THREE.BoxGeometry;
  armLowerGeo: THREE.BoxGeometry;
  legUpperGeo: THREE.BoxGeometry;
  legCalfGeo: THREE.BoxGeometry;
  shoeGeo: THREE.BoxGeometry;

  shortsMat: THREE.MeshLambertMaterial;
  skinMat: THREE.MeshLambertMaterial;
  hairMat: THREE.MeshLambertMaterial;
  shoeMat: THREE.MeshLambertMaterial;
  bibMat: THREE.MeshBasicMaterial;
  headbandMat: THREE.MeshBasicMaterial;
  singletMats: Map<number, THREE.MeshLambertMaterial>;
}

let sharedAssets: SharedRunnerAssets | null = null;

function getSharedAssets(): SharedRunnerAssets {
  if (!sharedAssets) {
    sharedAssets = {
      torsoGeo: new THREE.BoxGeometry(0.42, 0.56, 0.24),
      bibGeo: new THREE.PlaneGeometry(0.24, 0.16),
      shortsGeo: new THREE.BoxGeometry(0.4, 0.22, 0.25),
      headGeo: new THREE.BoxGeometry(0.24, 0.26, 0.24),
      hairGeo: new THREE.BoxGeometry(0.25, 0.1, 0.25),
      headbandGeo: new THREE.BoxGeometry(0.265, 0.05, 0.265),
      armUpperGeo: new THREE.BoxGeometry(0.11, 0.14, 0.11),
      armLowerGeo: new THREE.BoxGeometry(0.11 * 0.92, 0.32, 0.11 * 0.92),
      legUpperGeo: new THREE.BoxGeometry(0.15, 0.22, 0.16),
      legCalfGeo: new THREE.BoxGeometry(0.12, 0.44, 0.13),
      shoeGeo: new THREE.BoxGeometry(0.13, 0.1, 0.24),

      shortsMat: new THREE.MeshLambertMaterial({ color: 0x1e293b }),
      skinMat: new THREE.MeshLambertMaterial({ color: 0xe6b88a }),
      hairMat: new THREE.MeshLambertMaterial({ color: 0x1e1b18 }),
      shoeMat: new THREE.MeshLambertMaterial({ color: 0xf8fafc }),
      bibMat: new THREE.MeshBasicMaterial({ color: 0xffffff }),
      headbandMat: new THREE.MeshBasicMaterial({ color: 0x38bdf8 }),
      singletMats: new Map<number, THREE.MeshLambertMaterial>(),
    };
  }
  return sharedAssets;
}

function getSingletMaterial(color: number): THREE.MeshLambertMaterial {
  const assets = getSharedAssets();
  let mat = assets.singletMats.get(color);
  if (!mat) {
    mat = new THREE.MeshLambertMaterial({ color });
    assets.singletMats.set(color, mat);
  }
  return mat;
}

export class RunnerMesh {
  public readonly group: THREE.Group;
  private readonly leftArm: THREE.Group;
  private readonly rightArm: THREE.Group;
  private readonly leftLeg: THREE.Group;
  private readonly rightLeg: THREE.Group;
  private readonly torsoGroup: THREE.Group;
  private readonly nameSprite: THREE.Sprite | null;
  private readonly wakeRibbon: WakeRibbonMesh | null;

  constructor(options: RunnerMeshOptions) {
    const assets = getSharedAssets();
    const displayName = options.profile?.name || options.name || 'Runner';
    const singletColor = options.singletColor ?? 0x10b981;
    const showNameTag = options.showNameTag ?? false;
    const includeWake = options.includeWake ?? true;

    const singletMat = getSingletMaterial(singletColor);

    this.group = new THREE.Group();
    this.torsoGroup = new THREE.Group();
    this.group.add(this.torsoGroup);

    // Torso
    const torso = new THREE.Mesh(assets.torsoGeo, singletMat);
    torso.position.y = 1.12;
    this.torsoGroup.add(torso);

    // Race Bib on front & back
    const bibFront = new THREE.Mesh(assets.bibGeo, assets.bibMat);
    bibFront.position.set(0, 1.08, -0.125);
    bibFront.rotation.y = Math.PI;
    this.torsoGroup.add(bibFront);

    const bibBack = new THREE.Mesh(assets.bibGeo, assets.bibMat);
    bibBack.position.set(0, 1.08, 0.125);
    this.torsoGroup.add(bibBack);

    // Pelvis / Shorts
    const shorts = new THREE.Mesh(assets.shortsGeo, assets.shortsMat);
    shorts.position.y = 0.78;
    this.torsoGroup.add(shorts);

    // Head & Hair
    const head = new THREE.Mesh(assets.headGeo, assets.skinMat);
    head.position.y = 1.56;
    this.torsoGroup.add(head);

    const hair = new THREE.Mesh(assets.hairGeo, assets.hairMat);
    hair.position.y = 1.68;
    this.torsoGroup.add(hair);

    // Subtle sky-blue runner headband to help spot real remote human players cleanly
    if (options.isRemoteHuman) {
      const band = new THREE.Mesh(assets.headbandGeo, assets.headbandMat);
      band.position.y = 1.62;
      this.torsoGroup.add(band);
    }

    // Arms (pivoted at shoulders)
    this.leftArm = this.createArm(assets, singletMat);
    this.leftArm.position.set(-0.28, 1.34, 0);
    this.torsoGroup.add(this.leftArm);

    this.rightArm = this.createArm(assets, singletMat);
    this.rightArm.position.set(0.28, 1.34, 0);
    this.torsoGroup.add(this.rightArm);

    // Legs (pivoted at hips)
    this.leftLeg = this.createLeg(assets);
    this.leftLeg.position.set(-0.12, 0.72, 0);
    this.group.add(this.leftLeg);

    this.rightLeg = this.createLeg(assets);
    this.rightLeg.position.set(0.12, 0.72, 0);
    this.group.add(this.rightLeg);

    // Optional floating name tag (used only for real remote human players, NEVER for Bot tiers/IQ)
    if (showNameTag) {
      const accentHex = `#${singletColor.toString(16).padStart(6, '0')}`;
      const tex = createNameTagTexture(displayName, accentHex);
      const mat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        opacity: 0.86,
        depthTest: true,
        depthWrite: false,
      });
      this.nameSprite = new THREE.Sprite(mat);
      this.nameSprite.position.set(0, 2.04, 0);
      this.nameSprite.scale.set(0.95, 0.24, 1);
      this.group.add(this.nameSprite);
    } else {
      this.nameSprite = null;
    }

    // Lightweight 3D aerodynamic wake ribbons trailing behind runner
    if (includeWake) {
      this.wakeRibbon = new WakeRibbonMesh();
      this.group.add(this.wakeRibbon.mesh);
    } else {
      this.wakeRibbon = null;
    }
  }

  private createArm(assets: SharedRunnerAssets, singletMat: THREE.Material): THREE.Group {
    const pivot = new THREE.Group();
    const upper = new THREE.Mesh(assets.armUpperGeo, singletMat);
    upper.position.y = -0.07;
    pivot.add(upper);

    const lower = new THREE.Mesh(assets.armLowerGeo, assets.skinMat);
    lower.position.y = -0.3;
    pivot.add(lower);

    return pivot;
  }

  private createLeg(assets: SharedRunnerAssets): THREE.Group {
    const pivot = new THREE.Group();
    const upper = new THREE.Mesh(assets.legUpperGeo, assets.shortsMat);
    upper.position.y = -0.11;
    pivot.add(upper);

    const calf = new THREE.Mesh(assets.legCalfGeo, assets.skinMat);
    calf.position.y = -0.44;
    pivot.add(calf);

    const shoe = new THREE.Mesh(assets.shoeGeo, assets.shoeMat);
    shoe.position.set(0, -0.68, -0.04);
    pivot.add(shoe);

    return pivot;
  }

  public updateAnimation(stridePhase: number, speedMps: number): void {
    const swingFactor = Math.min(1, speedMps / 4.5);
    const legAngle = Math.sin(stridePhase) * 0.78 * swingFactor;
    const armAngle = Math.sin(stridePhase + Math.PI) * 0.65 * swingFactor;

    this.leftLeg.rotation.x = legAngle;
    this.rightLeg.rotation.x = -legAngle;

    this.leftArm.rotation.x = armAngle;
    this.rightArm.rotation.x = -armAngle;

    const bounce = Math.abs(Math.sin(stridePhase)) * 0.065 * swingFactor;
    this.torsoGroup.position.y = bounce;
    this.torsoGroup.rotation.x = -0.06 - 0.09 * swingFactor;
  }

  public updateIdle(timeSec: number): void {
    const breathe = Math.sin(timeSec * 2.2) * 0.012;
    this.torsoGroup.position.y = breathe;
    this.torsoGroup.rotation.x = -0.02;
    this.leftArm.rotation.x = 0.08 + Math.sin(timeSec * 1.4) * 0.03;
    this.rightArm.rotation.x = -0.08 - Math.sin(timeSec * 1.4) * 0.03;
    this.leftLeg.rotation.x = -0.04;
    this.rightLeg.rotation.x = 0.04;
  }

  public updateWarmup(timeSec: number): void {
    const phase = timeSec * 5.2;
    const bounce = Math.abs(Math.sin(phase)) * 0.055;
    this.torsoGroup.position.y = bounce;
    this.torsoGroup.rotation.x = -0.04;
    this.leftArm.rotation.x = Math.sin(phase + Math.PI) * 0.34;
    this.rightArm.rotation.x = Math.sin(phase) * 0.34;
    this.leftLeg.rotation.x = Math.sin(phase) * 0.24;
    this.rightLeg.rotation.x = Math.sin(phase + Math.PI) * 0.24;
  }

  public updateWake(
    realDt: number,
    speedMps: number,
    allowVisible = true,
    wakeSkewRatio = 0
  ): void {
    if (this.wakeRibbon) {
      this.wakeRibbon.update(realDt, speedMps, allowVisible, wakeSkewRatio);
    }
  }

  public setLateralLean(leanAngleRad: number): void {
    this.torsoGroup.rotation.z = leanAngleRad;
  }

  public setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  public setNameTagOpacity(alpha: number): void {
    if (this.nameSprite) {
      (this.nameSprite.material as THREE.SpriteMaterial).opacity = 0.86 * alpha;
    }
  }

  public dispose(): void {
    // Only dispose per-instance assets (shared geometries/materials stay cached for zero GC churn)
    this.wakeRibbon?.dispose();
    if (this.nameSprite) {
      const mat = this.nameSprite.material as THREE.SpriteMaterial;
      mat.map?.dispose();
      mat.dispose();
    }
  }
}

export function createRunnerMesh(options: RunnerMeshOptions): RunnerMesh {
  return new RunnerMesh(options);
}
