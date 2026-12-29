import { DatabaseReference, off, onValue, ref, update } from 'firebase/database';
import { clamp, lerp } from '../utils';
import { FirebaseService, firebaseService } from './FirebaseService';
import { QuickMatchPlayerNode, QuickMatchRoomStatus } from './MultiplayerMatchmaker';

export interface RemoteInterpolatedPlayer {
  id: string;
  name: string;
  color: number;
  // Smooth interpolated state (used by 3D mesh, Aerodynamics, Collision, & Minimap)
  x: number;
  distanceM: number;
  speedMps: number;
  paceSecPerKm: number;
  hr: number;
  // Network target values received from Firebase (5–8 Hz)
  targetX: number;
  targetDistanceM: number;
  targetSpeedMps: number;
  // Status & disconnect handling
  status: QuickMatchRoomStatus;
  finished: boolean;
  finishTimeSec: number | null;
  lastReceivedLocalMs: number;
  lastServerUpdateMs: number;
  fadeAlpha: number; // 1.0 active, smoothly fades 3.0s -> 4.8s on disconnect
}

export interface RemoteFinishRecord {
  id: string;
  name: string;
  finishTimeSec: number;
  vo2max: number;
}

export interface LocalSyncPayload {
  x: number;
  z: number; // distanceM
  speed: number; // m/s
  pace: number; // sec/km
  hr: number;
  status: QuickMatchRoomStatus;
  finishTime: number | null;
}

const PUSH_INTERVAL_MS = 150; // ~6.67 Hz (right in the middle of 125–200ms)
const STALE_FADE_START_MS = 3_200; // Start fading if no update for 3.2s
const STALE_REMOVE_MS = 4_800; // Remove frozen/disconnected runner at 4.8s (within 3–5s)

/**
 * Lightweight 5–8 Hz real-time position synchronizer with zero-GC linear interpolation
 * and safe disconnect fading/removal for Quick Match Multiplayer.
 */
export class NetworkSyncManager {
  private readonly service: FirebaseService;
  private roomId: string | null = null;
  private myPlayerId: string | null = null;
  private sharedVO2max = 55;

  private playersRef: DatabaseReference | null = null;
  private myPlayerRef: DatabaseReference | null = null;

  public readonly remotePlayers = new Map<string, RemoteInterpolatedPlayer>();
  public readonly finishedRecords = new Map<string, RemoteFinishRecord>();

  private lastPushLocalMs = 0;
  private onRemoteFinishCallback: (() => void) | null = null;

  constructor(service: FirebaseService = firebaseService) {
    this.service = service;
  }

  public get isActive(): boolean {
    return this.roomId !== null && this.myPlayerRef !== null;
  }

  /**
   * Attaches to an active Quick Match room for 5–8 Hz player telemetry sync.
   */
  public attachRoom(
    roomId: string,
    myPlayerId: string,
    sharedVO2max: number,
    onRemoteFinish?: () => void
  ): void {
    this.detach();
    const db = this.service.getDatabase();
    if (!db) return;

    this.roomId = roomId;
    this.myPlayerId = myPlayerId;
    this.sharedVO2max = sharedVO2max;
    this.onRemoteFinishCallback = onRemoteFinish ?? null;
    this.lastPushLocalMs = 0;

    this.playersRef = ref(db, `rooms/${roomId}/players`);
    this.myPlayerRef = ref(db, `rooms/${roomId}/players/${myPlayerId}`);

    onValue(
      this.playersRef,
      (snap) => {
        const data = (snap.val() as Record<string, QuickMatchPlayerNode> | null) ?? {};
        const localNow = performance.now();
        const presentIds = new Set<string>();
        let newFinishDetected = false;

        for (const [id, node] of Object.entries(data)) {
          if (!node || id === this.myPlayerId) continue;
          presentIds.add(id);

          const isFinished = node.status === 'finished' || typeof node.finishTime === 'number';
          if (isFinished && typeof node.finishTime === 'number') {
            const existingRec = this.finishedRecords.get(id);
            if (!existingRec || Math.abs(existingRec.finishTimeSec - node.finishTime) > 0.05) {
              this.finishedRecords.set(id, {
                id,
                name: node.name || 'Người chơi',
                finishTimeSec: node.finishTime,
                vo2max: this.sharedVO2max,
              });
              newFinishDetected = true;
            }
          }

          let remote = this.remotePlayers.get(id);
          if (!remote) {
            remote = {
              id,
              name: node.name || 'Người chơi',
              color: typeof node.color === 'number' ? node.color : 0x38bdf8,
              x: node.x ?? 0,
              distanceM: node.z ?? 0,
              speedMps: node.speed ?? 0,
              paceSecPerKm: node.pace ?? 0,
              hr: node.hr ?? 110,
              targetX: node.x ?? 0,
              targetDistanceM: node.z ?? 0,
              targetSpeedMps: node.speed ?? 0,
              status: node.status ?? 'racing',
              finished: isFinished,
              finishTimeSec: typeof node.finishTime === 'number' ? node.finishTime : null,
              lastReceivedLocalMs: localNow,
              lastServerUpdateMs: node.lastUpdate ?? 0,
              fadeAlpha: 1.0,
            };
            this.remotePlayers.set(id, remote);
          } else {
            // Only bump local freshness timestamp when server `lastUpdate` actually advanced
            if ((node.lastUpdate ?? 0) !== remote.lastServerUpdateMs) {
              remote.lastReceivedLocalMs = localNow;
              remote.lastServerUpdateMs = node.lastUpdate ?? 0;
            }
            remote.name = node.name || remote.name;
            remote.targetX = node.x ?? remote.targetX;
            remote.targetDistanceM = node.z ?? remote.targetDistanceM;
            remote.targetSpeedMps = node.speed ?? remote.targetSpeedMps;
            remote.paceSecPerKm = node.pace ?? remote.paceSecPerKm;
            remote.hr = node.hr ?? remote.hr;
            remote.status = node.status ?? remote.status;
            remote.finished = isFinished;
            if (typeof node.finishTime === 'number') {
              remote.finishTimeSec = node.finishTime;
            }
          }
        }

        // Remove players who explicitly left Firebase `players` node
        for (const id of this.remotePlayers.keys()) {
          if (!presentIds.has(id)) {
            this.remotePlayers.delete(id);
          }
        }

        if (newFinishDetected && this.onRemoteFinishCallback) {
          this.onRemoteFinishCallback();
        }
      },
      () => {
        // Ignore transient read errors; stale watchdog handles cleanup safely
      }
    );
  }

