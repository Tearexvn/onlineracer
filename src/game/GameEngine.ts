import * as THREE from 'three';
import {
  INITIAL_TARGET_SPEED_MPS,
  MAX_BASE_SPEED_MPS,
  MIN_SPEED_MPS,
  RACE_DISTANCE_M,
  TIME_SCALE,
  WORLD_Z_PER_METER,
} from '../constants';
import { DEFAULT_RACE_CONFIG, DEFAULT_RUNNER_PROFILE } from '../config/catalogs';
import { buildRaceTrack } from '../scene/TrackBuilder';
import { createRunnerMesh, RunnerMesh } from '../scene/RunnerMesh';
import {
  AIRunnerState,
  AmateurRaceScale,
  AppScreenState,
  BotTierId,
  CameraMode,
  formatAmateurScaleLabel,
  formatBotIncidentSummary,
  formatBotPackSummary,
  formatBotSkillLoadoutSummary,
  formatElitePersonalitySummary,
  HeartRateSnapshot,
  LeaderboardEntry,
  RaceConfig,
  RacePhase,
  RelativeWindSample,
  RunnerProfile,
  RunnerState,
  SplitRecord,
  WeatherCondition,
  WindCondition,
} from '../types';
import { BOT_TIERS } from '../config/catalogs';
import { WEATHER_CONFIG } from '../config/balanceConfig';
import { clamp, formatPaceSeconds, lerp } from '../utils';
import { PacingSystem } from './PacingSystem';
import { AIManager } from './AIManager';
import { PlayerBaitTracker } from './BotPsychologyEngine';
import { CollisionSystem } from './CollisionSystem';
import { AidStationManager } from './AidStationManager';
import {
  AerodynamicsSystem,
  DraftingClusterSet,
  sortRunnersByDistance,
} from './AerodynamicsSystem';
import { DraftClusterMeshPool } from '../scene/DraftClusterMeshPool';
import {
  buildBriefingTacticalHint,
  rollWeatherCondition,
  rollWindCondition,
  RouteSystem,
} from './RouteSystem';
import { HeartRateModel } from './HeartRateModel';
import { PaceDriftController } from './PaceDriftController';
import { SensationSystem } from './SensationSystem';
import { applyLateralSteering, MAX_LATERAL_SPEED } from './SteeringPhysics';
import { AccelerationCostOutput, applyAccelerationCost } from './AccelerationCost';
import { FirebaseSync } from '../network/FirebaseSync';
import { NetworkSyncManager } from '../network/NetworkSyncManager';
import { withSeededMathRandom } from '../utils/seededRandom';
import { HudController } from '../ui/HudController';

export interface QuickMatchSessionParams {
  roomId: string;
  matchSeed: number;
  sharedVO2max: number;
  myPlayerId: string;
  humanOrder: string[];
  briefingEndAt: number;
  startAt: number;
  networkSync: NetworkSyncManager;
  getServerNow: () => number;
}

export interface GameEngineCallbacks {
  onRaceFinished?: () => void;
}

export type VirtualControlKey = 'up' | 'down' | 'left' | 'right';

const HERO_POS = new THREE.Vector3(-0.95, 0, 2.35);
const HERO_MENU_YAW = Math.PI - 0.36;

/**
 * Single Persistent 3D World + Race Engine.
 * Runs one Three.js WebGLRenderer across the entire app lifecycle (MAIN_MENU -> CUSTOMIZE
 * -> MODE_SELECT -> RACE_SETUP -> MATCHMAKING -> RACING -> FINISHED) with smooth camera
 * interpolation and zero WebGL context churn.
 */
export class GameEngine {
  private readonly container: HTMLElement;
  private readonly hud: HudController;
  private readonly callbacks: GameEngineCallbacks;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly clusterMeshPool: DraftClusterMeshPool;

  private readonly pacing = new PacingSystem();
  private readonly aiManager = new AIManager();
  private readonly collision = new CollisionSystem();
  private readonly aidStations = new AidStationManager();
  private readonly aero = new AerodynamicsSystem();
  private readonly clusters = new DraftingClusterSet();
  private readonly route = new RouteSystem();
  private readonly heartRate = new HeartRateModel();
  private readonly paceDrift = new PaceDriftController();
  private readonly sensation = new SensationSystem();
  private readonly baitTracker = new PlayerBaitTracker();

  private currentWeather: WeatherCondition = rollWeatherCondition('cool_clear');
  private currentWind: WindCondition = rollWindCondition('N', 6);
  private readonly relWindScratch: RelativeWindSample = {
    routeHeadingDeg: 0,
    headwindMps: 0,
    crosswindFromRightMps: 0,
    wakeSkewRatio: 0,
    openAirStaminaMult: 1,
    openAirSpeedMult: 1,
    draftEffectiveness: 1,
  };
  private clusterRebuildAccum = 0;

  public runnerProfile: RunnerProfile = {
    ...DEFAULT_RUNNER_PROFILE,
    gear: { ...DEFAULT_RUNNER_PROFILE.gear },
  };
  public raceConfig: RaceConfig = { ...DEFAULT_RACE_CONFIG };
  private firebaseSync: FirebaseSync | null = null;
  private quickMatchSession: QuickMatchSessionParams | null = null;
  private lastPlayerFinalTimeSec = 0;

  private screenState: AppScreenState = 'MAIN_MENU';
  private phase: RacePhase = 'menu';
  private cameraMode: CameraMode = 'FPV';
  private cameraBlend = 0; // 0 = FPV, 1 = TPV

  private player: RunnerState;
  private playerMesh: RunnerMesh;
  private targetSpeedMps = INITIAL_TARGET_SPEED_MPS;
  private playerMaxSpeedMps = MAX_BASE_SPEED_MPS;
  private currentRaceScale: AmateurRaceScale | null = null;
  private currentTop1Tier: BotTierId = 'elite';
  private currentPlayerVO2max = 61.5;
  private playerEffortSpeedMps = 0;
  private prevPlayerEffortSpeedMps = 0;
  private readonly playerAccelScratch: AccelerationCostOutput = {
    accelMps2: 0,
    staminaCost: 0,
    fatigueCost: 0,
    hrBoostBpm: 0,
  };

  // Reusable zero-GC scratch containers (Rule 4: no per-frame allocations)
  private prevAheadIds = new Set<string>();
  private currAheadIds = new Set<string>();
  private readonly allRunnersScratch: RunnerState[] = [];
  private readonly othersScratch: RunnerState[] = [];
  private readonly tmpFpvPos = new THREE.Vector3();
  private readonly tmpFpvLook = new THREE.Vector3();
  private readonly tmpTpvPos = new THREE.Vector3();
  private readonly tmpTpvLook = new THREE.Vector3();
  private readonly tmpDesiredPos = new THREE.Vector3();
  private readonly tmpDesiredLook = new THREE.Vector3();
  private hudUpdateAccum = 0;
  private frameCounter = 0;

  // Optional ?fps=1 lightweight counter (completely disabled unless URL contains ?fps=1)
  private readonly fpsEnabled: boolean;
  private readonly fpsEl: HTMLElement | null;
  private fpsFrames = 0;
  private fpsAccumSec = 0;

  private smoothHeadBobMult = 1.0;
  private smoothFovBonus = 0;
  private smoothFpvRoll = 0;
  private latestSensationEffects = this.sensation.update({
    realDt: 0,
    distanceDeltaM: 0,
    distanceM: 0,
    currentSpeedMps: 0,
    stamina: 100,
    fatigue: 0,
    bonked: false,
    hrZone: 1,
    aeroZone: 'normal',
    missedAidStations: 0,
    unattendedSec: 0,
    playerAdjustingPace: false,
  });

  private aiMeshes = new Map<string, RunnerMesh>();
  private remoteRunners = new Map<string, RunnerState>();
  private remoteMeshes = new Map<string, RunnerMesh>();

  private keys = new Set<string>();
  private virtualKeys = new Set<VirtualControlKey>();

  private raceTimeSec = 0;
  private raceRealTimeSec = 0;
  private menuElapsedSec = 0;
  private countdownTimer = 3.0;
  private lastSplitKm = 0;
  private lastSplitTimeSec = 0;
  private splits: SplitRecord[] = [];

  // Smooth Camera Lerp state for Menu / Customize / Transition
  private readonly camCurrentPos = new THREE.Vector3(0.55, 1.52, 6.2);
  private readonly camCurrentLook = new THREE.Vector3(0.15, 1.04, -2.5);
  private readonly camTargetPos = new THREE.Vector3(0.55, 1.52, 6.2);
  private readonly camTargetLook = new THREE.Vector3(0.15, 1.04, -2.5);
  private targetFov = 50;

  // Customize 360° drag rotation
  private customizeYaw = Math.PI - 0.15;
  private isDraggingRunner = false;
  private lastDragX = 0;

  private lastFrameMs = 0;
  private animationFrameId = 0;
  private destroyed = false;

  constructor(
    container: HTMLElement,
    hud: HudController,
    initialProfile: RunnerProfile,
    callbacks: GameEngineCallbacks = {}
  ) {
    this.container = container;
    this.hud = hud;
    this.runnerProfile = { ...initialProfile, gear: { ...initialProfile.gear } };
    this.callbacks = callbacks;

    // 1. Bright Outdoor Daytime Low-Poly Scene (Low-Spec Rules: far=195 + sky-matched fog 92..188)
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x7ac7f8);
    this.scene.fog = new THREE.Fog(0x7ac7f8, 92, 188);

