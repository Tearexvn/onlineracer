import * as THREE from 'three';

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Formats seconds into mm:ss
 */
export function formatTime(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '00:00';
  const rounded = Math.floor(totalSeconds);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Formats speed (m/s) into pace string "m:ss" (per km)
 */
export function formatPaceFromSpeed(speedMps: number): string {
  if (!Number.isFinite(speedMps) || speedMps <= 0.2) return '--:--';
  const secPerKm = 1000 / speedMps;
  return formatPaceSeconds(secPerKm);
}

/**
 * Formats seconds per km into "m:ss"
 */
export function formatPaceSeconds(secPerKm: number): string {
  if (!Number.isFinite(secPerKm) || secPerKm <= 0 || secPerKm > 3600) return '--:--';
  const rounded = Math.round(secPerKm);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Creates a crisp CanvasTexture for signs, banners, and distance markers.
 */
export function createSignTexture(
  title: string,
  subtitle: string | null,
  bgColor: string,
  textColor: string,
  borderColor = '#ffffff',
  width = 512,
  height = 256
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 10;
  ctx.strokeRect(8, 8, width - 16, height - 16);

  ctx.fillStyle = textColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (subtitle) {
    ctx.font = `900 ${Math.floor(height * 0.34)}px Inter, system-ui, sans-serif`;
    ctx.fillText(title, width / 2, height * 0.38);
    ctx.font = `700 ${Math.floor(height * 0.2)}px Inter, system-ui, sans-serif`;
    ctx.fillText(subtitle, width / 2, height * 0.72);
  } else {
    ctx.font = `900 ${Math.floor(height * 0.44)}px Inter, system-ui, sans-serif`;
    ctx.fillText(title, width / 2, height / 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Creates a floating name badge texture for opponent runners.
 */
export function createNameTagTexture(name: string, accentHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, 256, 64);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
  ctx.beginPath();
  ctx.roundRect(12, 10, 232, 44, 14);
  ctx.fill();

  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 22px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(name.slice(0, 14), 128, 33);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
