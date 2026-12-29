import {
  DatabaseReference,
  get,
  off,
  onDisconnect,
  onValue,
  ref,
  remove,
  set,
  update,
} from 'firebase/database';
import { generateTournamentField } from '../game/BotGenerator';
import { generateMatchSeed, withSeededMathRandom } from '../utils/seededRandom';
import { FirebaseService, firebaseService } from './FirebaseService';

export type QuickMatchRoomStatus = 'waiting' | 'briefing' | 'racing' | 'finished';

export interface QuickMatchRoomMeta {
  status: QuickMatchRoomStatus;
  hostId: string;
  matchSeed: number;
  raceScale: 'medium';
  sharedVO2max: number;
  maxPlayers: number;
  createdAt: number;
  waitEndAt: number;
  briefingEndAt: number;
  startAt: number;
  humanOrder?: string[];
}

export interface QuickMatchPlayerNode {
  id: string;
  name: string;
  color: number;
  isReady: boolean;
  x: number;
  z: number; // race distanceM
  speed: number; // m/s
  pace: number; // sec/km
  hr: number; // bpm
  status: QuickMatchRoomStatus;
  finishTime: number | null;
  lastUpdate: number;
}

export interface QuickMatchSnapshot {
  roomId: string;
  meta: QuickMatchRoomMeta;
  players: Record<string, QuickMatchPlayerNode>;
  activePlayerIds: string[];
  isHost: boolean;
  myPlayerId: string;
  serverNowMs: number;
}

export interface MatchmakerCallbacks {
  onUpdate: (snapshot: QuickMatchSnapshot) => void;
  onPhaseTransition: (status: QuickMatchRoomStatus, snapshot: QuickMatchSnapshot) => void;
  onError: (message: string) => void;
}

export const QUICK_MATCH_MAX_PLAYERS = 15;
export const QUICK_MATCH_WAIT_MS = 12_000; // 12s waiting room (within 10–15s)
export const QUICK_MATCH_BRIEFING_MS = 5_500; // 5.5s synced Pre-Race Briefing (within 5–6s)
export const QUICK_MATCH_COUNTDOWN_MS = 3_000; // 3-2-1 synced start

const REMOTE_PLAYER_COLOR_PALETTE = [
  0x06b6d4, // Cyan
  0x38bdf8, // Sky
  0xf59e0b, // Amber
  0xec4899, // Pink
  0xa855f7, // Purple
  0xf97316, // Orange
  0x22d3ee, // Bright Cyan
  0xeab308, // Yellow
  0xf43f5e, // Rose
  0x6366f1, // Indigo
];

/**
 * Handles Quick Match room discovery, creation, host election/failover,
 * synchronized waiting -> briefing -> racing transitions, and room cleanup
 * on Firebase Realtime Database (`rooms/{roomId}`).
 */
export class MultiplayerMatchmaker {
  private readonly service: FirebaseService;
  public readonly myPlayerId: string;
  public readonly myColor: number;

  private roomId: string | null = null;
  private roomRef: DatabaseReference | null = null;
  private metaRef: DatabaseReference | null = null;
  private playersRef: DatabaseReference | null = null;
  private myPlayerRef: DatabaseReference | null = null;

  private currentMeta: QuickMatchRoomMeta | null = null;
  private currentPlayers: Record<string, QuickMatchPlayerNode> = {};
  private lastEmittedStatus: QuickMatchRoomStatus | null = null;
  private callbacks: MatchmakerCallbacks | null = null;
  private hostTickTimer: number | null = null;
  private isLeaving = false;

  constructor(service: FirebaseService = firebaseService) {
    this.service = service;
    const rand = Math.random().toString(36).slice(2, 8);
    this.myPlayerId = `u_${Date.now().toString(36)}_${rand}`;
    this.myColor =
      REMOTE_PLAYER_COLOR_PALETTE[Math.floor(Math.random() * REMOTE_PLAYER_COLOR_PALETTE.length)];
  }

  public get activeRoomId(): string | null {
    return this.roomId;
  }

  public get meta(): QuickMatchRoomMeta | null {
    return this.currentMeta;
  }

  public get players(): Record<string, QuickMatchPlayerNode> {
    return this.currentPlayers;
  }

  public getServerNow(): number {
    return this.service.getServerNow();
  }

