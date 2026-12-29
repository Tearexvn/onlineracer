import './style.css';
import { GameEngine } from './game/GameEngine';
import { firebaseService } from './network/FirebaseService';
import { FirebaseSync } from './network/FirebaseSync';
import {
  MultiplayerMatchmaker,
  QUICK_MATCH_MAX_PLAYERS,
  QUICK_MATCH_WAIT_MS,
  QuickMatchSnapshot,
} from './network/MultiplayerMatchmaker';
import { NetworkSyncManager } from './network/NetworkSyncManager';
import { HudController } from './ui/HudController';
import { MenuController } from './ui/MenuController';
import { FullscreenController } from './ui/FullscreenController';
import { AppScreenState, RaceConfig, RunnerProfile } from './types';

class AppController {
  private readonly canvasContainer = document.getElementById('canvas-container')!;
  private readonly hud = new HudController();
  private readonly firebaseSync = new FirebaseSync(firebaseService);
  private readonly matchmaker = new MultiplayerMatchmaker(firebaseService);
  private readonly networkSync = new NetworkSyncManager(firebaseService);
  private readonly menu: MenuController;
  private readonly engine: GameEngine;
  public readonly fullscreen = new FullscreenController();

  private appState: AppScreenState = 'MAIN_MENU';
  private activeProfile: RunnerProfile;
  private activeConfig: RaceConfig;
  private inQuickMatchMode = false;

  private matchmakingInterval: number | null = null;
  private matchmakingEndMs = 0;

  constructor() {
    this.menu = new MenuController({
      onScreenChange: (state) => this.handleMenuScreenChange(state),
      onProfileChange: (profile) => {
        this.activeProfile = profile;
        this.engine.updateRunnerProfile(profile);
      },
      onLaunchRace: (profile, config) => this.handleLaunchRequest(profile, config),
      onQuickMatch: (profile) => this.startQuickMatch(profile),
      onCancelMatchmaking: () => this.cancelMatchmaking(),
    });

    this.activeProfile = this.menu.runnerProfile;
    this.activeConfig = this.menu.raceConfig;

    // Single Persistent 3D World initialized immediately for MAIN_MENU daytime backdrop
    this.engine = new GameEngine(
      this.canvasContainer,
      this.hud,
      this.activeProfile,
      {
        onRaceFinished: () => {
          this.appState = 'FINISHED';
        },
      }
    );

    this.hud.bindFinishActions(
      () => this.handleRestartSameConfig(),
      () => this.returnToMainMenu()
    );

    this.hud.bindBriefingActions(
      () => this.engine.confirmBriefingStart(),
      () => {
        if (this.inQuickMatchMode || this.engine.isQuickMatchActive()) {
          void this.leaveQuickMatchToMainMenu();
        } else {
          this.hud.hideBriefing();
          this.appState = 'RACE_SETUP';
          this.menu.showScreen('RACE_SETUP');
        }
      }
    );

    this.hud.bindTouchControls({
      onVirtualKey: (key, pressed) => this.engine.setVirtualControl(key, pressed),
      onWaterGrab: () => this.engine.triggerWaterGrab(),
      onToggleCamera: () => this.engine.toggleCameraMode(),
    });

    // Live Firebase Realtime Database connection indicator (.info/connected) with safe offline fallback
    firebaseService.checkConnection((connected) => {
      this.menu.setServerOnline(connected);
    });

    // Boot cleanly into MAIN_MENU
    this.menu.showScreen('MAIN_MENU');
  }

  private handleMenuScreenChange(state: AppScreenState): void {
    this.appState = state;
    this.engine.setScreenState(state);
  }

  private handleLaunchRequest(profile: RunnerProfile, config: RaceConfig): void {
    this.inQuickMatchMode = false;
    this.activeProfile = profile;
    this.activeConfig = config;

    if (config.mode === 'online') {
      this.startMatchmaking(profile, config);
    } else {
      this.startRacing(profile, config);
    }
  }

  // ---------------- QUICK MATCH ONLINE MULTIPLAYER ----------------

  private startQuickMatch(profile: RunnerProfile): void {
    this.stopMatchmakingTimer();
    this.hud.hideAll();
    this.activeProfile = profile;
    this.inQuickMatchMode = true;
    this.appState = 'MATCHMAKING';
    this.menu.showQuickMatchWaiting();

    void this.matchmaker.joinOrCreateQuickMatch(profile.name, {
      onUpdate: (snap) => this.handleQuickMatchUpdate(snap),
      onPhaseTransition: (status, snap) => this.handleQuickMatchTransition(status, snap),
      onError: (msg) => {
        this.hud.showToast(msg, 'warn');
        void this.leaveQuickMatchToMainMenu();
      },
    });
  }

