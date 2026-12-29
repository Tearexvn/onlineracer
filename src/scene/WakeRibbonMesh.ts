import * as THREE from 'three';
import { AERO_FLARE_X, AERO_SHOULDER_X } from '../constants';
import { computeWakeMetrics } from '../game/AerodynamicsSystem';

const VERTEX_SHADER = /* glsl */ `
  uniform float uLength;
  uniform float uTime;
  uniform float uSkewRatio;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec3 pos = position;

    // uv.y goes 0.0 (at runner shoulders) -> 1.0 (end of turbulent tail)
    float u = uv.y;
    float side = sign(pos.x); // -1.0 left ribbon, +1.0 right ribbon

    // Subtle longitudinal stretch + outward V-flare + crosswind lateral skew!
    float zOffset = 0.24 + u * uLength;
    float skewX = zOffset * uSkewRatio;
    float centerOffset = (${AERO_SHOULDER_X.toFixed(3)} + u * ${AERO_FLARE_X.toFixed(3)}) * side + skewX;

    // Gentle organic air wave, slightly livelier in the turbulent tail (u > 0.65)
    float tailFactor = smoothstep(0.55, 1.0, u);
    float waveX = sin(u * 9.0 - uTime * 7.5 + side * 1.4) * (0.018 + tailFactor * 0.045);
    float waveY = cos(u * 7.0 - uTime * 6.0 + side) * (0.012 + tailFactor * 0.03);

    // Whisper-thin ribbon width that diffuses smoothly into the tail
    float halfWidth = mix(0.024, 0.062, u);
    float across = (uv.x - 0.5) * 2.0; // -1..1 across ribbon width

    vec3 displaced = vec3(
      centerOffset + across * halfWidth * 0.85 + waveX,
      pos.y + across * halfWidth * 0.52 * side + waveY - u * 0.14,
      zOffset
    );

    gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform float uOpacity;
  uniform float uTime;
  varying vec2 vUv;

  void main() {
    float u = vUv.y;

    // Soft feathered lateral edges (0 at edges, 1 at ribbon core)
    float edgeFade = sin(vUv.x * 3.14159265);
    edgeFade = pow(max(edgeFade, 0.0), 1.35);

    // Smooth fade-in behind shoulders and soft dissolve in turbulent tail
    float headFade = smoothstep(0.0, 0.2, u);
    float tailFade = 1.0 - smoothstep(0.5, 1.0, u);

    // Delicate backward-flowing airflow wisps
    float flow1 = 0.68 + 0.32 * sin(u * 16.0 - uTime * 11.5);
    float flow2 = 0.78 + 0.22 * sin(u * 29.0 - uTime * 16.0 + vUv.x * 4.0);

    // Subtle wispy break-up in the turbulent tail (u > 0.65)
    float tailBreak = mix(1.0, 0.55 + 0.45 * sin(u * 24.0 - uTime * 9.0), smoothstep(0.62, 0.95, u));

    float alpha = uOpacity * edgeFade * headFade * tailFade * flow1 * flow2 * tailBreak;
    if (alpha < 0.0008) discard;

    // Soft airy gray-white tint blending subtly with daytime air & asphalt
    vec3 color = vec3(0.82, 0.87, 0.92);
    gl_FragColor = vec4(color, alpha);
  }
`;

let cachedWakeGeometry: THREE.BufferGeometry | null = null;

function getSharedWakeGeometry(): THREE.BufferGeometry {
  if (cachedWakeGeometry) return cachedWakeGeometry;

  const segments = 12;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const sides = [-1, 1];
  let vertexOffset = 0;

  for (const side of sides) {
    for (let i = 0; i <= segments; i++) {
      const u = i / segments;
      positions.push(side * 0.5, 1.08, 0);
      uvs.push(0, u);

      positions.push(side * 0.5, 1.08, 0);
      uvs.push(1, u);

      if (i < segments) {
        const row = vertexOffset + i * 2;
        indices.push(row, row + 1, row + 2);
        indices.push(row + 1, row + 3, row + 2);
      }
    }
    vertexOffset += (segments + 1) * 2;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.0, 4.0), 9.0);

  cachedWakeGeometry = geo;
  return geo;
}

export class WakeRibbonMesh {
  public readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private currentLength = 0;
  private currentOpacity = 0;

  constructor() {
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      uniforms: {
        uLength: { value: 0 },
        uOpacity: { value: 0 },
        uTime: { value: Math.random() * 20 },
        uSkewRatio: { value: 0 },
      },
      transparent: true,
      blending: THREE.NormalBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.Mesh(getSharedWakeGeometry(), this.material);
    this.mesh.visible = false;
    this.mesh.renderOrder = 1;
    this.mesh.frustumCulled = false;
  }

  public update(realDt: number, speedMps: number, allowVisible = true, wakeSkewRatio = 0): void {
    if (!allowVisible) {
      this.currentOpacity = 0;
      this.mesh.visible = false;
      return;
    }

    const metrics = computeWakeMetrics(speedMps);
    const targetOpacity = metrics.active ? metrics.opacity : 0;
    const targetLength = metrics.active ? metrics.lengthWorld : this.currentLength;

    const blend = Math.min(1, realDt * 6.0);
    this.currentOpacity += (targetOpacity - this.currentOpacity) * blend;
    if (metrics.active) {
      this.currentLength += (targetLength - this.currentLength) * blend;
    }

    if (this.currentOpacity < 0.0015) {
      this.mesh.visible = false;
      return;
    }

    this.mesh.visible = true;
    this.material.uniforms.uOpacity.value = this.currentOpacity;
    this.material.uniforms.uLength.value = Math.max(1.2, this.currentLength);
    this.material.uniforms.uSkewRatio.value = wakeSkewRatio;
    this.material.uniforms.uTime.value += realDt * (0.8 + speedMps * 0.25);
  }

  public dispose(): void {
    // Only dispose per-instance material; shared geometry stays cached
    this.material.dispose();
  }
}