  /**
   * Scans `rooms` for an open `waiting` room (< 15 players) or creates a new one
   * locked to `Giải Phong trào • Quy mô Trung bình` with a deterministic `matchSeed` & `sharedVO2max`.
   */
  public async joinOrCreateQuickMatch(
    playerName: string,
    callbacks: MatchmakerCallbacks
  ): Promise<boolean> {
    const db = this.service.getDatabase();
    if (!db || !this.service.isConnected) {
      callbacks.onError('Server đang Offline. Không thể ghép trận Online.');
      return false;
    }

    await this.leaveRoom();
    this.isLeaving = false;
    this.callbacks = callbacks;
    this.lastEmittedStatus = null;

    const cleanName = playerName.trim().slice(0, 18) || 'Runner VN';
    const now = this.service.getServerNow();

    try {
      const roomsRootRef = ref(db, 'rooms');
      const snap = await get(roomsRootRef);
      const allRooms = (snap.val() as Record<string, { meta?: QuickMatchRoomMeta; players?: Record<string, QuickMatchPlayerNode> }> | null) ?? {};

      let targetRoomId: string | null = null;
      let bestRemainingMs = Infinity;

      for (const [rId, roomData] of Object.entries(allRooms)) {
        if (!rId.startsWith('qm_')) continue;
        const meta = roomData?.meta;
        const players = roomData?.players ?? {};
        const playerList = Object.values(players);

        // Opportunistic cleanup of empty / finished / stale rooms
        const isEmpty = playerList.length === 0;
        const isOldFinished = meta?.status === 'finished' && now - (meta.createdAt || 0) > 60_000;
        const isStaleWaiting = meta?.status === 'waiting' && now - (meta.createdAt || 0) > 120_000;
        const isVeryOld = now - (meta?.createdAt || 0) > 600_000; // > 10 min
        if (!meta || isEmpty || isOldFinished || isStaleWaiting || isVeryOld) {
          remove(ref(db, `rooms/${rId}`)).catch(() => {});
          continue;
        }

        const activeCount = playerList.filter(
          (p) => now - (p.lastUpdate || 0) < 15_000
        ).length;
        const remainingMs = (meta.waitEndAt || 0) - now;

        if (
          meta.status === 'waiting' &&
          meta.raceScale === 'medium' &&
          activeCount < (meta.maxPlayers || QUICK_MATCH_MAX_PLAYERS) &&
          remainingMs > 1_200
        ) {
          // Prefer the room closest to starting so players fill one room together
          if (remainingMs < bestRemainingMs) {
            bestRemainingMs = remainingMs;
            targetRoomId = rId;
          }
        }
      }

      if (!targetRoomId) {
        // Create a brand new Quick Match room as Host
        targetRoomId = `qm_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const matchSeed = generateMatchSeed();
        // Deterministically preview Medium scale field with matchSeed to pick sharedVO2max
        const previewGrid = withSeededMathRandom(matchSeed, () =>
          generateTournamentField('amateur_race', 0, 'medium')
        );
        const sharedVO2max = previewGrid.playerVO2max;

        const newMeta: QuickMatchRoomMeta = {
          status: 'waiting',
          hostId: this.myPlayerId,
          matchSeed,
          raceScale: 'medium',
          sharedVO2max,
          maxPlayers: QUICK_MATCH_MAX_PLAYERS,
          createdAt: now,
          waitEndAt: now + QUICK_MATCH_WAIT_MS,
          briefingEndAt: 0,
          startAt: 0,
        };

        await set(ref(db, `rooms/${targetRoomId}/meta`), newMeta);
        this.currentMeta = newMeta;
      }

      this.roomId = targetRoomId;
      this.roomRef = ref(db, `rooms/${targetRoomId}`);
      this.metaRef = ref(db, `rooms/${targetRoomId}/meta`);
      this.playersRef = ref(db, `rooms/${targetRoomId}/players`);
      this.myPlayerRef = ref(db, `rooms/${targetRoomId}/players/${this.myPlayerId}`);

      const myNode: QuickMatchPlayerNode = {
        id: this.myPlayerId,
        name: cleanName,
        color: this.myColor,
        isReady: true,
        x: 0,
        z: 0,
        speed: 0,
        pace: 0,
        hr: 76,
        status: 'waiting',
        finishTime: null,
        lastUpdate: this.service.getServerNow(),
      };

      await set(this.myPlayerRef, myNode);
      onDisconnect(this.myPlayerRef).remove().catch(() => {});

      this.subscribeRoom();
      this.startHostLoop();
      return true;
    } catch (err) {
      console.warn('[MultiplayerMatchmaker] Không thể ghép trận:', err);
      callbacks.onError('Không thể kết nối phòng ghép trận. Vui lòng thử lại.');
      await this.leaveRoom();
      return false;
    }
  }

  private subscribeRoom(): void {
    if (!this.metaRef || !this.playersRef) return;

    onValue(
      this.metaRef,
      (snap) => {
        if (this.isLeaving) return;
        const val = snap.val() as QuickMatchRoomMeta | null;
        if (!val) return;
        this.currentMeta = val;
        this.emitSnapshot();
      },
      () => {
        this.callbacks?.onError('Mất kết nối đồng bộ phòng đua.');
      }
    );

    onValue(
      this.playersRef,
      (snap) => {
        if (this.isLeaving) return;
        const val = (snap.val() as Record<string, QuickMatchPlayerNode> | null) ?? {};
        this.currentPlayers = val;
        this.ensureHostAlive();
        this.emitSnapshot();
      },
      () => {
        // Ignore transient read hiccups
      }
    );
  }

  private getActivePlayerIds(): string[] {
    const now = this.service.getServerNow();
    const ids: string[] = [];
    for (const [id, p] of Object.entries(this.currentPlayers)) {
      if (!p) continue;
      // Keep finished players or active players updated within 15s (waiting/briefing) or 6s (racing)
      const timeoutMs = this.currentMeta?.status === 'racing' ? 6_000 : 15_000;
      if (p.status === 'finished' || id === this.myPlayerId || now - (p.lastUpdate || 0) <= timeoutMs) {
        ids.push(id);
      }
    }
    ids.sort();
    return ids;
  }

  /**
   * Host Failover: if original Host disconnects before or during race,
   * the lexicographically smallest active playerId claims Host automatically.
   */
  private ensureHostAlive(): void {
    if (!this.currentMeta || !this.metaRef || this.isLeaving) return;
    const activeIds = this.getActivePlayerIds();
    if (activeIds.length === 0) return;

    if (!activeIds.includes(this.currentMeta.hostId) && activeIds[0] === this.myPlayerId) {
      update(this.metaRef, { hostId: this.myPlayerId }).catch(() => {});
    }
  }

  private startHostLoop(): void {
    this.stopHostLoop();
    this.hostTickTimer = window.setInterval(() => {
      if (this.isLeaving || !this.currentMeta || !this.metaRef) return;

      const now = this.service.getServerNow();
      // Keep my heartbeat fresh during waiting/briefing so others know I am connected
      if (
        this.myPlayerRef &&
        (this.currentMeta.status === 'waiting' || this.currentMeta.status === 'briefing')
      ) {
        update(this.myPlayerRef, {
          status: this.currentMeta.status,
          lastUpdate: now,
        }).catch(() => {});
      }

      this.ensureHostAlive();
      this.emitSnapshot();

      // Only Host advances room status transitions
      if (this.currentMeta.hostId !== this.myPlayerId) return;

      const activeIds = this.getActivePlayerIds();
      if (this.currentMeta.status === 'waiting') {
        const isFull = activeIds.length >= (this.currentMeta.maxPlayers || QUICK_MATCH_MAX_PLAYERS);
        const isWaitDone = now >= this.currentMeta.waitEndAt;
        if (isFull || isWaitDone) {
          const briefingEndAt = now + QUICK_MATCH_BRIEFING_MS;
          const startAt = briefingEndAt + QUICK_MATCH_COUNTDOWN_MS;
          update(this.metaRef, {
            status: 'briefing',
            humanOrder: activeIds,
            briefingEndAt,
            startAt,
          }).catch(() => {});
        }
      } else if (this.currentMeta.status === 'briefing') {
        if (now >= this.currentMeta.briefingEndAt) {
          update(this.metaRef, { status: 'racing' }).catch(() => {});
        }
      } else if (this.currentMeta.status === 'racing') {
        // Mark room finished once all active human players have finished
        if (activeIds.length > 0) {
          const allFinished = activeIds.every((id) => this.currentPlayers[id]?.status === 'finished');
          if (allFinished) {
            update(this.metaRef, { status: 'finished' }).catch(() => {});
          }
        }
      }
    }, 250);
  }

  private stopHostLoop(): void {
    if (this.hostTickTimer !== null) {
      window.clearInterval(this.hostTickTimer);
      this.hostTickTimer = null;
    }
  }

  private emitSnapshot(): void {
    if (!this.roomId || !this.currentMeta || !this.callbacks) return;
    const activePlayerIds = this.getActivePlayerIds();
    const snapshot: QuickMatchSnapshot = {
      roomId: this.roomId,
      meta: this.currentMeta,
      players: this.currentPlayers,
      activePlayerIds,
      isHost: this.currentMeta.hostId === this.myPlayerId,
      myPlayerId: this.myPlayerId,
      serverNowMs: this.service.getServerNow(),
    };

    this.callbacks.onUpdate(snapshot);

    if (this.currentMeta.status !== this.lastEmittedStatus) {
      this.lastEmittedStatus = this.currentMeta.status;
      this.callbacks.onPhaseTransition(this.currentMeta.status, snapshot);
    }
  }

  /**
   * Leaves the current room, removes player node, and deletes the whole `rooms/{roomId}` node
   * if the room is now empty or finished so Firebase stays clean.
   */
  public async leaveRoom(): Promise<void> {
    this.isLeaving = true;
    this.stopHostLoop();

    const prevRoomRef = this.roomRef;
    const prevMetaRef = this.metaRef;
    const prevPlayersRef = this.playersRef;
    const prevMyPlayerRef = this.myPlayerRef;

    if (prevMetaRef) off(prevMetaRef);
    if (prevPlayersRef) off(prevPlayersRef);

    this.roomId = null;
    this.roomRef = null;
    this.metaRef = null;
    this.playersRef = null;
    this.myPlayerRef = null;
    this.currentMeta = null;
    this.currentPlayers = {};
    this.lastEmittedStatus = null;
    this.callbacks = null;

    if (prevMyPlayerRef) {
      try {
        await remove(prevMyPlayerRef);
      } catch {
        // Ignore network errors during exit
      }
    }

    // If room now has 0 players remaining, clean up entire room node
    if (prevRoomRef && prevPlayersRef) {
      try {
        const remSnap = await get(prevPlayersRef);
        const remaining = remSnap.val();
        if (!remaining || Object.keys(remaining).length === 0) {
          await remove(prevRoomRef);
        }
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}
