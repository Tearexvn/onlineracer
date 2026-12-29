import './style.css';
import { GameEngine } from './game/GameEngine';
import { FirebaseSync } from './network/FirebaseSync';
import { HudController } from './ui/HudController';
import { MenuController } from './ui/MenuController';
import { FullscreenController } from './ui/FullscreenController';
import { AppScreenState, RaceConfig, RunnerProfile } from './types';

class AppController {
  private readonly canvasContainer = document.getElementById('canvas-container')!;
  private readonly hud = new HudController();
  private readonly firebaseSync = new FirebaseSync();
  private readonly menu: MenuController;
  private readonly engine: GameEngine;
  public readonly fullscreen = new FullscreenController();

  private appState: AppScreenState = 'MAIN_MENU';
  private activeProfile: RunnerProfile;
  private activeConfig: RaceConfig;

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
        this.hud.hideBriefing();
        this.appState = 'RACE_SETUP';
        this.menu.showScreen('RACE_SETUP');
      }
    );

    this.hud.bindTouchControls({
      onVirtualKey: (key, pressed) => this.engine.setVirtualControl(key, pressed),
      onWaterGrab: () => this.engine.triggerWaterGrab(),
      onToggleCamera: () => this.engine.toggleCameraMode(),
    });

    // Boot cleanly into MAIN_MENU
    this.menu.showScreen('MAIN_MENU');
  }

  private handleMenuScreenChange(state: AppScreenState): void {
    this.appState = state;
    this.engine.setScreenState(state);
  }

  private handleLaunchRequest(profile: RunnerProfile, config: RaceConfig): void {
    this.activeProfile = profile;
    this.activeConfig = config;

    if (config.mode === 'online') {
      this.startMatchmaking(profile, config);
    } else {
      this.startRacing(profile, config);
    }
  }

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
    this.appState = 'RACING';
    this.engine.restartRace();
  }

  private returnToMainMenu(): void {
    this.stopMatchmakingTimer();
    this.engine.returnToMainMenu();
    this.menu.showScreen('MAIN_MENU');
  }
}

new AppController();
