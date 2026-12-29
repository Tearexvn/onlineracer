import { AID_STATION_DISTANCES, RACE_DISTANCE_M } from '../constants';
import { RouteSystem } from '../game/RouteSystem';
import { RunnerState, WindCondition } from '../types';

/**
 * Ultra-lightweight 2D Canvas Blank Minimap Renderer (8–10 Hz, zero per-frame allocations).
 *
 * Displays:
 * - Cardinal compass markers (B / Đ / N / T)
 * - Oriented 5km route line (via RouteSystem.getNormalizedPointAt — ready for curved routes!)
 * - 3 aid station ticks (1.5km, 3.0km, 4.2km)
 * - Player dot (bright emerald) + Bot dots (nearby & lead pack)
 * - Wind arrow (pointing downwind) + compact speed label (e.g. `16 km/h`)
 */
export class MinimapRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly ptScratch = { x: 0, y: 0 };
  private readonly startScratch = { x: 0, y: 0 };
  private readonly endScratch = { x: 0, y: 0 };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
  }

  public render(params: {
    route: RouteSystem;
    wind: WindCondition;
    player?: RunnerState | null;
    bots?: readonly RunnerState[];
    previewOnly?: boolean;
  }): void {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const radius = Math.min(w, h) * 0.36;

    ctx.clearRect(0, 0, w, h);

    // 1. Subtle compass crosshair guides (clean blank dark canvas)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, 16);
    ctx.lineTo(cx, h - 16);
    ctx.moveTo(16, cy);
    ctx.lineTo(w - 16, cy);
    ctx.stroke();

    // 2. Cardinal Compass Labels (B / Đ / N / T)
    ctx.font = '800 9px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#38bdf8'; // Highlight North (B)
    ctx.fillText('B', cx, 9);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.fillText('N', cx, h - 9);
    ctx.fillText('Đ', w - 9, cy);
    ctx.fillText('T', 9, cy);

    // 3. Oriented 5km Route Line (start -> finish)
    const { route, wind, player, bots, previewOnly = false } = params;
    route.getNormalizedPointAt(0, this.startScratch);
    route.getNormalizedPointAt(RACE_DISTANCE_M, this.endScratch);

    const sx = cx + this.startScratch.x * radius;
    const sy = cy - this.startScratch.y * radius;
    const ex = cx + this.endScratch.x * radius;
    const ey = cy - this.endScratch.y * radius;

    // Route base stroke
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.38)';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    // Inner bright centerline
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    // Start (small white) & Finish (small orange-white ring) endpoints
    ctx.fillStyle = '#e2e8f0';
    ctx.beginPath();
    ctx.arc(sx, sy, 2.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#f97316';
    ctx.beginPath();
    ctx.arc(ex, ey, 3.0, 0, Math.PI * 2);
    ctx.fill();

    // 4. 3 Aid Station markers along the route (1.5km, 3.0km, 4.2km)
    ctx.fillStyle = '#38bdf8';
    for (let i = 0; i < AID_STATION_DISTANCES.length; i++) {
      route.getNormalizedPointAt(AID_STATION_DISTANCES[i], this.ptScratch);
      const ax = cx + this.ptScratch.x * radius;
      const ay = cy - this.ptScratch.y * radius;
      ctx.beginPath();
      ctx.arc(ax, ay, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // 5. Runner Dots (Bot dots + distinct Remote Human dots + prominent Player dot)
    if (!previewOnly && bots) {
      // Perpendicular vector for tiny lateral lane spread on minimap
      const rad = (route.primaryHeadingDeg * Math.PI) / 180;
      const perpX = Math.cos(rad);
      const perpY = Math.sin(rad);

      // First pass: Bot dots (subtle translucent white)
      ctx.fillStyle = 'rgba(248, 250, 252, 0.68)';
      for (let i = 0; i < bots.length; i++) {
        const b = bots[i];
        if (b.isPlayer || b.isRemote) continue;
        route.getNormalizedPointAt(b.distanceM, this.ptScratch);
        const lat = (b.x / 5.4) * 2.2;
        const bx = cx + this.ptScratch.x * radius + perpX * lat;
        const by = cy - this.ptScratch.y * radius + perpY * lat;
        ctx.beginPath();
        ctx.arc(bx, by, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }

      // Second pass: Remote real human players (bright sky-blue with crisp light ring)
      ctx.fillStyle = '#38bdf8';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.2;
      for (let i = 0; i < bots.length; i++) {
        const b = bots[i];
        if (!b.isRemote) continue;
        route.getNormalizedPointAt(b.distanceM, this.ptScratch);
        const lat = (b.x / 5.4) * 2.2;
        const rx = cx + this.ptScratch.x * radius + perpX * lat;
        const ry = cy - this.ptScratch.y * radius + perpY * lat;
        ctx.beginPath();
        ctx.arc(rx, ry, 2.9, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    if (!previewOnly && player) {
      route.getNormalizedPointAt(player.distanceM, this.ptScratch);
      const px = cx + this.ptScratch.x * radius;
      const py = cy - this.ptScratch.y * radius;

      ctx.fillStyle = '#10b981';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(px, py, 3.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // 6. Compact Wind Arrow + Speed Badge in bottom-right corner of minimap
    const wx = w - 20;
    const wy = h - 22;
    const blowRad = (wind.blowTowardDeg * Math.PI) / 180;
    const arrowLen = 8.5;
    const dx = Math.sin(blowRad) * arrowLen;
    const dy = -Math.cos(blowRad) * arrowLen;

    // Arrow shaft
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 1.8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(wx - dx * 0.65, wy - dy * 0.65);
    ctx.lineTo(wx + dx * 0.75, wy + dy * 0.75);
    ctx.stroke();

    // Arrow head
    const headAngle = Math.atan2(dy, dx);
    const tipX = wx + dx * 0.75;
    const tipY = wy + dy * 0.75;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(
      tipX - Math.cos(headAngle - 0.55) * 4.5,
      tipY - Math.sin(headAngle - 0.55) * 4.5
    );
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(
      tipX - Math.cos(headAngle + 0.55) * 4.5,
      tipY - Math.sin(headAngle + 0.55) * 4.5
    );
    ctx.stroke();

    // Wind speed text right underneath arrow
    ctx.font = '700 8px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#fde68a';
    ctx.textAlign = 'center';
    ctx.fillText(`${wind.speedKmh}km/h`, wx, h - 7);
  }
}
