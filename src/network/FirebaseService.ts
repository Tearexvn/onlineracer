import { FirebaseApp, getApps, initializeApp } from 'firebase/app';
import {
  Database,
  DatabaseReference,
  getDatabase,
  off,
  onValue,
  ref,
} from 'firebase/database';
import { firebaseConfig, isFirebaseConfigured } from '../firebaseConfig';

export type ConnectionStatusListener = (connected: boolean) => void;

/**
 * Singleton Firebase Realtime Database connection service (Singapore `asia-southeast1`).
 *
 * - Initializes Firebase App & `getDatabase()` safely (never crashes if offline/blocked).
 * - Exposes `checkConnection()` listening to `.info/connected` for accurate live status.
 * - Provides safe offline fallback whenever network or Firebase is unavailable.
 */
export class FirebaseService {
  private app: FirebaseApp | null = null;
  private db: Database | null = null;
  private connectedRef: DatabaseReference | null = null;
  private offsetRef: DatabaseReference | null = null;
  private isListening = false;

  private _isConnected = false;
  private _serverTimeOffsetMs = 0;
  private readonly listeners = new Set<ConnectionStatusListener>();
  private readonly boundOfflineHandler = () => {
    this.setConnected(false);
  };

  constructor() {
    this.init();
  }

  private init(): void {
    if (!isFirebaseConfigured()) {
      this._isConnected = false;
      return;
    }
    try {
      const existing = getApps();
      this.app = existing.length > 0 ? existing[0] : initializeApp(firebaseConfig);
      this.db = getDatabase(this.app);
    } catch (err) {
      console.warn('[FirebaseService] Không thể khởi tạo Firebase, chạy chế độ Offline:', err);
      this.app = null;
      this.db = null;
      this._isConnected = false;
    }
  }

  public get isConnected(): boolean {
    return this._isConnected;
  }

  /** Synchronized Firebase server clock estimate (ms) to eliminate cross-device countdown skew. */
  public getServerNow(): number {
    return Date.now() + this._serverTimeOffsetMs;
  }

  public getApp(): FirebaseApp | null {
    return this.app;
  }

  public getDatabase(): Database | null {
    return this.db;
  }

  /**
   * Starts monitoring `.info/connected` on Firebase Realtime Database and
   * optionally registers a status callback. Safe to call multiple times.
   * Returns an unsubscribe function for the given callback.
   */
  public checkConnection(onStatusChange?: ConnectionStatusListener): () => void {
    if (onStatusChange) {
      this.listeners.add(onStatusChange);
      // Emit current state immediately so UI renders cleanly without flicker
      try {
        onStatusChange(this._isConnected);
      } catch {
        // Ignore subscriber UI errors
      }
    }

    if (!this.db) {
      this.setConnected(false);
      return () => {
        if (onStatusChange) this.listeners.delete(onStatusChange);
      };
    }

    if (!this.isListening) {
      this.isListening = true;
      try {
        this.connectedRef = ref(this.db, '.info/connected');
        onValue(
          this.connectedRef,
          (snapshot) => {
            const connected = snapshot.val() === true;
            this.setConnected(connected);
          },
          (err) => {
            console.warn('[FirebaseService] Lỗi kiểm tra .info/connected, chuyển sang Offline:', err);
            this.setConnected(false);
          }
        );

        this.offsetRef = ref(this.db, '.info/serverTimeOffset');
        onValue(
          this.offsetRef,
          (snapshot) => {
            const offset = snapshot.val();
            if (typeof offset === 'number' && Number.isFinite(offset)) {
              this._serverTimeOffsetMs = offset;
            }
          },
          () => {
            // Keep default 0ms offset on read error
          }
        );

        if (typeof window !== 'undefined') {
          window.addEventListener('offline', this.boundOfflineHandler);
        }
      } catch (err) {
        console.warn('[FirebaseService] Không thể lắng nghe .info/connected:', err);
        this.setConnected(false);
      }
    }

    return () => {
      if (onStatusChange) {
        this.listeners.delete(onStatusChange);
      }
    };
  }

  /**
   * Cleanly stops `.info/connected` listener and releases references.
   */
  public dispose(): void {
    if (this.connectedRef) {
      try {
        off(this.connectedRef);
      } catch {
        // Ignore cleanup errors
      }
      this.connectedRef = null;
    }
    if (this.offsetRef) {
      try {
        off(this.offsetRef);
      } catch {
        // Ignore cleanup errors
      }
      this.offsetRef = null;
    }
    this.isListening = false;
    this.listeners.clear();
    if (typeof window !== 'undefined') {
      window.removeEventListener('offline', this.boundOfflineHandler);
    }
  }

  private setConnected(next: boolean): void {
    if (this._isConnected === next) return;
    this._isConnected = next;
    for (const cb of this.listeners) {
      try {
        cb(next);
      } catch {
        // Never allow a listener error to break connection monitoring
      }
    }
  }
}

/** Shared singleton instance used across Menu UI and FirebaseSync */
export const firebaseService = new FirebaseService();
