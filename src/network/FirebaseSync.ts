import {
  Database,
  DatabaseReference,
  get,
  limitToFirst,
  off,
  onDisconnect,
  onValue,
  orderByChild,
  push,
  query,
  ref,
  set,
} from 'firebase/database';
import { LeaderboardEntry, RemotePlayerData } from '../types';
import { FirebaseService, firebaseService } from './FirebaseService';

export class FirebaseSync {
  private readonly service: FirebaseService;
  private db: Database | null = null;
  private roomRef: DatabaseReference | null = null;
  private playerRef: DatabaseReference | null = null;
  private unsubscribeConn: (() => void) | null = null;

  public readonly playerId: string;
  public isOnline = false;
  public remotePlayers = new Map<string, RemotePlayerData>();

  private lastPushMs = 0;

  constructor(service: FirebaseService = firebaseService) {
    this.service = service;
    this.playerId = `p_${Math.random().toString(36).slice(2, 10)}`;
    this.db = this.service.getDatabase();

    if (this.db) {
      this.unsubscribeConn = this.service.checkConnection((connected) => {
        this.isOnline = connected;
      });
    }
  }

  public joinRoom(roomId: string, playerName: string, color: number): void {
    if (!this.isOnline || !this.db) return;

    const safeRoom = roomId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'race-5k-open';
    this.leaveRoom();

    try {
      this.roomRef = ref(this.db, `rooms/${safeRoom}/players`);
      this.playerRef = ref(this.db, `rooms/${safeRoom}/players/${this.playerId}`);

      const initialData: RemotePlayerData = {
        id: this.playerId,
        name: playerName,
        color,
        distanceM: 0,
        x: 0,
        speedMps: 0,
        finished: false,
        finishTimeSec: null,
        updatedAt: Date.now(),
      };

      set(this.playerRef, initialData).catch(() => {
        this.isOnline = false;
      });
      onDisconnect(this.playerRef).remove().catch(() => {});

      onValue(
        this.roomRef,
        (snapshot) => {
          const data = snapshot.val() as Record<string, RemotePlayerData> | null;
          const now = Date.now();
          const nextMap = new Map<string, RemotePlayerData>();
          if (data) {
            for (const [id, p] of Object.entries(data)) {
              if (id === this.playerId) continue;
              // Ignore stale players (> 25s inactive)
              if (now - (p.updatedAt || 0) > 25000) continue;
              nextMap.set(id, p);
            }
          }
          this.remotePlayers = nextMap;
        },
        () => {
          this.isOnline = false;
        }
      );
    } catch {
      this.isOnline = false;
    }
  }

  public pushPlayerState(state: Omit<RemotePlayerData, 'id' | 'updatedAt'>, force = false): void {
    if (!this.isOnline || !this.playerRef) return;
    const now = performance.now();
    if (!force && now - this.lastPushMs < 100) return; // 10 Hz throttle
    this.lastPushMs = now;

    set(this.playerRef, {
      ...state,
      id: this.playerId,
      updatedAt: Date.now(),
    }).catch(() => {});
  }

  public async submitLeaderboard(entry: LeaderboardEntry): Promise<void> {
    if (!this.isOnline || !this.db) return;
    try {
      const lbRef = ref(this.db, 'leaderboard_5k');
      await push(lbRef, {
        name: entry.name,
        finishTimeSec: entry.finishTimeSec,
        avgPaceSecPerKm: entry.avgPaceSecPerKm,
        timestamp: Date.now(),
      });
    } catch {
      // Ignore write failures silently
    }
  }

  public async fetchLeaderboard(): Promise<LeaderboardEntry[]> {
    if (!this.isOnline || !this.db) return [];
    try {
      const lbQuery = query(
        ref(this.db, 'leaderboard_5k'),
        orderByChild('finishTimeSec'),
        limitToFirst(10)
      );
      const snap = await get(lbQuery);
      const list: LeaderboardEntry[] = [];
      snap.forEach((child) => {
        const val = child.val() as LeaderboardEntry;
        if (val && typeof val.finishTimeSec === 'number') {
          list.push(val);
        }
      });
      return list.sort((a, b) => a.finishTimeSec - b.finishTimeSec);
    } catch {
      return [];
    }
  }

  public leaveRoom(): void {
    if (this.roomRef) {
      off(this.roomRef);
      this.roomRef = null;
    }
    if (this.playerRef) {
      set(this.playerRef, null).catch(() => {});
      this.playerRef = null;
    }
    this.remotePlayers.clear();
  }

  public dispose(): void {
    this.leaveRoom();
    if (this.unsubscribeConn) {
      this.unsubscribeConn();
      this.unsubscribeConn = null;
    }
  }
}
