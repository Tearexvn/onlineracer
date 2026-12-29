import * as THREE from 'three';
import { GRAPHICS_PRESET } from '../config/balanceConfig';
import { AERO_MAX_OPACITY, WORLD_Z_PER_METER } from '../constants';
import { DraftingClusterSet } from '../game/AerodynamicsSystem';
import { clamp } from '../utils';

const CLUSTER_VERTEX_SHADER = /* glsl */ `
  uniform float uWidth;
  uniform float uLength;
  uniform float uSkewRatio;
  uniform float uTime;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    // uv.x: 0..1 across cluster width; uv.y: 0 (rear of cluster) -> 1 (end of shadow)
    float u = uv.y;
    float across = (uv.x - 0.5) * 2.0;
    float zOffset = 0.2 + u * uLength;
    float skewX = zOffset * uSkewRatio;
    float halfW = uWidth * 0.5 + u * 0.22;
    float waveY = sin(u * 6.0 - uTime * 5.0 + across * 2.0) * 0.025;

    vec3 displaced = vec3(
      across * halfW + skewX,
      0.88 - u * 0.14 + waveY,
      zOffset
    );
    gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
  }
`;

const CLUSTER_FRAGMENT_SHADER = /* glsl */ `
  uniform float uOpacity;
  uniform float uTime;
  varying vec2 vUv;

  void main() {
    float u = vUv.y;
    // Soft feathered lateral edges + gentle edge-accented airflow veil
    float edge = sin(vUv.x * 3.14159265);
    float bodyFade = pow(max(edge, 0.0), 0.75);
    float headFade = smoothstep(0.0, 0.18, u);
    float tailFade = 1.0 - smoothstep(0.55, 1.0, u);
    float flow = 0.75 + 0.25 * sin(u * 14.0 - uTime * 9.0 + vUv.x * 3.0);

    float alpha = uOpacity * bodyFade * headFade * tailFade * flow;
    if (alpha < 0.0008) discard;

    vec3 color = vec3(0.84, 0.89, 0.94);
    gl_FragColor = vec4(color, alpha);
  }
`;

/**
 * Pooled ultra-light 3D Merged Drafting Cluster Shadow renderer (max 6 reusable meshes, zero GC).
 * Renders a single contiguous, crosswind-skewed airflow veil (NormalBlending, opacity <= 0.024)
 * behind active runner packs ONLY when close ahead of the Player.
 */
export class DraftClusterMeshPool {
  private readonly sharedGeo: THREE.PlaneGeometry;
  private readonly meshes: THREE.Mesh[] = [];
  private readonly materials: THREE.ShaderMaterial[] = [];

  constructor(scene: THREE.Scene) {
    this.sharedGeo = new THREE.PlaneGeometry(1, 1, 2, 8);
    const poolSize = GRAPHICS_PRESET.maxClusterShadowMeshes;

    for (let i = 0; i < poolSize; i++) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: CLUSTER_VERTEX_SHADER,
        fragmentShader: CLUSTER_FRAGMENT_SHADER,
        uniforms: {
          uWidth: { value: 1.5 },
          uLength: { value: 4.5 },
          uSkewRatio: { value: 0 },
          uOpacity: { value: 0 },
          uTime: { value: i * 1.7 },
        },
        transparent: true,
        blending: THREE.NormalBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });

      const mesh = new THREE.Mesh(this.sharedGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 1;
      mesh.frustumCulled = false;
      scene.add(mesh);

      this.meshes.push(mesh);
      this.materials.push(mat);
    }
  }

  public hideAll(): void {
    for (let i = 0; i < this.meshes.length; i++) {
      this.meshes[i].visible = false;
    }
  }

  public update(
    realDt: number,
    playerDistM: number,
    playerX: number,
    clusters: DraftingClusterSet,
    wakeSkewRatio: number,
    draftEffectiveness: number
  ): void {
    let used = 0;

    if (draftEffectiveness >= 0.15) {
      for (let i = 0; i < clusters.count && used < this.meshes.length; i++) {
        const c = clusters.clusters[i];
        if (!c.active || c.memberCount < 2) continue;

        const dzRearWorld = (c.rearDistM - playerDistM) * WORLD_Z_PER_METER;
        // Only render cluster shadow when close ahead of the Player (low overdraw!)
        if (dzRearWorld < 0.2 || dzRearWorld > 13.5) continue;

        const centerX = (c.minX + c.maxX) * 0.5;
        if (Math.abs(centerX - playerX) > 4.2) continue;

        const mesh = this.meshes[used];
        const mat = this.materials[used];
        used++;

        const width = Math.max(0.95, c.maxX - c.minX);
        const proxFade = clamp(1 - (dzRearWorld - 5.0) / 8.5, 0.35, 1.0);
        // Ultra-faint (strictly <= 0.024, NormalBlending)
        const opacity = Math.min(0.024, AERO_MAX_OPACITY * 1.05) * proxFade * clamp(draftEffectiveness, 0.4, 1.0);

        mesh.visible = true;
        mesh.position.set(centerX, 0, -c.rearDistM * WORLD_Z_PER_METER);
        mat.uniforms.uWidth.value = width;
        mat.uniforms.uLength.value = c.wakeLengthWorld;
        mat.uniforms.uSkewRatio.value = wakeSkewRatio;
        mat.uniforms.uOpacity.value = opacity;
        mat.uniforms.uTime.value += realDt * 1.4;
      }
    }

    for (let i = used; i < this.meshes.length; i++) {
      this.meshes[i].visible = false;
    }
  }

  public dispose(scene: THREE.Scene): void {
    for (let i = 0; i < this.meshes.length; i++) {
      scene.remove(this.meshes[i]);
      this.materials[i].dispose();
    }
    this.sharedGeo.dispose();
  }
}