    this.camera = new THREE.PerspectiveCamera(
      50,
      window.innerWidth / window.innerHeight,
      0.1,
      195
    );
    this.camera.position.copy(this.camCurrentPos);
    this.camera.lookAt(this.camCurrentLook);

    // Optional ?fps=1 diagnostic meter (hidden by default)
    this.fpsEnabled = new URLSearchParams(window.location.search).get('fps') === '1';
    this.fpsEl = document.getElementById('fps-counter');
    if (this.fpsEnabled && this.fpsEl) {
      this.fpsEl.classList.remove('hidden');
    }

    // Rule 1: Low-Spec WebGL defaults (antialias: false, pixelRatio <= 1.0, no shadowMap)
    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'default',
    });
    this.renderer.shadowMap.enabled = false;
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.0));
    this.container.innerHTML = '';
    this.container.appendChild(this.renderer.domElement);

    // 2. Minimal 2-Light Daylight Rig (1 Hemisphere + 1 Sun Directional — tinted per Weather, NO 3D rain!)
    this.hemiLight = new THREE.HemisphereLight(0xf0f9ff, 0x5ca946, 1.0);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfffbeb, 1.25);
    this.sunLight.position.set(35, 75, 45);
    this.scene.add(this.sunLight);

    // Pooled ultra-light 3D merged cluster shadow meshes (max 6 reusable planes, zero GC)
    this.clusterMeshPool = new DraftClusterMeshPool(this.scene);

    // 3. Build Persistent 5km 3D Track & Daytime Scenery
    buildRaceTrack(this.scene);

    // 4. Create Persistent Player Runner Mesh
    this.player = {
      id: `local_${Math.random().toString(36).slice(2, 8)}`,
      name: this.runnerProfile.name,
      bibNumber: 1,
      isPlayer: true,
      isAI: false,
      isRemote: false,
      color: 0x10b981,
      distanceM: 0,
      x: 0,
      targetX: 0,
      lateralVelocity: 0,
      speedMps: 0,
      finished: false,
      finishTimeSec: null,
      stridePhase: 0,
    };

    this.playerMesh = createRunnerMesh({
      profile: this.runnerProfile,
      singletColor: this.player.color,
      showNameTag: false,
      includeWake: true,
    });
    this.playerMesh.group.position.copy(HERO_POS);
    this.playerMesh.group.rotation.y = HERO_MENU_YAW;
    this.playerMesh.setVisible(true);
    this.scene.add(this.playerMesh.group);

    this.bindEvents();

    // Start single persistent render loop
    this.lastFrameMs = performance.now();
    this.loop(this.lastFrameMs);
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => {
      if (this.destroyed) return;
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    });

    window.addEventListener('keydown', (e: KeyboardEvent) => {
      if (
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement
      ) {
        return;
      }

      const code = e.code;
      if (
        code === 'Space' ||
        code === 'ArrowUp' ||
        code === 'ArrowDown' ||
        code === 'ArrowLeft' ||
        code === 'ArrowRight'
      ) {
        if (this.screenState === 'RACING') {
          e.preventDefault();
        }
      }

      if (!e.repeat && this.screenState === 'RACING') {
        if (code === 'KeyC' && (this.phase === 'racing' || this.phase === 'countdown')) {
          this.toggleCameraMode();
        }
        if (code === 'Space' && this.phase === 'racing') {
          this.triggerWaterGrab();
        }
      }

      this.keys.add(code);
    });

    window.addEventListener('keyup', (e: KeyboardEvent) => {
      this.keys.delete(e.code);
    });

    // Horizontal 360° drag rotation for CUSTOMIZE view directly on the 3D scene
    window.addEventListener('pointerdown', (e: PointerEvent) => {
      if (this.screenState !== 'CUSTOMIZE') return;
      const target = e.target as HTMLElement | null;
      if (target && target.closest('button, input, [data-no-drag="true"]')) return;
      this.isDraggingRunner = true;
      this.lastDragX = e.clientX;
    });

    window.addEventListener('pointermove', (e: PointerEvent) => {
      if (!this.isDraggingRunner || this.screenState !== 'CUSTOMIZE') return;
      const dx = e.clientX - this.lastDragX;
      this.lastDragX = e.clientX;
      this.customizeYaw += dx * 0.012;
    });

    window.addEventListener('pointerup', () => {
      this.isDraggingRunner = false;
    });

    window.addEventListener('pointercancel', () => {
      this.isDraggingRunner = false;
    });

    window.addEventListener('beforeunload', () => {
      this.firebaseSync?.leaveRoom();
    });
  }

  public updateRunnerProfile(profile: RunnerProfile): void {
    this.runnerProfile = { ...profile, gear: { ...profile.gear } };
    this.player.name = profile.name;
  }

  /**
   * Transitions the single persistent 3D scene camera & character pose smoothly
   * between MAIN_MENU, CUSTOMIZE, MODE_SELECT, RACE_SETUP, and MATCHMAKING.
   */
  public setScreenState(state: AppScreenState): void {
    const prev = this.screenState;
    this.screenState = state;
    this.isDraggingRunner = false;

    if (state === 'CUSTOMIZE' && prev !== 'CUSTOMIZE') {
      this.customizeYaw = Math.PI - 0.12;
    }

    if (
      state === 'MAIN_MENU' ||
      state === 'CUSTOMIZE' ||
      state === 'MODE_SELECT' ||
      state === 'RACE_SETUP' ||
      state === 'MATCHMAKING'
    ) {
      if (this.phase !== 'menu') {
        this.clearOpponents();
        this.firebaseSync?.leaveRoom();
        this.quickMatchSession?.networkSync.detach();
        this.quickMatchSession = null;
        this.keys.clear();
        this.virtualKeys.clear();
        this.phase = 'menu';
        this.clusterMeshPool.hideAll();
        this.applySkyAndLights(WEATHER_CONFIG.presets.cool_clear);
      }
      this.playerMesh.setVisible(true);
      this.playerMesh.updateWake(0.05, 0, false);
    }
  }

  private applySkyAndLights(preset: {
    skyHex: number;
    fogHex: number;
    hemiSkyHex: number;
    hemiGroundHex: number;
    hemiIntensity: number;
    sunHex: number;
    sunIntensity: number;
  }): void {
    (this.scene.background as THREE.Color).setHex(preset.skyHex);
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.setHex(preset.fogHex);
    }
    this.hemiLight.color.setHex(preset.hemiSkyHex);
    this.hemiLight.groundColor.setHex(preset.hemiGroundHex);
    this.hemiLight.intensity = preset.hemiIntensity;
    this.sunLight.color.setHex(preset.sunHex);
    this.sunLight.intensity = preset.sunIntensity;
  }

  /**
   * Prepares a 5km race (rolls Weather, Wind, Route compass heading, & Field/Golden Contenders)
   * and opens the Pre-Race Briefing card BEFORE the 3-2-1 countdown starts.
   */
  public startRace(
    profile: RunnerProfile,
    config: RaceConfig,
    firebaseSync: FirebaseSync | null
  ): void {
    this.quickMatchSession?.networkSync.detach();
    this.quickMatchSession = null;
    this.runnerProfile = { ...profile, gear: { ...profile.gear } };
    this.raceConfig = { ...config };
    this.firebaseSync = config.mode === 'online' ? firebaseSync : null;

    this.screenState = 'RACING';
    this.keys.clear();
    this.virtualKeys.clear();

    // Roll realistic Weather, 8-compass Route heading, & 8-compass Wind
    this.currentWeather = rollWeatherCondition();
    this.currentWind = rollWindCondition();
    this.route.randomizeHeading();
    this.applySkyAndLights(this.currentWeather);
    this.clusterMeshPool.hideAll();
    this.clusterRebuildAccum = 1.0;

    this.player.id =
      this.firebaseSync?.playerId ?? `local_${Math.random().toString(36).slice(2, 8)}`;
    this.player.name = profile.name;
    this.player.distanceM = 0;
    this.player.x = 0;
    this.player.targetX = 0;
    this.player.lateralVelocity = 0;
    this.player.speedMps = 0;
    this.player.finished = false;
    this.player.finishTimeSec = null;
    this.player.stridePhase = 0;

    this.targetSpeedMps = INITIAL_TARGET_SPEED_MPS;
    this.playerEffortSpeedMps = 0;
    this.prevPlayerEffortSpeedMps = 0;
    this.playerAccelScratch.accelMps2 = 0;
    this.playerAccelScratch.staminaCost = 0;
    this.playerAccelScratch.fatigueCost = 0;
    this.playerAccelScratch.hrBoostBpm = 0;
    this.raceTimeSec = 0;
    this.raceRealTimeSec = 0;
    this.lastSplitKm = 0;
    this.lastSplitTimeSec = 0;
    this.splits = [];
    this.cameraMode = 'FPV';
    this.cameraBlend = 0;
    this.prevAheadIds.clear();
    this.smoothHeadBobMult = 1.0;
    this.smoothFovBonus = 0;
    this.smoothFpvRoll = 0;

    this.pacing.reset();
    this.collision.reset();
    this.aidStations.reset();
    this.aero.reset();
    this.heartRate.reset();
    this.paceDrift.reset();
    this.sensation.reset();
    this.baitTracker.reset();

    // Generate Bot Tournament field (Gaussian VO2max + Golden Contenders + Amateur scale + Top-2 step-up)
    const grid = this.setupAIField();
    this.currentRaceScale = grid.raceScale;
    this.currentTop1Tier = grid.top1Tier;
    this.currentPlayerVO2max = grid.playerVO2max;

    // Dynamically anchor Player's physiological ceiling from finalized Golden VO2max
    this.pacing.reset(grid.playerSustainablePaceSec);
    this.playerMaxSpeedMps = this.pacing.getMaxAchievableSpeed();
    this.targetSpeedMps = clamp(
      1000 / (grid.playerSustainablePaceSec + 32),
      MIN_SPEED_MPS,
      this.playerMaxSpeedMps
    );

    this.player.x = grid.playerStartX;
    this.player.targetX = grid.playerStartX;
    this.player.distanceM = grid.playerStartDistanceM;

    for (const bot of grid.bots) {
      if (bot.distanceM > this.player.distanceM) {
        this.prevAheadIds.add(bot.id);
      }
    }

    this.playerMesh.group.position.set(
      this.player.x,
      0,
      -this.player.distanceM * WORLD_Z_PER_METER
    );
    this.playerMesh.group.rotation.y = 0;

    if (this.firebaseSync && this.firebaseSync.isOnline) {
      this.firebaseSync.pushPlayerState(
        {
          name: this.player.name,
          color: this.player.color,
          distanceM: this.player.distanceM,
          x: this.player.x,
          speedMps: 0,
          finished: false,
          finishTimeSec: null,
        },
        true
      );
    }

    const title =
      this.raceConfig.mode === 'bot' && this.currentRaceScale !== null
        ? `Giải Phong trào • ${formatAmateurScaleLabel(this.currentRaceScale)}`
        : this.raceConfig.mode === 'bot'
          ? 'Giải Chuyên nghiệp'
          : 'Đua Online 5km';

    // Show Pre-Race Briefing modal first (Countdown starts ONLY after user clicks "Bắt đầu chạy")
    this.phase = 'briefing';
    this.hud.showBriefing({
      title,
      playerVO2max: this.currentPlayerVO2max,
      weather: this.currentWeather,
      wind: this.currentWind,
      route: this.route,
      tacticalHint: buildBriefingTacticalHint(this.currentWeather, this.currentWind, this.route),
    });
  }

  /**
   * Starts a synchronized Quick Match Online session (`Giải Phong trào • Quy mô Trung bình`):
   * - Uses deterministic `matchSeed` so ALL real players share identical Weather, Wind,
   *   Route heading, 3 Aid Stations, Bot roster, and Golden Contenders without syncing Bots.
   * - Locks ALL real players in the room to `session.sharedVO2max`.
   * - Opens a synchronized 5–6s Pre-Race Briefing before launching the 3-2-1 countdown together.
   */
  public startQuickMatchBriefing(
    profile: RunnerProfile,
    session: QuickMatchSessionParams
  ): void {
    this.firebaseSync?.leaveRoom();
    this.firebaseSync = null;
    this.quickMatchSession = session;

    this.runnerProfile = { ...profile, gear: { ...profile.gear } };
    this.raceConfig = {
      mode: 'online',
      tournamentId: 'amateur_race',
      roomId: session.roomId,
      distanceKm: 5,
      eventId: 'free_run',
    };

    this.screenState = 'RACING';
    this.keys.clear();
    this.virtualKeys.clear();
    this.clearOpponents();

    const humanCount = Math.max(1, session.humanOrder.length);
    const remoteHumanCount = Math.max(0, humanCount - 1);

    // Deterministic seeded race setup: identical Weather, Wind, Route heading, & Bots across all players!
    const grid = withSeededMathRandom(session.matchSeed, () => {
      this.currentWeather = rollWeatherCondition();
      this.currentWind = rollWindCondition();
      this.route.randomizeHeading();
      return this.aiManager.generateField(
        'amateur_race',
        remoteHumanCount,
        'medium',
        session.sharedVO2max
      );
    });

    for (const ai of grid.bots) {
      const mesh = createRunnerMesh({
        name: ai.name,
        singletColor: ai.color,
        showNameTag: false,
        includeWake: true,
      });
      mesh.group.position.set(ai.x, 0, -ai.distanceM * WORLD_Z_PER_METER);
      this.scene.add(mesh.group);
      this.aiMeshes.set(ai.id, mesh);
    }

    this.applySkyAndLights(this.currentWeather);
    this.clusterMeshPool.hideAll();
    this.clusterRebuildAccum = 1.0;

    this.currentRaceScale = 'medium';
    this.currentTop1Tier = grid.top1Tier;
    this.currentPlayerVO2max = session.sharedVO2max;

    // Reset race runtime state
    this.player.id = session.myPlayerId;
    this.player.name = profile.name;
    this.player.lateralVelocity = 0;
    this.player.speedMps = 0;
    this.player.finished = false;
    this.player.finishTimeSec = null;
    this.player.stridePhase = 0;

    this.playerEffortSpeedMps = 0;
    this.prevPlayerEffortSpeedMps = 0;
    this.playerAccelScratch.accelMps2 = 0;
    this.playerAccelScratch.staminaCost = 0;
    this.playerAccelScratch.fatigueCost = 0;
    this.playerAccelScratch.hrBoostBpm = 0;
    this.raceTimeSec = 0;
    this.raceRealTimeSec = 0;
    this.lastSplitKm = 0;
    this.lastSplitTimeSec = 0;
    this.splits = [];
    this.cameraMode = 'FPV';
    this.cameraBlend = 0;
    this.prevAheadIds.clear();
    this.smoothHeadBobMult = 1.0;
    this.smoothFovBonus = 0;
    this.smoothFpvRoll = 0;

    this.pacing.reset(grid.playerSustainablePaceSec);
    this.collision.reset();
    this.aidStations.reset();
    this.aero.reset();
    this.heartRate.reset();
    this.paceDrift.reset();
    this.sensation.reset();
    this.baitTracker.reset();

    this.playerMaxSpeedMps = this.pacing.getMaxAchievableSpeed();
    this.targetSpeedMps = clamp(
      1000 / (grid.playerSustainablePaceSec + 32),
      MIN_SPEED_MPS,
      this.playerMaxSpeedMps
    );

    // Spread real human players cleanly across front 2 rows so nobody overlaps at start
    const myIdx = Math.max(0, session.humanOrder.indexOf(session.myPlayerId));
    const row = myIdx < 8 ? 0 : 1;
    const colsInRow = row === 0 ? Math.min(8, humanCount) : Math.max(1, humanCount - 8);
    const colIdx = row === 0 ? myIdx : myIdx - 8;
    const startX =
      colsInRow <= 1
        ? 0
        : -3.6 + (colIdx / (colsInRow - 1)) * 7.2;
    const startDistM = row === 0 ? 0 : -3.4;

    this.player.x = clamp(startX, -4.2, 4.2);
    this.player.targetX = this.player.x;
    this.player.distanceM = startDistM;

    for (const bot of grid.bots) {
      if (bot.distanceM > this.player.distanceM) {
        this.prevAheadIds.add(bot.id);
      }
    }

    this.playerMesh.group.position.set(
      this.player.x,
      0,
      -this.player.distanceM * WORLD_Z_PER_METER
    );
    this.playerMesh.group.rotation.y = 0;

    // Attach 5–8 Hz live sync & push initial start coordinates immediately
    session.networkSync.attachRoom(
      session.roomId,
      session.myPlayerId,
      session.sharedVO2max,
      () => this.refreshFinishSummaryIfFinished()
    );
    session.networkSync.pushLocalState(
      {
        x: this.player.x,
        z: this.player.distanceM,
        speed: 0,
        pace: 0,
        hr: 76,
        status: 'briefing',
        finishTime: null,
      },
      true
    );

    const remainBriefingSec = Math.max(0, (session.briefingEndAt - session.getServerNow()) / 1000);
    this.phase = 'briefing';
    this.hud.showBriefing({
      title: 'Ghép trận Online • Quy mô Trung bình',
      playerVO2max: this.currentPlayerVO2max,
      weather: this.currentWeather,
      wind: this.currentWind,
      route: this.route,
      tacticalHint: buildBriefingTacticalHint(this.currentWeather, this.currentWind, this.route),
      syncedAutoStartSec: remainBriefingSec,
    });
  }

  /**
   * Triggers synchronized 3-2-1 countdown for Quick Match (aligns exact launch to `session.startAt`).
   */
  public beginQuickMatchCountdown(): void {
    if (this.phase !== 'briefing' || !this.quickMatchSession) return;

    this.hud.showRaceHud();
    this.hud.setCameraMode(this.cameraMode);
    this.hud.setModeBadge(
      this.raceConfig,
      true,
      this.quickMatchSession.networkSync.remotePlayers.size,
      'medium'
    );

    const countdownLabel = `Ghép trận Online • Quy mô Trung bình  |  VO2max chung: ${this.currentPlayerVO2max.toFixed(1)}`;
    const remainingSec = (this.quickMatchSession.startAt - this.quickMatchSession.getServerNow()) / 1000;
    this.phase = 'countdown';
    this.countdownTimer = clamp(remainingSec, 0.5, 3.5);
    this.hud.setCountdown(String(Math.min(3, Math.max(1, Math.ceil(this.countdownTimer)))), countdownLabel);
    this.hud.renderLiveMinimap(this.route, this.currentWind, this.player, this.getOtherRunners());
  }

  public isQuickMatchActive(): boolean {
    return this.quickMatchSession !== null;
  }

  /**
   * Called when user clicks "Bắt đầu chạy" in the Pre-Race Briefing card.
   */
  public confirmBriefingStart(): void {
    if (this.phase !== 'briefing') return;
    if (this.quickMatchSession) return; // Quick Match transitions automatically on server clock

    this.hud.showRaceHud();
    this.hud.setCameraMode(this.cameraMode);
    this.hud.setModeBadge(
      this.raceConfig,
      Boolean(this.firebaseSync?.isOnline),
      this.firebaseSync ? this.firebaseSync.remotePlayers.size : 0,
      this.currentRaceScale
    );

    const scalePart =
      this.raceConfig.mode === 'bot' && this.currentRaceScale !== null
        ? `Giải Phong trào • ${formatAmateurScaleLabel(this.currentRaceScale)}`
        : this.raceConfig.mode === 'bot'
          ? 'Giải Chuyên nghiệp'
          : 'Đua Online';
    const countdownScaleLabel = `${scalePart}  |  VO2max hôm nay: ${this.currentPlayerVO2max.toFixed(1)}`;

    this.phase = 'countdown';
    this.countdownTimer = 3.0;
    this.hud.setCountdown('3', countdownScaleLabel);
    this.hud.renderLiveMinimap(this.route, this.currentWind, this.player, this.getOtherRunners());
  }

  public restartRace(): void {
    this.startRace(this.runnerProfile, this.raceConfig, this.firebaseSync);
  }

  public returnToMainMenu(): void {
    this.clearOpponents();
    this.firebaseSync?.leaveRoom();
    this.quickMatchSession?.networkSync.detach();
    this.quickMatchSession = null;
    this.keys.clear();
    this.virtualKeys.clear();
    this.phase = 'menu';
    this.screenState = 'MAIN_MENU';
    this.clusterMeshPool.hideAll();
    this.applySkyAndLights(WEATHER_CONFIG.presets.cool_clear);
    this.playerMesh.setVisible(true);
    this.playerMesh.updateWake(0.05, 0, false);
    this.hud.hideAll();
  }

  public setVirtualControl(key: VirtualControlKey, pressed: boolean): void {
    if (pressed) {
      this.virtualKeys.add(key);
    } else {
      this.virtualKeys.delete(key);
    }
  }

  public toggleCameraMode(): void {
    this.cameraMode = this.cameraMode === 'FPV' ? 'TPV' : 'FPV';
    this.hud.setCameraMode(this.cameraMode);
  }

  public triggerWaterGrab(): void {
    if (this.phase !== 'racing') return;
    const result = this.aidStations.attemptGrab();
    if (result === 'success') {
      this.pacing.applyWaterSuccess();
      this.sensation.notifyWaterGrabbed(this.player.speedMps);
      // Force immediate sensation & HUD DOM sync so "Khô cổ" clears instantly
      this.hudUpdateAccum = 1.0;
      this.hud.showToast('💧 Lấy nước thành công! +30% Thể lực & giảm mỏi cơ', 'success');
    } else if (result === 'miss') {
      this.hudUpdateAccum = 1.0;
      const tableNum = Math.max(1, this.aidStations.prompt.subTableIndex + 1);
      this.hud.showToast(`Trượt bàn ${tableNum}/4 — Căn lại ở bàn sau`, 'warn');
    }
  }

  private clearOpponents(): void {
    for (const mesh of this.aiMeshes.values()) {
      this.scene.remove(mesh.group);
      mesh.dispose();
    }
    this.aiMeshes.clear();
    this.aiManager.runners = [];

    for (const mesh of this.remoteMeshes.values()) {
      this.scene.remove(mesh.group);
      mesh.dispose();
    }
    this.remoteMeshes.clear();
    this.remoteRunners.clear();
  }

  private setupAIField() {
    for (const mesh of this.aiMeshes.values()) {
      this.scene.remove(mesh.group);
      mesh.dispose();
    }
    this.aiMeshes.clear();

    const remoteCount = this.firebaseSync ? this.firebaseSync.remotePlayers.size : 0;
    // Online fallback bots use Amateur Race distribution; Bot mode uses selected tournament
    const tournamentId =
      this.raceConfig.mode === 'bot' ? this.raceConfig.tournamentId : 'amateur_race';

    const grid = this.aiManager.generateField(tournamentId, remoteCount);
    for (const ai of grid.bots) {
      // Strictly hide tier/IQ/labels on Bots during RACING — clean 3D runner figures only
      const mesh = createRunnerMesh({
        name: ai.name,
        singletColor: ai.color,
        showNameTag: false,
        includeWake: true,
      });
      mesh.group.position.set(ai.x, 0, -ai.distanceM * WORLD_Z_PER_METER);
      this.scene.add(mesh.group);
      this.aiMeshes.set(ai.id, mesh);
    }
    return grid;
  }

  private syncRemotePlayers(realDt: number, raceDt = 0): void {
    if (this.quickMatchSession) {
      const sync = this.quickMatchSession.networkSync;
      sync.stepInterpolation(realDt, raceDt);

      const incoming = sync.remotePlayers;
      this.hud.setModeBadge(this.raceConfig, true, incoming.size, 'medium');

      for (const [id, mesh] of this.remoteMeshes.entries()) {
        if (!incoming.has(id)) {
          this.scene.remove(mesh.group);
          mesh.dispose();
          this.remoteMeshes.delete(id);
          this.remoteRunners.delete(id);
        }
      }

      for (const [id, data] of incoming.entries()) {
        let runner = this.remoteRunners.get(id);
        if (!runner) {
          runner = {
            id,
            name: data.name || 'Người chơi',
            bibNumber: 900,
            isPlayer: false,
            isAI: false,
            isRemote: true,
            color: data.color || 0x38bdf8,
            distanceM: data.distanceM,
            x: data.x,
            targetX: data.targetX,
            lateralVelocity: 0,
            speedMps: data.speedMps,
            finished: data.finished,
            finishTimeSec: data.finishTimeSec,
            stridePhase: 0,
          };
          this.remoteRunners.set(id, runner);

          const mesh = createRunnerMesh({
            name: runner.name,
            singletColor: runner.color,
            showNameTag: true,
            includeWake: true,
            isRemoteHuman: true,
          });
          this.scene.add(mesh.group);
          this.remoteMeshes.set(id, mesh);
        } else {
          runner.distanceM = data.distanceM;
          runner.x = data.x;
          runner.targetX = data.targetX;
          runner.speedMps = data.speedMps;
          runner.finished = data.finished;
          runner.finishTimeSec = data.finishTimeSec;
        }

        runner.stridePhase += realDt * Math.max(0.5, runner.speedMps) * 3.1;
        const mesh = this.remoteMeshes.get(id)!;
        const dzAheadWorld = (runner.distanceM - this.player.distanceM) * WORLD_Z_PER_METER;
        const behindLimit = this.cameraMode === 'TPV' ? -16 : -3.5;
        const isVisible = dzAheadWorld >= behindLimit && dzAheadWorld <= 100 && data.fadeAlpha > 0.05;
        mesh.setVisible(isVisible);
        if (isVisible) {
          mesh.setNameTagOpacity(data.fadeAlpha);
          mesh.group.position.set(runner.x, 0, -runner.distanceM * WORLD_Z_PER_METER);
          mesh.updateAnimation(runner.stridePhase, runner.speedMps);
          const allowWake =
            dzAheadWorld > 0.3 &&
            dzAheadWorld <= 11.0 &&
            Math.abs(runner.x - this.player.x) <= 2.8 &&
            !this.clusters.clusteredRunnerIds.has(runner.id) &&
            this.relWindScratch.draftEffectiveness >= 0.15;
          mesh.updateWake(realDt, runner.speedMps, allowWake, this.relWindScratch.wakeSkewRatio);
        }
      }
      return;
    }

    if (!this.firebaseSync) return;

    const incoming = this.firebaseSync.remotePlayers;
    this.hud.setModeBadge(
      this.raceConfig,
      this.firebaseSync.isOnline,
      incoming.size,
      this.currentRaceScale
    );

    for (const [id, mesh] of this.remoteMeshes.entries()) {
      if (!incoming.has(id)) {
        this.scene.remove(mesh.group);
        mesh.dispose();
        this.remoteMeshes.delete(id);
        this.remoteRunners.delete(id);
      }
    }

    for (const [id, data] of incoming.entries()) {
      let runner = this.remoteRunners.get(id);
      if (!runner) {
        runner = {
          id,
          name: data.name || 'Online Runner',
          bibNumber: 900,
          isPlayer: false,
          isAI: false,
          isRemote: true,
          color: data.color || 0x38bdf8,
          distanceM: data.distanceM,
          x: data.x,
          targetX: data.x,
          lateralVelocity: 0,
          speedMps: data.speedMps,
          finished: data.finished,
          finishTimeSec: data.finishTimeSec,
          stridePhase: 0,
        };
        this.remoteRunners.set(id, runner);

        const mesh = createRunnerMesh({
          name: runner.name,
          singletColor: runner.color,
          showNameTag: true,
          includeWake: true,
        });
        this.scene.add(mesh.group);
        this.remoteMeshes.set(id, mesh);
      } else {
        runner.distanceM = lerp(runner.distanceM, data.distanceM, Math.min(1, realDt * 8));
        runner.x = lerp(runner.x, data.x, Math.min(1, realDt * 8));
        runner.speedMps = data.speedMps;
        runner.finished = data.finished;
        runner.finishTimeSec = data.finishTimeSec;
      }

      runner.stridePhase += realDt * Math.max(0.5, runner.speedMps) * 3.1;
      const mesh = this.remoteMeshes.get(id)!;
      const dzAheadWorld = (runner.distanceM - this.player.distanceM) * WORLD_Z_PER_METER;
      const behindLimit = this.cameraMode === 'TPV' ? -16 : -3.5;
      const isVisible = dzAheadWorld >= behindLimit && dzAheadWorld <= 100;
      mesh.setVisible(isVisible);
      if (isVisible) {
        mesh.group.position.set(runner.x, 0, -runner.distanceM * WORLD_Z_PER_METER);
        mesh.updateAnimation(runner.stridePhase, runner.speedMps);
        // Rule 4B: Wake ribbons ONLY visible for runners immediately ahead & near player's lane
        const allowWake =
          dzAheadWorld > 0.3 &&
          dzAheadWorld <= 11.0 &&
          Math.abs(runner.x - this.player.x) <= 2.8 &&
          !this.clusters.clusteredRunnerIds.has(runner.id);
        mesh.updateWake(realDt, runner.speedMps, allowWake, this.relWindScratch.wakeSkewRatio);
      }
    }
  }

  private detectPlayerOvertakes(others: readonly RunnerState[]): void {
    if (this.raceRealTimeSec < 4.0) return;

    const currentAhead = this.currAheadIds;
    currentAhead.clear();
    for (let i = 0; i < others.length; i++) {
      const r = others[i];
      const isAhead = r.distanceM > this.player.distanceM;
      if (isAhead) currentAhead.add(r.id);

      const wasAhead = this.prevAheadIds.has(r.id);
      if (wasAhead === isAhead) continue;

      const dx = Math.abs(r.x - this.player.x);
      if (wasAhead && !isAhead && dx < 3.2) {
        this.sensation.notifyOvertakeOther();
      } else if (!wasAhead && isAhead && dx < 2.6) {
        this.sensation.notifyOvertakenByOther();
      }
    }
    // Swap pre-allocated Set references (zero allocation)
    this.currAheadIds = this.prevAheadIds;
    this.prevAheadIds = currentAhead;
  }

  private updatePlayer(
    realDt: number,
    raceDt: number,
    aeroZone: import('../types').AeroZone,
    aeroStaminaMult: number
  ): {
    distDelta: number;
    playerAdjustingPace: boolean;
    unattendedSec: number;
    hrSnap: HeartRateSnapshot;
  } {
    const accelInput =
      (this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.virtualKeys.has('up') ? 1 : 0) -
      (this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.virtualKeys.has('down') ? 1 : 0);
    const playerAdjustingPace = accelInput !== 0;

    if (playerAdjustingPace) {
      this.targetSpeedMps = clamp(
        this.targetSpeedMps + accelInput * 1.25 * realDt,
        MIN_SPEED_MPS,
        this.playerMaxSpeedMps
      );
    }

    // 1. Shared Weighted Lateral Steering Physics (identical wet-road grip & inertia as Bots)
    const steerInput =
      (this.keys.has('KeyD') || this.keys.has('ArrowRight') || this.virtualKeys.has('right')
        ? 1
        : 0) -
      (this.keys.has('KeyA') || this.keys.has('ArrowLeft') || this.virtualKeys.has('left')
        ? 1
        : 0);
    const steerOut = applyLateralSteering(
      this.player,
      steerInput,
      realDt,
      this.currentWeather.wetTurnPenaltyMult
    );

    // 2. Organic Non-Periodic Pace Drift + Aero Speed Coupling (+2.2% vacuum, -2.5% turbulent drag)
    const driftOut = this.paceDrift.update({
      realDt,
      baseTargetSpeedMps: this.targetSpeedMps,
      aeroZone,
      fatigue: this.pacing.fatigue,
      stamina: this.pacing.stamina,
      sensationPaceBiasMps: this.latestSensationEffects.paceBiasMps,
      driftVarianceMult: this.latestSensationEffects.driftVarianceMult,
      playerAdjustingPace,
      maxSpeedMps: this.playerMaxSpeedMps,
    });

    // 3. Separate Effort Speed (for Stamina/Fatigue/HR) vs Turn/Wind-Affected Forward Speed
    const maxAllowed = this.pacing.getMaxAchievableSpeed();
    const effortTarget =
      Math.min(driftOut.effortTargetSpeedMps, maxAllowed) * this.collision.getSpeedMultiplier();

    const accelRate = effortTarget > this.playerEffortSpeedMps ? 3.0 : 4.0;
    this.prevPlayerEffortSpeedMps = this.playerEffortSpeedMps;
    this.playerEffortSpeedMps = lerp(
      this.playerEffortSpeedMps,
      effortTarget,
      Math.min(1, realDt * accelRate)
    );

    // Shared positive acceleration energy cost (includes light_rain wet-road factor, ignores free drafting!)
    const accelCost = applyAccelerationCost(
      this.playerEffortSpeedMps,
      this.prevPlayerEffortSpeedMps,
      realDt,
      this.playerAccelScratch,
      this.currentWeather.wetAccelCostMult
    );

    // Actual forward speed includes vacuum/drag, headwind/tailwind (shielded when drafting), & lateral turn loss
    const windSpdMult = this.relWindScratch.openAirSpeedMult;
    const effectiveWindSpdMult =
      aeroZone === 'draft' && windSpdMult < 1.0 ? 1 + (windSpdMult - 1.0) * 0.25 : windSpdMult;
    this.player.speedMps =
      this.playerEffortSpeedMps *
      driftOut.aeroSpeedMultiplier *
      effectiveWindSpdMult *
      steerOut.forwardSpeedFactor;

    const prevDist = this.player.distanceM;
    const distDelta = this.player.speedMps * raceDt;
    this.player.distanceM += distDelta;
    this.player.stridePhase += realDt * this.player.speedMps * 3.1;

    // 4. Shared Absolute Physiology Step (Stamina + Fatigue + HR + Weather + Wind + Penalties)
    const physStep = this.pacing.stepSharedPhysiology({
      realDt,
      distanceDeltaM: distDelta,
      distanceM: this.player.distanceM,
      effortSpeedMps: this.playerEffortSpeedMps,
      aeroZone,
      aeroStaminaMultOverride: aeroStaminaMult,
      missedAidStations: this.aidStations.getMissedCount(),
      isDehydrated: this.latestSensationEffects.hasDryThroat,
      weatherCardiacDriftMult: this.currentWeather.cardiacDriftMult,
      weatherStaminaBaseMult: this.currentWeather.staminaBaseMult,
      windOpenAirStaminaMult: this.relWindScratch.openAirStaminaMult,
      extraStaminaMult: this.latestSensationEffects.staminaDrainMult,
      extraFatigueMult: this.latestSensationEffects.fatigueMult,
      accelStaminaCost: accelCost.staminaCost,
      accelFatigueCost: accelCost.fatigueCost,
      accelHrBoostBpm: accelCost.hrBoostBpm,
      microHrVarBpm: this.heartRate.getMicroVariability(realDt),
    });
    const hrSnap = this.heartRate.syncFromPhysiology(realDt, this.pacing.phys, physStep);

    // 5. Aid Station Check
    const missedByPassing = this.aidStations.update(
      realDt,
      this.player.distanceM,
      this.player.x,
      this.player.speedMps
    );
    if (missedByPassing) {
      this.hud.showToast('Đã qua trạm tiếp nước!', 'info');
    }

    // 6. Record 1km Splits (Km 1..5)
    const nextKm = this.lastSplitKm + 1;
    const nextThresholdM = nextKm * 1000;
    if (prevDist < nextThresholdM && this.player.distanceM >= nextThresholdM && nextKm <= 5) {
      const overshoot = this.player.distanceM - nextThresholdM;
      const frac = distDelta > 0 ? overshoot / distDelta : 0;
      const exactCrossTime = this.raceTimeSec - frac * raceDt;
      const splitSec = exactCrossTime - this.lastSplitTimeSec;

      this.splits.push({
        km: nextKm,
        splitTimeSec: splitSec,
        cumulativeTimeSec: exactCrossTime,
      });

      this.lastSplitKm = nextKm;
      this.lastSplitTimeSec = exactCrossTime;

      if (nextKm < 5) {
        this.sensation.notifyKmMilestone(nextKm);
        this.hud.showToast(`Split Km ${nextKm}: ${formatPaceSeconds(splitSec)} /km`, 'info');
      }
    }

    // 7. Update Player 3D Mesh & Lateral Body Lean (Player's own wake stays hidden in open air)
    this.playerMesh.group.position.set(
      this.player.x,
      0,
      -this.player.distanceM * WORLD_Z_PER_METER
    );
    this.playerMesh.group.rotation.y = 0;
    this.playerMesh.setLateralLean(steerOut.leanAngleRad);
    this.playerMesh.updateAnimation(this.player.stridePhase, this.player.speedMps);
    this.playerMesh.updateWake(realDt, this.player.speedMps, false);

    // 8. Broadcast to Firebase in Online / Quick Match mode (5–8 Hz throttled)
    if (this.quickMatchSession) {
      this.quickMatchSession.networkSync.pushLocalState({
        x: this.player.x,
        z: this.player.distanceM,
        speed: this.player.speedMps,
        pace: this.player.speedMps > 0.5 ? 1000 / this.player.speedMps : 0,
        hr: hrSnap.currentHR,
        status: 'racing',
        finishTime: null,
      });
    } else {
      this.firebaseSync?.pushPlayerState({
        name: this.player.name,
        color: this.player.color,
        distanceM: this.player.distanceM,
        x: this.player.x,
        speedMps: this.player.speedMps,
        finished: this.player.finished,
        finishTimeSec: this.player.finishTimeSec,
      });
    }

    if (this.player.distanceM >= RACE_DISTANCE_M) {
      this.finishRace();
    }

    return {
      distDelta,
      playerAdjustingPace,
      unattendedSec: driftOut.unattendedSec,
      hrSnap,
    };
  }

  private async finishRace(): Promise<void> {
    this.phase = 'finished';
    this.screenState = 'FINISHED';
    this.player.finished = true;
    this.virtualKeys.clear();

    const finalTime =
      this.splits.length === 5 ? this.splits[4].cumulativeTimeSec : this.raceTimeSec;
    this.player.finishTimeSec = finalTime;
    this.lastPlayerFinalTimeSec = finalTime;

    if (this.quickMatchSession) {
      this.quickMatchSession.networkSync.pushLocalState(
        {
          x: this.player.x,
          z: RACE_DISTANCE_M,
          speed: 0,
          pace: finalTime / 5,
          hr: Math.round(this.heartRate.getRaceSummaryStats().avgHR),
          status: 'finished',
          finishTime: finalTime,
        },
        true
      );
      this.renderQuickMatchFinishSummary(finalTime);
      this.callbacks.onRaceFinished?.();
      return;
    }

    this.firebaseSync?.pushPlayerState(
      {
        name: this.player.name,
        color: this.player.color,
        distanceM: RACE_DISTANCE_M,
        x: this.player.x,
        speedMps: 0,
        finished: true,
        finishTimeSec: finalTime,
      },
      true
    );

    const allRunners = this.getAllRunners();
    const { rank, standings } = this.buildFinalStandings(allRunners, finalTime);

    let displayStandings = standings;
    let isOnlineLb = false;
    if (this.firebaseSync && this.firebaseSync.isOnline) {
      await this.firebaseSync.submitLeaderboard({
        name: this.player.name,
        finishTimeSec: finalTime,
        avgPaceSecPerKm: finalTime / 5,
      });
      const onlineTop = await this.firebaseSync.fetchLeaderboard();
      if (onlineTop.length > 0 && this.screenState === 'FINISHED') {
        displayStandings = onlineTop.map((e) => ({
          ...e,
          isPlayer: e.name === this.player.name && Math.abs(e.finishTimeSec - finalTime) < 0.5,
        }));
        isOnlineLb = true;
      }
    }

    if (this.screenState !== 'FINISHED') return;

    const hrSummary = this.heartRate.getRaceSummaryStats();
    const top1Label = BOT_TIERS[this.currentTop1Tier].label;
    const vo2Label = `VO2max: ${this.currentPlayerVO2max.toFixed(1)}`;
    const condLabel = `${this.currentWeather.label} ${this.currentWeather.tempC}°C • Gió ${this.currentWind.fromShortLabel} ${this.currentWind.speedKmh}km/h`;
    const raceMetaLabel =
      this.raceConfig.mode === 'bot'
        ? this.currentRaceScale !== null
          ? `Giải Phong trào • ${formatAmateurScaleLabel(this.currentRaceScale)} • ${condLabel} • Đỉnh: ${top1Label} • ${vo2Label}`
          : `Giải Chuyên nghiệp • ${condLabel} • Đỉnh: ${top1Label} • ${vo2Label}`
        : `Đua Online • ${condLabel} • Đỉnh: ${top1Label} • ${vo2Label}`;

    this.hud.showFinishSummary({
      rank,
      totalRunners: allRunners.length,
      totalTimeSec: finalTime,
      waterSuccessCount: this.aidStations.successCount,
      avgHR: hrSummary.avgHR,
      maxHR: hrSummary.maxHR,
      splits: this.splits,
      standings: displayStandings,
      isOnlineLeaderboard: isOnlineLb,
      raceMetaLabel,
    });

    this.callbacks.onRaceFinished?.();
  }

  private renderQuickMatchFinishSummary(finalTime: number): void {
    const allRunners = this.getAllRunners();
    const { rank, standings } = this.buildFinalStandings(allRunners, finalTime);
    const hrSummary = this.heartRate.getRaceSummaryStats();
    const top1Label = BOT_TIERS[this.currentTop1Tier].label;
    const condLabel = `${this.currentWeather.label} ${this.currentWeather.tempC}°C • Gió ${this.currentWind.fromShortLabel} ${this.currentWind.speedKmh}km/h`;
    const raceMetaLabel = `Ghép trận Online • Quy mô Trung bình • ${condLabel} • Đỉnh: ${top1Label} • VO2max chung: ${this.currentPlayerVO2max.toFixed(1)}`;

    this.hud.showFinishSummary({
      rank,
      totalRunners: standings.length,
      totalTimeSec: finalTime,
      waterSuccessCount: this.aidStations.successCount,
      avgHR: hrSummary.avgHR,
      maxHR: hrSummary.maxHR,
      splits: this.splits,
      standings,
      isOnlineLeaderboard: true,
      raceMetaLabel,
    });
  }

  private refreshFinishSummaryIfFinished(): void {
    if (this.phase === 'finished' && this.screenState === 'FINISHED' && this.quickMatchSession) {
      this.renderQuickMatchFinishSummary(this.lastPlayerFinalTimeSec);
    }
  }

  private buildFinalStandings(
    allRunners: RunnerState[],
    playerFinalTime: number
  ): { rank: number; standings: LeaderboardEntry[] } {
    const entries: LeaderboardEntry[] = allRunners.map((r) => {
      let timeSec: number;
      if (r.isPlayer) {
        timeSec = playerFinalTime;
      } else if (r.finished && r.finishTimeSec !== null) {
        timeSec = r.finishTimeSec;
      } else {
        const remaining = Math.max(0, RACE_DISTANCE_M - r.distanceM);
        const estSpeed = Math.max(2.1, r.speedMps);
        timeSec = playerFinalTime + remaining / estSpeed;
      }

      const aiMeta = r.isAI
        ? (() => {
            const ai = r as AIRunnerState;
            return {
              tier: ai.tier,
              iq: ai.iq,
              vo2max: ai.vo2max,
              isGoldenContender: ai.isGoldenContender,
              traitSummary: ai.traitSummary,
              packSummary: formatBotPackSummary(
                ai.initialPack,
                ai.currentPack,
                ai.droppedFromLeadAtM
              ),
              personalitySummary: formatElitePersonalitySummary(
                ai.endgameStyle,
                ai.surgeResponse,
                ai.eliteKickLaunchM
              ),
              specialRoleTag: ai.isSmallRaceContender
                ? 'Đầu đàn giải nhỏ'
                : ai.isTop2Challenger
                  ? 'Thách thức Tốp đầu'
                  : undefined,
              skillSummary: formatBotSkillLoadoutSummary(ai.skills),
              incidentSummary: formatBotIncidentSummary(ai.incidentFlags),
            };
          })()
        : {};

      return {
        name: r.name,
        finishTimeSec: timeSec,
        avgPaceSecPerKm: timeSec / 5,
        isPlayer: r.isPlayer,
        isAI: r.isAI,
        isRemote: r.isRemote,
        vo2max: r.isPlayer || r.isRemote ? this.currentPlayerVO2max : undefined,
        isGoldenContender: r.isPlayer ? true : undefined,
        ...aiMeta,
      };
    });

    // Include any Quick Match remote players who already finished and exited the room
    if (this.quickMatchSession) {
      const seenRemoteIds = new Set(allRunners.filter((r) => r.isRemote).map((r) => r.id));
      for (const rec of this.quickMatchSession.networkSync.finishedRecords.values()) {
        if (seenRemoteIds.has(rec.id)) continue;
        entries.push({
          name: rec.name,
          finishTimeSec: rec.finishTimeSec,
          avgPaceSecPerKm: rec.finishTimeSec / 5,
          isPlayer: false,
          isAI: false,
          isRemote: true,
          vo2max: rec.vo2max,
        });
      }
    }

    entries.sort((a, b) => a.finishTimeSec - b.finishTimeSec);
    const rank = Math.max(1, entries.findIndex((e) => e.isPlayer) + 1);
    return { rank, standings: entries };
  }

  private getAllRunners(): RunnerState[] {
    const list = this.allRunnersScratch;
    list.length = 0;
    list.push(this.player);
    const ai = this.aiManager.runners;
    for (let i = 0; i < ai.length; i++) list.push(ai[i]);
    for (const r of this.remoteRunners.values()) list.push(r);
    return list;
  }

  private getOtherRunners(): RunnerState[] {
    const list = this.othersScratch;
    list.length = 0;
    const ai = this.aiManager.runners;
    for (let i = 0; i < ai.length; i++) list.push(ai[i]);
    for (const r of this.remoteRunners.values()) list.push(r);
    return list;
  }

  private computeCurrentRank(): number {
    let ahead = 0;
    for (const r of this.aiManager.runners) {
      if (r.distanceM > this.player.distanceM) ahead++;
    }
    for (const r of this.remoteRunners.values()) {
      if (r.distanceM > this.player.distanceM) ahead++;
    }
    return ahead + 1;
  }

  /**
   * Updates character warm-up / customize pose and smoothly lerps camera
   * when in MAIN_MENU, CUSTOMIZE, MODE_SELECT, RACE_SETUP, or MATCHMAKING.
   */
  private updateMenuScene(realDt: number): void {
    this.menuElapsedSec += realDt;

    // Keep player runner smoothly positioned at hero warm-up spot near START
    this.playerMesh.group.position.lerp(HERO_POS, Math.min(1, realDt * 8));
    this.playerMesh.setVisible(true);

    if (this.screenState === 'MAIN_MENU') {
      // Lively outdoor warm-up jog-in-place facing slightly toward camera
      this.playerMesh.updateWarmup(this.menuElapsedSec);
      this.playerMesh.group.rotation.y = lerp(
        this.playerMesh.group.rotation.y,
        HERO_MENU_YAW,
        Math.min(1, realDt * 6)
      );

      // Runner framed cleanly on left-center; START arch & track behind; right open for buttons
      this.camTargetPos.set(0.55, 1.52, 6.2);
      this.camTargetLook.set(0.25, 1.04, -2.5);
      this.targetFov = 48;
    } else if (this.screenState === 'CUSTOMIZE') {
      // Calm standing pose for gear inspection + gentle auto-spin or user drag
      this.playerMesh.updateIdle(this.menuElapsedSec);
      if (!this.isDraggingRunner) {
        this.customizeYaw += realDt * 0.35;
      }
      this.playerMesh.group.rotation.y = lerp(
        this.playerMesh.group.rotation.y,
        this.customizeYaw,
        Math.min(1, realDt * 12)
      );

      // Zoom smoothly close to the runner, shifted slightly left so runner centers in right 70% area
      this.camTargetPos.set(-1.38, 1.24, 5.25);
      this.camTargetLook.set(-1.38, 0.92, HERO_POS.z);
      this.targetFov = 42;
    } else {
      // MODE_SELECT / RACE_SETUP / MATCHMAKING: scenic elevated track view
      this.playerMesh.updateWarmup(this.menuElapsedSec);
      this.playerMesh.group.rotation.y = lerp(
        this.playerMesh.group.rotation.y,
        0,
        Math.min(1, realDt * 5)
      );
      this.camTargetPos.set(0, 3.1, 8.2);
      this.camTargetLook.set(0, 1.35, -26);
      this.targetFov = 58;
    }

    const camEase = Math.min(1, realDt * 5.5);
    this.camCurrentPos.lerp(this.camTargetPos, camEase);
    this.camCurrentLook.lerp(this.camTargetLook, camEase);
    this.camera.position.copy(this.camCurrentPos);
    this.camera.lookAt(this.camCurrentLook);

    if (Math.abs(this.camera.fov - this.targetFov) > 0.05) {
      this.camera.fov = lerp(this.camera.fov, this.targetFov, camEase);
      this.camera.updateProjectionMatrix();
    }
  }

  private updateRaceCamera(realDt: number): void {
    const targetBlend = this.cameraMode === 'TPV' ? 1 : 0;
    this.cameraBlend = lerp(this.cameraBlend, targetBlend, Math.min(1, realDt * 8.5));

    this.playerMesh.setVisible(this.cameraBlend > 0.16);

    const playerZ = -this.player.distanceM * WORLD_Z_PER_METER;
    const speedNorm = clamp(this.player.speedMps / MAX_BASE_SPEED_MPS, 0, 1);

    // Smooth micro-feedback on FPV head-bob, FOV, and gentle steering roll (< 1.1 deg)
    this.smoothHeadBobMult = lerp(
      this.smoothHeadBobMult,
      this.latestSensationEffects.headBobMult,
      Math.min(1, realDt * 3.5)
    );
    this.smoothFovBonus = lerp(
      this.smoothFovBonus,
      this.latestSensationEffects.fovBonusDeg,
      Math.min(1, realDt * 3.0)
    );
    const targetFpvRoll =
      -(this.player.lateralVelocity / MAX_LATERAL_SPEED) * 0.017 * (1 - this.cameraBlend);
    this.smoothFpvRoll = lerp(this.smoothFpvRoll, targetFpvRoll, Math.min(1, realDt * 7.5));

    const bobScale = (1 - this.cameraBlend) * speedNorm * this.smoothHeadBobMult;
    const bobY = Math.abs(Math.sin(this.player.stridePhase)) * 0.052 * bobScale;
    const bobX = Math.sin(this.player.stridePhase) * 0.025 * bobScale;

    // Zero-GC reusable scratch vectors (Rule 4)
    this.tmpFpvPos.set(this.player.x + bobX, 1.62 + bobY, playerZ - 0.12);
    this.tmpFpvLook.set(this.player.x + bobX * 0.4, 1.52 + bobY * 0.35, playerZ - 24);

    this.tmpTpvPos.set(this.player.x, 2.75, playerZ + 4.2);
    this.tmpTpvLook.set(this.player.x, 1.48, playerZ - 12);

    this.tmpDesiredPos.lerpVectors(this.tmpFpvPos, this.tmpTpvPos, this.cameraBlend);
    this.tmpDesiredLook.lerpVectors(this.tmpFpvLook, this.tmpTpvLook, this.cameraBlend);

    // During briefing, hold a scenic elevated view of the weather-lit starting line & runners.
    // During countdown, smoothly glide camera from scenic angle into FPV/TPV start position.
    if (this.phase === 'briefing') {
      const ease = Math.min(1, realDt * 4.5);
      this.tmpDesiredPos.set(this.player.x * 0.4, 3.25, 7.6);
      this.tmpDesiredLook.set(this.player.x * 0.25, 1.3, -24);
      this.camCurrentPos.lerp(this.tmpDesiredPos, ease);
      this.camCurrentLook.lerp(this.tmpDesiredLook, ease);
      this.camera.position.copy(this.camCurrentPos);
      this.camera.lookAt(this.camCurrentLook);
      this.playerMesh.setVisible(true);
    } else if (this.phase === 'countdown') {
      const ease = Math.min(1, realDt * 6.0);
      this.camCurrentPos.lerp(this.tmpDesiredPos, ease);
      this.camCurrentLook.lerp(this.tmpDesiredLook, ease);
      this.camera.position.copy(this.camCurrentPos);
      this.camera.lookAt(this.camCurrentLook);
    } else {
      this.camCurrentPos.copy(this.tmpDesiredPos);
      this.camCurrentLook.copy(this.tmpDesiredLook);
      this.camera.position.copy(this.tmpDesiredPos);
      this.camera.lookAt(this.tmpDesiredLook);
      if (Math.abs(this.smoothFpvRoll) > 0.0004) {
        this.camera.rotateZ(this.smoothFpvRoll);
      }
    }

    const desiredFov = 66 + speedNorm * 6 + this.smoothFovBonus;
    if (Math.abs(this.camera.fov - desiredFov) > 0.05) {
      this.camera.fov = lerp(this.camera.fov, desiredFov, Math.min(1, realDt * 5));
      this.camera.updateProjectionMatrix();
    }
  }

  /**
   * 3-Tier Bot LOD & Distance Culling (zero allocations):
   * - Near (<= 28 world m ahead, and >= -16m behind in TPV): full 60Hz anim + wake ribbons
   * - Mid (28m .. 100m ahead): wake ribbons OFF, anim throttled to every 3rd frame
   * - Far (> 100m ahead, or behind FPV/TPV camera): mesh.visible = false, skip all anim/wake
   */
  private updateAiMeshesWithLod(realDt: number): void {
    const playerDistM = this.player.distanceM;
    const behindCutoffWorld = this.cameraMode === 'TPV' ? -16 : -3.5;
    const aiList = this.aiManager.runners;
    const fc = this.frameCounter;

    for (let i = 0; i < aiList.length; i++) {
      const ai = aiList[i];
      const mesh = this.aiMeshes.get(ai.id);
      if (!mesh) continue;

      const dzAheadWorld = (ai.distanceM - playerDistM) * WORLD_Z_PER_METER;

      // Tier 3 (Far / Behind Camera): hide mesh & pause all animation/wake
      if (dzAheadWorld < behindCutoffWorld || dzAheadWorld > 100) {
        mesh.setVisible(false);
        continue;
      }

      mesh.setVisible(true);
      mesh.group.position.set(ai.x, 0, -ai.distanceM * WORLD_Z_PER_METER);

      // Tier 1 (Near: <= 28m ahead): full animation + subtle lean
      // Rule 4B: Individual wake ribbon hidden when runner is covered by a merged DraftingCluster shadow!
      if (dzAheadWorld <= 28) {
        mesh.setLateralLean(-(ai.lateralVelocity / MAX_LATERAL_SPEED) * 0.105);
        mesh.updateAnimation(ai.stridePhase, ai.speedMps);
        const allowWake =
          dzAheadWorld > 0.3 &&
          dzAheadWorld <= 11.0 &&
          Math.abs(ai.x - this.player.x) <= 2.8 &&
          !this.clusters.clusteredRunnerIds.has(ai.id) &&
          this.relWindScratch.draftEffectiveness >= 0.15;
        mesh.updateWake(realDt, ai.speedMps, allowWake, this.relWindScratch.wakeSkewRatio);
      } else {
        // Tier 2 (Mid: 28m .. 100m ahead): wake OFF, limb anim every 3rd frame
        if ((fc + i) % 3 === 0) {
          mesh.updateAnimation(ai.stridePhase, ai.speedMps);
        }
        mesh.updateWake(realDt, ai.speedMps, false);
      }
    }
  }

  private loop = (nowMs: number): void => {
    if (this.destroyed) return;
    this.animationFrameId = requestAnimationFrame(this.loop);

    const rawDt = (nowMs - this.lastFrameMs) / 1000;
    const realDt = Math.min(0.05, Math.max(0, rawDt));
    this.lastFrameMs = nowMs;
    this.frameCounter++;

    // Optional ?fps=1 counter (updated at 2 Hz only when enabled)
    if (this.fpsEnabled && this.fpsEl) {
      this.fpsFrames++;
      this.fpsAccumSec += rawDt > 0 && rawDt < 1 ? rawDt : realDt;
      if (this.fpsAccumSec >= 0.5) {
        const fps = Math.round(this.fpsFrames / this.fpsAccumSec);
        this.fpsEl.textContent = `FPS: ${fps}`;
        this.fpsFrames = 0;
        this.fpsAccumSec = 0;
      }
    }

    if (this.phase === 'menu') {
      this.updateMenuScene(realDt);
    } else if (this.phase === 'briefing') {
      // Hold scenic elevated camera over the live weather-lit start line while Pre-Race Briefing is shown
      if (this.quickMatchSession) {
        const remainBriefingSec =
          (this.quickMatchSession.briefingEndAt - this.quickMatchSession.getServerNow()) / 1000;
        this.hud.updateBriefingAutoCountdown(remainBriefingSec);
        this.syncRemotePlayers(realDt, 0);
        // Auto-transition to synchronized 3-2-1 countdown when briefing timer expires
        if (remainBriefingSec <= 0) {
          this.beginQuickMatchCountdown();
        }
      }
      this.updateRaceCamera(realDt);
      this.updateAiMeshesWithLod(realDt);
    } else if (this.phase === 'countdown') {
      if (this.quickMatchSession) {
        this.countdownTimer =
          (this.quickMatchSession.startAt - this.quickMatchSession.getServerNow()) / 1000;
      } else {
        this.countdownTimer -= realDt;
      }
      if (this.countdownTimer > 2) {
        this.hud.setCountdown('3');
      } else if (this.countdownTimer > 1) {
        this.hud.setCountdown('2');
      } else if (this.countdownTimer > 0) {
        this.hud.setCountdown('1');
      } else {
        this.hud.setCountdown(null);
        this.phase = 'racing';
        this.hudUpdateAccum = 1;
        this.hud.showToast('XUẤT PHÁT! Giữ nhịp ổn định để chinh phục 5km.', 'success');
      }
      const hrSnap = this.heartRate.updateCountdown(realDt, this.pacing.phys);
      this.syncRemotePlayers(realDt, 0);
      this.updateRaceCamera(realDt);
      this.updateAiMeshesWithLod(realDt);

      this.hudUpdateAccum += realDt;
      if (this.hudUpdateAccum >= 0.1) {
        this.hudUpdateAccum = 0;
        this.hud.updateHud({
          distanceM: 0,
          raceTimeSec: 0,
          rank: this.computeCurrentRank(),
          totalRunners: this.aiManager.runners.length + this.remoteRunners.size + 1,
          currentSpeedMps: 0,
          stamina: this.pacing.stamina,
          fatigue: this.pacing.fatigue,
          hydratedTimer: 0,
          effort: this.pacing.getEffortInfo(0),
          aeroZone: 'normal',
          sensationTags: [{ id: 'steady', label: 'Ổn định', tone: 'neutral', group: 'mental' }],
          heartRate: hrSnap,
          aidWarning: null,
          aidPrompt: this.aidStations.prompt,
        });
      }
    } else if (this.phase === 'racing') {
      const raceDt = realDt * TIME_SCALE;
      this.raceTimeSec += raceDt;
      this.raceRealTimeSec += realDt;

      // Sort all runners once by distanceM (O(N) insertion sort, zero allocation)
      const sortedRunners = this.getAllRunners();
      sortRunnersByDistance(sortedRunners);

      // Sample relative compass wind at current route distance (zero GC)
      this.route.sampleRelativeWindAt(
        this.player.distanceM,
        this.currentWind,
        Math.max(3.6, this.player.speedMps),
        this.relWindScratch
      );

      // Rebuild merged DraftingClusters at ~6.6 Hz (zero GC)
      this.clusterRebuildAccum += realDt;
      if (this.clusterRebuildAccum >= 0.15) {
        this.clusterRebuildAccum = 0;
        this.clusters.rebuild(sortedRunners, this.relWindScratch.headwindMps);
      }

      // Detect anti-spam two-way Player bait events (surge_bait / break_draft_bait)
      const baitEvent = this.baitTracker.update(
        realDt,
        this.player,
        this.playerEffortSpeedMps,
        this.aiManager.runners,
        this.raceRealTimeSec
      );

      // Update AI runners using sorted neighbor window + Weather + Relative Wind + DraftingClusters
      this.aiManager.update(
        realDt,
        raceDt,
        this.raceTimeSec,
        sortedRunners,
        baitEvent,
        this.currentWeather,
        this.relWindScratch,
        this.clusters
      );

      // Sync Online / Quick Match peers with smooth interpolation
      this.syncRemotePlayers(realDt, raceDt);

      // Re-sort quickly after AI movement (almost sorted -> ~30 comparisons)
      const sortedAfterAI = this.getAllRunners();
      sortRunnersByDistance(sortedAfterAI);

      // Evaluate Player Aerodynamics (crosswind-skewed + merged DraftingClusters)
      const aeroEval = this.aero.updatePlayer(
        realDt,
        this.player,
        sortedAfterAI,
        this.relWindScratch.wakeSkewRatio,
        this.relWindScratch.draftEffectiveness,
        this.clusters
      );

      // Update Player (organic pace drift, weighted steering, shared AbsolutePhysiologyModel & HR)
      const playerStep = this.updatePlayer(
        realDt,
        raceDt,
        aeroEval.zone,
        aeroEval.staminaDrainMultiplier
      );
      const hrSnap = playerStep.hrSnap;

      // Sweep-and-prune Cylinder Collisions on distance-sorted array (|dz| <= 2.6m only!)
      sortRunnersByDistance(sortedAfterAI);
      const colRes = this.collision.resolve(realDt, this.player, sortedAfterAI, this.raceRealTimeSec);
      if (colRes.collided) {
        this.hud.showToast(
          `Va chạm nhẹ với ${colRes.otherName ?? 'VĐV khác'} — giảm tốc thoáng qua`,
          'warn'
        );
      }

      // Detect overtakes & update Probabilistic 3-Slot Sensation System (scaled by Weather Khô cổ risk)
      const others = this.getOtherRunners();
      this.detectPlayerOvertakes(others);
      this.latestSensationEffects = this.sensation.update({
        realDt,
        distanceDeltaM: playerStep.distDelta,
        distanceM: this.player.distanceM,
        currentSpeedMps: this.player.speedMps,
        stamina: this.pacing.stamina,
        fatigue: this.pacing.fatigue,
        bonked: this.pacing.bonked,
        hrZone: hrSnap.zone,
        aeroZone: aeroEval.zone,
        missedAidStations: this.aidStations.getMissedCount(),
        unattendedSec: playerStep.unattendedSec,
        playerAdjustingPace: playerStep.playerAdjustingPace,
        weatherDryThroatProbMult: this.currentWeather.dryThroatProbMult,
      });

      // Update Camera, 3-Tier Bot LOD/Culling, & Pooled 3D Merged Cluster Shadows
      this.updateRaceCamera(realDt);
      this.updateAiMeshesWithLod(realDt);
      this.clusterMeshPool.update(
        realDt,
        this.player.distanceM,
        this.player.x,
        this.clusters,
        this.relWindScratch.wakeSkewRatio,
        this.relWindScratch.draftEffectiveness
      );

      // Rule 4: Throttle HUD DOM & 2D Minimap updates to ~10 Hz (dirty-checked inside HudController)
      this.hudUpdateAccum += realDt;
      if (this.aidStations.prompt.active) {
        this.hud.updateWaterPromptOnly(this.aidStations.prompt);
      }
      if (this.hudUpdateAccum >= 0.1) {
        this.hudUpdateAccum = 0;
        this.hud.renderLiveMinimap(this.route, this.currentWind, this.player, others);
        this.hud.updateHud({
          distanceM: this.player.distanceM,
          raceTimeSec: this.raceTimeSec,
          rank: this.computeCurrentRank(),
          totalRunners: others.length + 1,
          currentSpeedMps: this.player.speedMps,
          stamina: this.pacing.stamina,
          fatigue: this.pacing.fatigue,
          hydratedTimer: this.pacing.hydratedTimer,
          effort: this.pacing.getEffortInfo(this.playerEffortSpeedMps),
          aeroZone: aeroEval.zone,
          sensationTags: this.latestSensationEffects.visibleTags,
          heartRate: hrSnap,
          aidWarning: this.aidStations.getUpcomingWarning(this.player.distanceM),
          aidPrompt: this.aidStations.prompt,
        });
      }
    } else if (this.phase === 'finished') {
      const raceDt = realDt * TIME_SCALE;
      const sortedFin = this.getAllRunners();
      sortRunnersByDistance(sortedFin);
      this.aiManager.update(realDt, raceDt, this.raceTimeSec, sortedFin);
      this.updateAiMeshesWithLod(realDt);
    }

    this.renderer.render(this.scene, this.camera);
  };

  public destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.animationFrameId);
    this.clearOpponents();
    this.clusterMeshPool.dispose(this.scene);
    this.firebaseSync?.leaveRoom();
    this.playerMesh.dispose();
    this.renderer.dispose();
  }
}