  private handleQuickMatchUpdate(snap: QuickMatchSnapshot): void {
    if (!this.inQuickMatchMode) return;
    if (snap.meta.status === 'waiting' && this.appState === 'MATCHMAKING') {
      const remainSec = Math.max(0, (snap.meta.waitEndAt - snap.serverNowMs) / 1000);
      const names = snap.activePlayerIds.map((id) => {
        const p = snap.players[id];
        const base = p?.name || 'Runner';
        return id === snap.myPlayerId ? `${base} (Bạn)` : base;
      });
      this.menu.updateQuickMatchWaiting({
        roomId: snap.roomId,
        secondsLeft: remainSec,
        totalWaitSec: QUICK_MATCH_WAIT_MS / 1000,
        playerNames: names,
        maxPlayers: snap.meta.maxPlayers || QUICK_MATCH_MAX_PLAYERS,
        isHost: snap.isHost,
      });
    }
  }

  private handleQuickMatchTransition(
    status: 'waiting' | 'briefing' | 'racing' | 'finished',
    snap: QuickMatchSnapshot
  ): void {
    if (!this.inQuickMatchMode) return;

    if (status === 'briefing') {
      this.menu.showScreen('RACING');
      this.appState = 'RACING';
      const humanOrder =
        snap.meta.humanOrder && snap.meta.humanOrder.length > 0
          ? snap.meta.humanOrder
          : snap.activePlayerIds;

      this.engine.startQuickMatchBriefing(this.activeProfile, {
        roomId: snap.roomId,
        matchSeed: snap.meta.matchSeed,
        sharedVO2max: snap.meta.sharedVO2max,
        myPlayerId: snap.myPlayerId,
        humanOrder,
        briefingEndAt: snap.meta.briefingEndAt,
        startAt: snap.meta.startAt,
        networkSync: this.networkSync,
        getServerNow: () => this.matchmaker.getServerNow(),
      });
    } else if (status === 'racing') {
      this.engine.beginQuickMatchCountdown();
    }
  }

  private async leaveQuickMatchToMainMenu(): Promise<void> {
    this.inQuickMatchMode = false;
    this.stopMatchmakingTimer();
    this.networkSync.detach();
    await this.matchmaker.leaveRoom();
    this.engine.returnToMainMenu();
    this.menu.showScreen('MAIN_MENU');
  }

  // ---------------- LEGACY CUSTOM ONLINE ROOM / SINGLE-PLAYER ----------------

  private startMatchmaking(profile: RunnerProfile, config: RaceConfig): void {
    this.stopMatchmakingTimer();
    this.hud.hideAll();

    if (this.firebaseSync.isOnline) {
      this.firebaseSync.joinRoom(config.roomId, profile.name, 0x10b981);
    }

    this.menu.showMatchmaking(config.roomId, this.firebaseSync.isOnline);
    this.appState = 'MATCHMAKING';

    const MATCHMAKING_DURATION_MS = 10_000;
    this.matchmakingEndMs = performance.now() + MATCHMAKING_DURATION_MS;

    const tick = () => {
      if (this.appState !== 'MATCHMAKING') return;
      const remainMs = Math.max(0, this.matchmakingEndMs - performance.now());
      const secondsLeft = remainMs / 1000;
      const humanCount = 1 + (this.firebaseSync.isOnline ? this.firebaseSync.remotePlayers.size : 0);

      this.menu.updateMatchmaking(secondsLeft, humanCount);

      if (remainMs <= 0) {
        this.stopMatchmakingTimer();
        this.startRacing(this.activeProfile, this.activeConfig);
      }
    };

    tick();
    this.matchmakingInterval = window.setInterval(tick, 100);
  }

  private cancelMatchmaking(): void {
    if (this.inQuickMatchMode) {
      void this.leaveQuickMatchToMainMenu();
      return;
    }
    this.stopMatchmakingTimer();
    this.firebaseSync.leaveRoom();
    this.menu.showScreen('RACE_SETUP');
  }

  private stopMatchmakingTimer(): void {
    if (this.matchmakingInterval !== null) {
      window.clearInterval(this.matchmakingInterval);
      this.matchmakingInterval = null;
    }
  }

  private startRacing(profile: RunnerProfile, config: RaceConfig): void {
    this.stopMatchmakingTimer();
    this.menu.showScreen('RACING');
    this.appState = 'RACING';
    this.engine.startRace(
      profile,
      config,
      config.mode === 'online' ? this.firebaseSync : null
    );
  }

  private handleRestartSameConfig(): void {
    if (this.inQuickMatchMode) {
      this.networkSync.detach();
      void this.matchmaker.leaveRoom().then(() => {
        this.engine.returnToMainMenu();
        this.startQuickMatch(this.activeProfile);
      });
      return;
    }
    this.appState = 'RACING';
    this.engine.restartRace();
  }

  private returnToMainMenu(): void {
    if (this.inQuickMatchMode || this.engine.isQuickMatchActive()) {
      void this.leaveQuickMatchToMainMenu();
      return;
    }
    this.stopMatchmakingTimer();
    this.engine.returnToMainMenu();
    this.menu.showScreen('MAIN_MENU');
  }
}

new AppController();