  /**
   * Sends local player's telemetry to Firebase throttled to ~6.6 Hz (150ms).
   * Pass `force = true` for critical transitions (start / finish).
   */
  public pushLocalState(payload: LocalSyncPayload, force = false): void {
    if (!this.myPlayerRef || !this.service.isConnected) return;
    const now = performance.now();
    if (!force && now - this.lastPushLocalMs < PUSH_INTERVAL_MS) return;
    this.lastPushLocalMs = now;

    update(this.myPlayerRef, {
      x: Math.round(payload.x * 100) / 100,
      z: Math.round(payload.z * 100) / 100,
      speed: Math.round(payload.speed * 100) / 100,
      pace: Math.round(payload.pace * 10) / 10,
      hr: Math.round(payload.hr),
      status: payload.status,
      finishTime: payload.finishTime !== null ? Math.round(payload.finishTime * 100) / 100 : null,
      lastUpdate: this.service.getServerNow(),
    }).catch(() => {});
  }

  /**
   * Zero-GC per-frame interpolation + disconnect watchdog (fades and removes stalled peers in 3.2–4.8s).
   */
  public stepInterpolation(realDt: number, raceDt: number): void {
    if (this.remotePlayers.size === 0) return;

    const localNow = performance.now();
    const posBlend = clamp(realDt * 8.5, 0, 1);
    const xBlend = clamp(realDt * 10.0, 0, 1);

    for (const [id, r] of this.remotePlayers.entries()) {
      const ageMs = localNow - r.lastReceivedLocalMs;

      if (!r.finished && ageMs > STALE_REMOVE_MS) {
        this.remotePlayers.delete(id);
        continue;
      }

      if (!r.finished && ageMs > STALE_FADE_START_MS) {
        r.fadeAlpha = clamp(
          1 - (ageMs - STALE_FADE_START_MS) / (STALE_REMOVE_MS - STALE_FADE_START_MS),
          0,
          1
        );
      } else {
        r.fadeAlpha = 1.0;
      }

      // Mild dead-reckoning + smooth lerp toward latest received network target
      if (!r.finished && r.status === 'racing' && ageMs < 600) {
        r.targetDistanceM += r.targetSpeedMps * raceDt * 0.25;
      }

      // Snap if absurdly far out of sync (e.g. tab backgrounded), otherwise smooth lerp
      if (Math.abs(r.targetDistanceM - r.distanceM) > 35) {
        r.distanceM = r.targetDistanceM;
      } else {
        r.distanceM = lerp(r.distanceM, r.targetDistanceM, posBlend);
      }
      r.x = lerp(r.x, r.targetX, xBlend);
      r.speedMps = lerp(r.speedMps, r.targetSpeedMps, posBlend);
    }
  }

  public detach(): void {
    if (this.playersRef) {
      off(this.playersRef);
      this.playersRef = null;
    }
    this.myPlayerRef = null;
    this.roomId = null;
    this.myPlayerId = null;
    this.remotePlayers.clear();
    this.finishedRecords.clear();
    this.onRemoteFinishCallback = null;
  }
}
