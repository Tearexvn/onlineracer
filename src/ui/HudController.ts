import { BOT_TIERS, BOT_TOURNAMENTS } from '../config/catalogs';
import {
  AeroZone,
  AidStationPromptState,
  AmateurRaceScale,
  CameraMode,
  formatAmateurScaleLabel,
  HeartRateSnapshot,
  LeaderboardEntry,
  RaceConfig,
  RunnerState,
  SensationTag,
  SplitRecord,
  WeatherCondition,
  WindCondition,
} from '../types';
import { formatPaceFromSpeed, formatPaceSeconds, formatTime } from '../utils';
import { EffortInfo } from '../game/PacingSystem';
import { getHRNormalizedArcPosition } from '../game/HeartRateModel';
import { RouteSystem } from '../game/RouteSystem';
import { VirtualControlKey } from '../game/GameEngine';
import { MinimapRenderer } from './MinimapRenderer';

export class HudController {
  private readonly hudEl = document.getElementById('hud')!;
  private readonly briefingScreenEl = document.getElementById('screen-briefing')!;
  private readonly finishScreenEl = document.getElementById('finish-screen')!;

  // Pre-Race Briefing elements
  private readonly briefingTitle = document.getElementById('briefing-title')!;
  private readonly briefingVo2 = document.getElementById('briefing-vo2')!;
  private readonly briefingWeatherLabel = document.getElementById('briefing-weather-label')!;
  private readonly briefingWeatherMetrics = document.getElementById('briefing-weather-metrics')!;
  private readonly briefingWindLabel = document.getElementById('briefing-wind-label')!;
  private readonly briefingRouteLabel = document.getElementById('briefing-route-label')!;
  private readonly briefingHint = document.getElementById('briefing-hint')!;

  // Lightweight 2D Canvas Minimap Renderers (Bottom-Left live + Briefing preview)
  private readonly hudMinimap = new MinimapRenderer(
    document.getElementById('hud-minimap-canvas') as HTMLCanvasElement
  );
  private readonly briefingMinimap = new MinimapRenderer(
    document.getElementById('briefing-minimap-canvas') as HTMLCanvasElement
  );

  // Round AMOLED Watch elements (Bottom-Left)
  private readonly hudDistance = document.getElementById('hud-distance')!;
  private readonly hudPace = document.getElementById('hud-pace')!;
  private readonly hudTime = document.getElementById('hud-time')!;
  private readonly hudHrVal = document.getElementById('hud-hr-val')!;
  private readonly watchHrIcon = document.getElementById('watch-hr-icon')!;
  private readonly watchHrMarker = document.getElementById('watch-hr-marker')!;
  private readonly watchArcs: Element[] = [
    document.getElementById('watch-arc-z1')!,
    document.getElementById('watch-arc-z2')!,
    document.getElementById('watch-arc-z3')!,
    document.getElementById('watch-arc-z4')!,
    document.getElementById('watch-arc-z5')!,
  ];

  // Top Edge Race Telemetry (Rank + Micro-badges)
  private readonly hudRank = document.getElementById('hud-rank')!;
  private readonly hudTotal = document.getElementById('hud-total')!;
  private readonly hudAidBanner = document.getElementById('hud-aid-banner')!;
  private readonly hudAidText = document.getElementById('hud-aid-text')!;
  private readonly hudToast = document.getElementById('hud-toast')!;

  private readonly hudHydratedBadge = document.getElementById('hud-hydrated-badge')!;
  private readonly hudHydratedTimer = document.getElementById('hud-hydrated-timer')!;
  private readonly hudCameraMode = document.getElementById('hud-camera-mode')!;
  private readonly hudNetBadge = document.getElementById('hud-net-badge')!;

  private readonly hudCountdown = document.getElementById('hud-countdown')!;
  private readonly hudCountdownNum = document.getElementById('hud-countdown-num')!;
  private readonly hudCountdownScale = document.getElementById('hud-countdown-scale')!;

  private readonly hudWaterPrompt = document.getElementById('hud-water-prompt')!;
  private readonly waterTableLabel = document.getElementById('water-table-label')!;
  private readonly waterActionLabel = document.getElementById('water-action-label')!;
  private readonly waterSweetZone = document.getElementById('water-sweet-zone')!;
  private readonly waterCursor = document.getElementById('water-cursor')!;
  private readonly touchWaterBtn = document.getElementById('touch-water')!;

  // Subjective Body Sensation Area (Bottom-Right, Separate from Watch)
  private readonly hudSensationVal = document.getElementById('hud-sensation-val')!;
  private readonly hudStaminaVal = document.getElementById('hud-stamina-val')!;
  private readonly hudStaminaTrack = document.getElementById('hud-stamina-track')!;
  private readonly hudStaminaBar = document.getElementById('hud-stamina-bar')!;
  private readonly hudFatigueVal = document.getElementById('hud-fatigue-val')!;
  private readonly hudFatigueBar = document.getElementById('hud-fatigue-bar')!;
  private readonly hudPhysWarning = document.getElementById('hud-phys-warning')!;

  // Finish Summary elements
  private readonly finishRaceMeta = document.getElementById('finish-race-meta')!;
  private readonly finishRank = document.getElementById('finish-rank')!;
  private readonly finishTime = document.getElementById('finish-time')!;
  private readonly finishAvgPace = document.getElementById('finish-avg-pace')!;
  private readonly finishAvgHr = document.getElementById('finish-avg-hr')!;
  private readonly finishMaxHr = document.getElementById('finish-max-hr')!;
  private readonly finishWater = document.getElementById('finish-water')!;
  private readonly finishSplitsBody = document.getElementById('finish-splits-body')!;
  private readonly finishLeaderboard = document.getElementById('finish-leaderboard')!;
  private readonly finishLbSource = document.getElementById('finish-lb-source')!;
  private readonly btnBriefingStart = document.getElementById('btn-briefing-start') as HTMLButtonElement;
  private readonly btnBriefingBack = document.getElementById('btn-briefing-back') as HTMLButtonElement;
  private prevBriefingAutoSec = -1;

  private toastTimeout: number | null = null;
  // Dirty-checking cache so DOM/SVG nodes are ONLY mutated when values genuinely change (Rule 4)
  private lastSensationKey = '';
  private prevDistStr = '';
  private prevPaceStr = '';
  private prevTimeStr = '';
  private prevHrVal = -1;
  private prevHrZone = -1;
  private prevHrRedline = false;
  private prevMarkerAngle = '';
  private prevRank = -1;
  private prevTotal = -1;
  private prevAeroZone = '';
  private prevStamPct = -1;
  private prevStamBand = -1;
  private prevFatPct = -1;
  private prevFatBand = -1;
  private prevWarning = '';
  private prevHydratedCeil = -1;
  private prevAidText = '';
  private prevPromptActive = false;
  private prevPromptTableKey = '';

  public bindFinishActions(onRestart: () => void, onBackToMainMenu: () => void): void {
    document.getElementById('btn-restart')!.addEventListener('click', onRestart);
    document.getElementById('btn-back-lobby')!.addEventListener('click', onBackToMainMenu);
  }

  public bindBriefingActions(onStartRun: () => void, onBackToSetup: () => void): void {
    document.getElementById('btn-briefing-start')!.addEventListener('click', onStartRun);
    document.getElementById('btn-briefing-back')!.addEventListener('click', onBackToSetup);
  }

  public showBriefing(params: {
    title: string;
    playerVO2max: number;
    weather: WeatherCondition;
    wind: WindCondition;
    route: RouteSystem;
    tacticalHint: string;
    syncedAutoStartSec?: number | null;
  }): void {
    this.hudEl.classList.add('hidden');
    this.finishScreenEl.classList.add('hidden');
    this.finishScreenEl.classList.remove('flex');
    this.briefingScreenEl.classList.remove('hidden');
    this.briefingScreenEl.classList.add('flex');

    this.briefingTitle.textContent = params.title;
    this.briefingVo2.textContent = params.playerVO2max.toFixed(1);
    this.briefingWeatherLabel.textContent = params.weather.label;
    this.briefingWeatherMetrics.textContent = `${params.weather.tempC}°C • ${params.weather.humidityPct}% ẩm`;
    this.briefingWindLabel.textContent = `${params.wind.fromFullLabel} • ${params.wind.speedKmh} km/h`;
    this.briefingRouteLabel.textContent = `Đường chạy hướng ${params.route.directionFullLabel} (${params.route.directionShortLabel})`;
    this.briefingHint.textContent = params.tacticalHint;

    this.prevBriefingAutoSec = -1;
    if (params.syncedAutoStartSec !== undefined && params.syncedAutoStartSec !== null) {
      this.btnBriefingStart.disabled = true;
      this.btnBriefingStart.classList.add('opacity-90', 'cursor-default');
      this.btnBriefingBack.textContent = '← Rời phòng';
      this.updateBriefingAutoCountdown(params.syncedAutoStartSec);
    } else {
      this.btnBriefingStart.disabled = false;
      this.btnBriefingStart.classList.remove('opacity-90', 'cursor-default');
      this.btnBriefingStart.textContent = 'Bắt đầu chạy';
      this.btnBriefingBack.textContent = '← Quay lại';
    }

    this.briefingMinimap.render({
      route: params.route,
      wind: params.wind,
      previewOnly: true,
    });
  }

  public updateBriefingAutoCountdown(secondsLeft: number): void {
    const sec = Math.max(0, Math.ceil(secondsLeft));
    if (sec === this.prevBriefingAutoSec) return;
    this.prevBriefingAutoSec = sec;
    this.btnBriefingStart.textContent =
      sec > 0 ? `Tự xuất phát sau ${sec}s...` : 'Đang vào vạch xuất phát...';
  }

  public hideBriefing(): void {
    this.briefingScreenEl.classList.add('hidden');
    this.briefingScreenEl.classList.remove('flex');
  }

  public renderLiveMinimap(
    route: RouteSystem,
    wind: WindCondition,
    player: RunnerState,
    bots: readonly RunnerState[]
  ): void {
    this.hudMinimap.render({
      route,
      wind,
      player,
      bots,
      previewOnly: false,
    });
  }

  public bindTouchControls(handlers: {
    onVirtualKey: (key: VirtualControlKey, pressed: boolean) => void;
    onWaterGrab: () => void;
    onToggleCamera: () => void;
  }): void {
    const bindHold = (id: string, key: VirtualControlKey) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        handlers.onVirtualKey(key, true);
      });
      const release = () => handlers.onVirtualKey(key, false);
      el.addEventListener('pointerup', release);
      el.addEventListener('pointercancel', release);
      el.addEventListener('pointerleave', release);
    };

    bindHold('touch-left', 'left');
    bindHold('touch-right', 'right');
    bindHold('touch-up', 'up');
    bindHold('touch-down', 'down');

    this.touchWaterBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      handlers.onWaterGrab();
    });

    document.getElementById('touch-cam')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      handlers.onToggleCamera();
    });
  }

  public setModeBadge(
    raceConfig: RaceConfig,
    isFirebaseOnline: boolean,
    realPeerCount: number,
    raceScale: AmateurRaceScale | null = null
  ): void {
    if (raceConfig.mode === 'bot') {
      if (raceConfig.tournamentId === 'pro_race') {
        this.hudNetBadge.textContent = 'Giải Chuyên nghiệp';
      } else if (raceScale !== null) {
        this.hudNetBadge.textContent = `Giải Phong trào • ${formatAmateurScaleLabel(raceScale)}`;
      } else {
        this.hudNetBadge.textContent = 'Giải Phong trào';
      }
    } else if (isFirebaseOnline) {
      this.hudNetBadge.textContent =
        realPeerCount > 0 ? `Online (${realPeerCount + 1})` : 'Online + Bot';
    } else {
      this.hudNetBadge.textContent = 'Online (Bot)';
    }
  }

  private resetCache(): void {
    this.lastSensationKey = '';
    this.prevDistStr = '';
    this.prevPaceStr = '';
    this.prevTimeStr = '';
    this.prevHrVal = -1;
    this.prevHrZone = -1;
    this.prevHrRedline = false;
    this.prevMarkerAngle = '';
    this.prevRank = -1;
    this.prevTotal = -1;
    this.prevAeroZone = '';
    this.prevStamPct = -1;
    this.prevStamBand = -1;
    this.prevFatPct = -1;
    this.prevFatBand = -1;
    this.prevWarning = '';
    this.prevHydratedCeil = -1;
    this.prevAidText = '';
    this.prevPromptActive = false;
    this.prevPromptTableKey = '';
  }

  public hideAll(): void {
    if (this.toastTimeout !== null) {
      window.clearTimeout(this.toastTimeout);
      this.toastTimeout = null;
    }
    this.resetCache();
    this.hudEl.classList.add('hidden');
    this.briefingScreenEl.classList.add('hidden');
    this.briefingScreenEl.classList.remove('flex');
    this.finishScreenEl.classList.add('hidden');
    this.finishScreenEl.classList.remove('flex');
    this.hudCountdown.classList.add('hidden');
    this.hudToast.classList.add('hidden');
    this.hudAidBanner.classList.add('hidden');
    this.hudWaterPrompt.classList.add('hidden');
    this.touchWaterBtn.classList.add('hidden');
  }

  public showRaceHud(): void {
    this.resetCache();
    this.briefingScreenEl.classList.add('hidden');
    this.briefingScreenEl.classList.remove('flex');
    this.finishScreenEl.classList.add('hidden');
    this.finishScreenEl.classList.remove('flex');
    this.hudEl.classList.remove('hidden');
  }

  public setCountdown(text: string | null, scaleLabel?: string | null): void {
    if (text === null) {
      this.hudCountdown.classList.add('hidden');
      this.hudCountdownScale.classList.add('hidden');
    } else {
      this.hudCountdown.classList.remove('hidden');
      this.hudCountdownNum.textContent = text;
      if (scaleLabel !== undefined) {
        if (scaleLabel) {
          this.hudCountdownScale.textContent = scaleLabel;
          this.hudCountdownScale.classList.remove('hidden');
        } else {
          this.hudCountdownScale.classList.add('hidden');
        }
      }
    }
  }

  public setCameraMode(mode: CameraMode): void {
    this.hudCameraMode.textContent = mode;
  }

  public showToast(message: string, tone: 'info' | 'success' | 'warn' | 'error' = 'info'): void {
    if (this.toastTimeout !== null) {
      window.clearTimeout(this.toastTimeout);
    }
    const toneClasses: Record<typeof tone, string> = {
      info: 'bg-slate-950/80 text-white/95',
      success: 'bg-slate-950/85 text-emerald-300',
      warn: 'bg-slate-950/85 text-amber-300',
      error: 'bg-slate-950/85 text-rose-300',
    };
    this.hudToast.textContent = message;
    this.hudToast.className = `px-3.5 py-1 rounded-full text-[11px] font-semibold tracking-wide ${toneClasses[tone]}`;
    this.toastTimeout = window.setTimeout(() => {
      this.hudToast.classList.add('hidden');
    }, 2200);
  }

  /**
   * High-frequency update strictly for the aid-station 4-table timing cursor while active.
   */
  public updateWaterPromptOnly(aidPrompt: AidStationPromptState): void {
    if (!aidPrompt.active) return;

    const tableKey = `${aidPrompt.stationIndex}|${aidPrompt.subTableIndex}|${aidPrompt.subTableStatus}|${aidPrompt.sweetStart.toFixed(3)}`;
    if (!this.prevPromptActive || tableKey !== this.prevPromptTableKey) {
      this.prevPromptActive = true;
      this.prevPromptTableKey = tableKey;

      this.hudWaterPrompt.classList.remove('hidden');
      this.hudWaterPrompt.classList.add('flex');

      const tableNum = aidPrompt.subTableIndex + 1;
      const lockedMiss = aidPrompt.subTableStatus === 'missed_press';
      this.waterTableLabel.textContent = `Bàn ${tableNum}/${aidPrompt.subTableCount}`;
      this.waterActionLabel.textContent = lockedMiss ? 'Đã trượt' : '[SPACE] Lấy nước';
      this.waterActionLabel.className = lockedMiss
        ? 'font-bold text-amber-300'
        : 'font-bold text-white';
      this.hudWaterPrompt.style.opacity = lockedMiss ? '0.52' : '1';

      if (lockedMiss) {
        this.touchWaterBtn.classList.add('hidden');
      } else {
        this.touchWaterBtn.classList.remove('hidden');
      }

      this.waterSweetZone.style.left = `${(aidPrompt.sweetStart * 100).toFixed(1)}%`;
      this.waterSweetZone.style.width = `${((aidPrompt.sweetEnd - aidPrompt.sweetStart) * 100).toFixed(1)}%`;
    }
    this.waterCursor.style.left = `${(aidPrompt.cursorPos * 100).toFixed(1)}%`;
  }

  public updateHud(params: {
    distanceM: number;
    raceTimeSec: number;
    rank: number;
    totalRunners: number;
    currentSpeedMps: number;
    stamina: number;
    fatigue: number;
    hydratedTimer: number;
    effort: EffortInfo;
    aeroZone: AeroZone;
    sensationTags: SensationTag[];
    heartRate: HeartRateSnapshot;
    aidWarning: { stationKm: string; metersLeft: number } | null;
    aidPrompt: AidStationPromptState;
  }): void {
    // 1. Round AMOLED GPS Watch (Dirty-checked DOM/SVG updates only on change)
    const distStr = Math.min(5, Math.max(0, params.distanceM / 1000)).toFixed(2);
    if (distStr !== this.prevDistStr) {
      this.prevDistStr = distStr;
      this.hudDistance.textContent = distStr;
    }

    const paceStr = formatPaceFromSpeed(params.currentSpeedMps);
    if (paceStr !== this.prevPaceStr) {
      this.prevPaceStr = paceStr;
      this.hudPace.textContent = paceStr;
    }

    const timeStr = formatTime(params.raceTimeSec);
    if (timeStr !== this.prevTimeStr) {
      this.prevTimeStr = timeStr;
      this.hudTime.textContent = timeStr;
    }

    const hr = params.heartRate;
    if (hr.currentHR !== this.prevHrVal) {
      this.prevHrVal = hr.currentHR;
      this.hudHrVal.textContent = String(hr.currentHR);

      // Bottom arc sweeps left (+56deg, Zone 1 Gray) -> right (-56deg, Zone 5 Red)
      const normArc = getHRNormalizedArcPosition(hr.currentHR);
      const angleStr = (56 - normArc * 112).toFixed(1);
      if (angleStr !== this.prevMarkerAngle) {
        this.prevMarkerAngle = angleStr;
        this.watchHrMarker.setAttribute('transform', `rotate(${angleStr} 100 100)`);
      }
    }

    if (hr.zone !== this.prevHrZone) {
      this.prevHrZone = hr.zone;
      this.watchHrIcon.setAttribute('fill', hr.zoneColor);
      for (let i = 0; i < 5; i++) {
        const isCurrent = hr.zone === i + 1;
        this.watchArcs[i].setAttribute('opacity', isCurrent ? '1' : '0.28');
        this.watchArcs[i].setAttribute('stroke-width', isCurrent ? '9' : '6.5');
      }
    }

    if (hr.isRedlining !== this.prevHrRedline) {
      this.prevHrRedline = hr.isRedlining;
      this.watchArcs[4].classList.toggle('hr-redline-pulse', hr.isRedlining);
      this.watchHrIcon.classList.toggle('hr-redline-pulse', hr.isRedlining);
    }

    // 2. Top-Center Compact Race Rank
    if (params.rank !== this.prevRank) {
      this.prevRank = params.rank;
      this.hudRank.textContent = String(params.rank);
    }
    if (params.totalRunners !== this.prevTotal) {
      this.prevTotal = params.totalRunners;
      this.hudTotal.textContent = String(params.totalRunners);
    }

    // 3. Bottom-Right Subjective Body Sensation Area (zero-allocation key check)
    const tags = params.sensationTags;
    const t0 = tags[0];
    const t1 = tags[1];
    const sensationKey = t1 ? `${t0.id}|${t1.id}` : t0 ? t0.id : '';
    if (sensationKey !== this.lastSensationKey) {
      this.lastSensationKey = sensationKey;
      let html = '';
      for (let i = 0; i < tags.length; i++) {
        const tag = tags[i];
        const cls =
          tag.id === 'side_stitch'
            ? 'text-rose-300'
            : tag.tone === 'positive'
              ? 'text-emerald-300'
              : tag.tone === 'negative'
                ? 'text-amber-300'
                : 'text-slate-200';
        if (i > 0) html += '<span class="text-white/35 mx-1.5">•</span>';
        html += `<span class="font-semibold ${cls}">${tag.label}</span>`;
      }
      this.hudSensationVal.innerHTML = html;
    }

    if (params.aeroZone !== this.prevAeroZone) {
      this.prevAeroZone = params.aeroZone;
      if (params.aeroZone === 'draft') {
        this.hudStaminaTrack.className =
          'w-full h-1.5 rounded-full bg-white/20 overflow-hidden transition-all duration-300 ring-1 ring-emerald-300/50';
      } else if (params.aeroZone === 'drag') {
        this.hudStaminaTrack.className =
          'w-full h-1.5 rounded-full bg-white/20 overflow-hidden transition-all duration-300 ring-1 ring-amber-300/50';
      } else {
        this.hudStaminaTrack.className =
          'w-full h-1.5 rounded-full bg-white/20 overflow-hidden transition-all duration-300';
      }
    }

    // Stamina bar (only write when integer % or color band changes)
    const stamPct = Math.round(params.stamina);
    if (stamPct !== this.prevStamPct) {
      this.prevStamPct = stamPct;
      this.hudStaminaVal.textContent = `${stamPct}%`;
      this.hudStaminaBar.style.width = `${stamPct}%`;
      const stamBand = stamPct <= 18 ? 0 : stamPct <= 35 ? 1 : 2;
      if (stamBand !== this.prevStamBand) {
        this.prevStamBand = stamBand;
        if (stamBand === 0) {
          this.hudStaminaBar.className = 'h-full rounded-full bg-rose-400 transition-[width,background-color] duration-100';
          this.hudStaminaVal.className = 'font-bold tabular-nums text-rose-300';
        } else if (stamBand === 1) {
          this.hudStaminaBar.className = 'h-full rounded-full bg-amber-300 transition-[width,background-color] duration-100';
          this.hudStaminaVal.className = 'font-bold tabular-nums text-amber-200';
        } else {
          this.hudStaminaBar.className = 'h-full rounded-full bg-white/95 transition-[width,background-color] duration-100';
          this.hudStaminaVal.className = 'font-bold tabular-nums text-white';
        }
      }
    }

    // Muscle Fatigue bar
    const fatPct = Math.round(params.fatigue);
    if (fatPct !== this.prevFatPct) {
      this.prevFatPct = fatPct;
      this.hudFatigueVal.textContent = `${fatPct}%`;
      this.hudFatigueBar.style.width = `${fatPct}%`;
      const fatBand = fatPct >= 82 ? 2 : fatPct >= 68 ? 1 : 0;
      if (fatBand !== this.prevFatBand) {
        this.prevFatBand = fatBand;
        if (fatBand === 2) {
          this.hudFatigueBar.className = 'h-full rounded-full bg-rose-400 transition-[width,background-color] duration-100';
          this.hudFatigueVal.className = 'font-bold tabular-nums text-rose-300';
        } else if (fatBand === 1) {
          this.hudFatigueBar.className = 'h-full rounded-full bg-amber-300 transition-[width,background-color] duration-100';
          this.hudFatigueVal.className = 'font-bold tabular-nums text-amber-200';
        } else {
          this.hudFatigueBar.className = 'h-full rounded-full bg-slate-300/90 transition-[width,background-color] duration-100';
          this.hudFatigueVal.className = 'font-bold tabular-nums text-white/85';
        }
      }
    }

    // Minimal physiological warning
    const warningMsg =
      params.effort.warning || (hr.isRedlining ? 'Quá ngưỡng đỏ! Nhả nhẹ Pace.' : '') || '';
    if (warningMsg !== this.prevWarning) {
      this.prevWarning = warningMsg;
      if (warningMsg) {
        this.hudPhysWarning.textContent = warningMsg;
        this.hudPhysWarning.classList.remove('hidden');
      } else {
        this.hudPhysWarning.classList.add('hidden');
      }
    }

    // Hydrated micro-badge
    const hydratedCeil = params.hydratedTimer > 0 ? Math.ceil(params.hydratedTimer) : 0;
    if (hydratedCeil !== this.prevHydratedCeil) {
      this.prevHydratedCeil = hydratedCeil;
      if (hydratedCeil > 0) {
        this.hudHydratedBadge.classList.remove('hidden');
        this.hudHydratedBadge.classList.add('inline-flex');
        this.hudHydratedTimer.textContent = `${hydratedCeil}s`;
      } else {
        this.hudHydratedBadge.classList.add('hidden');
        this.hudHydratedBadge.classList.remove('inline-flex');
      }
    }

    // Aid Station Approach Warning (< 200m)
    const aidText = params.aidWarning
      ? `Trạm nước ${params.aidWarning.stationKm}km: còn ${params.aidWarning.metersLeft}m — Áp sát làn phải`
      : '';
    if (aidText !== this.prevAidText) {
      this.prevAidText = aidText;
      if (aidText) {
        this.hudAidBanner.classList.remove('hidden');
        this.hudAidBanner.classList.add('flex');
        this.hudAidText.textContent = aidText;
      } else {
        this.hudAidBanner.classList.add('hidden');
        this.hudAidBanner.classList.remove('flex');
      }
    }

    // Water Grab Timing Prompt visibility
    if (params.aidPrompt.active) {
      this.updateWaterPromptOnly(params.aidPrompt);
    } else if (this.prevPromptActive) {
      this.prevPromptActive = false;
      this.hudWaterPrompt.classList.add('hidden');
      this.hudWaterPrompt.classList.remove('flex');
      this.touchWaterBtn.classList.add('hidden');
    }
  }

  public showFinishSummary(params: {
    rank: number;
    totalRunners: number;
    totalTimeSec: number;
    waterSuccessCount: number;
    avgHR: number;
    maxHR: number;
    splits: SplitRecord[];
    standings: LeaderboardEntry[];
    isOnlineLeaderboard: boolean;
    raceMetaLabel?: string;
  }): void {
    this.hudEl.classList.add('hidden');
    this.finishScreenEl.classList.remove('hidden');
    this.finishScreenEl.classList.add('flex');

    if (params.raceMetaLabel) {
      this.finishRaceMeta.textContent = params.raceMetaLabel;
      this.finishRaceMeta.classList.remove('hidden');
    } else {
      this.finishRaceMeta.classList.add('hidden');
    }

    this.finishRank.textContent = `#${params.rank} / ${params.totalRunners}`;
    this.finishTime.textContent = formatTime(params.totalTimeSec);
    const avgPaceSec = params.totalTimeSec / 5;
    this.finishAvgPace.textContent = `${formatPaceSeconds(avgPaceSec)}`;
    this.finishAvgHr.textContent = `${params.avgHR} bpm`;
    this.finishMaxHr.textContent = `${params.maxHR} bpm`;
    this.finishWater.textContent = `${params.waterSuccessCount} / 3`;

    this.finishSplitsBody.innerHTML = params.splits
      .map(
        (s) => `
      <tr>
        <td class="py-1.5 px-3 font-extrabold text-slate-800">Km ${s.km}</td>
        <td class="py-1.5 px-3 text-right font-black text-emerald-600">${formatPaceSeconds(s.splitTimeSec)} /km</td>
        <td class="py-1.5 px-3 text-right font-semibold text-slate-500">${formatTime(s.cumulativeTimeSec)}</td>
      </tr>`
      )
      .join('');

    this.finishLbSource.textContent = params.isOnlineLeaderboard
      ? 'Kết quả phòng Online (Cập nhật trực tiếp)'
      : 'Bấm vào dòng Bot để xem IQ';

    // Render full standings table with Rank | Name | Tier | Time | Avg Pace + click-to-toggle IQ detail
    this.finishLeaderboard.innerHTML = '';
    params.standings.forEach((entry, idx) => {
      const tr = document.createElement('tr');
      const isBotWithMeta = Boolean(entry.isAI && entry.tier);
      const highlight = entry.isPlayer
        ? 'bg-emerald-100/90 text-emerald-950 font-black'
        : entry.isRemote
          ? 'bg-sky-50/90 text-sky-950 font-bold'
          : isBotWithMeta
            ? 'hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer'
            : 'text-slate-700 font-semibold';
      tr.className = highlight;

      let tierBadgeHtml = '<span class="text-[10px] text-slate-400">—</span>';
      if (entry.isPlayer) {
        tierBadgeHtml =
          '<span class="inline-block px-1.5 py-0.5 rounded-md border border-emerald-500 bg-emerald-200/80 text-emerald-900 text-[9px] font-black uppercase">Bạn</span>';
      } else if (entry.isRemote) {
        tierBadgeHtml =
          '<span class="inline-block px-1.5 py-0.5 rounded-md border border-sky-500 bg-sky-100 text-sky-900 text-[9px] font-black whitespace-nowrap">Người chơi</span>';
      } else if (entry.tier) {
        const tierSpec = BOT_TIERS[entry.tier];
        tierBadgeHtml = `<span class="inline-block px-1.5 py-0.5 rounded-md border ${tierSpec.badgeClass} text-[9px] font-black whitespace-nowrap">${tierSpec.label}</span>`;
      }

      const goldenBadgeHtml = entry.isGoldenContender
        ? '<span class="inline-block ml-1 px-1.5 py-0.5 rounded bg-amber-300/90 border border-amber-600 text-amber-950 text-[8.5px] font-black whitespace-nowrap align-middle">★ Gương mặt vàng</span>'
        : '';

      const vo2CellHtml =
        entry.vo2max !== undefined
          ? `<td class="py-1.5 px-1.5 text-right font-extrabold text-indigo-700 tabular-nums">${entry.vo2max.toFixed(1)}</td>`
          : '<td class="py-1.5 px-1.5 text-right text-slate-400">—</td>';

      tr.innerHTML = `
        <td class="py-1.5 px-2 text-slate-500 font-black">#${idx + 1}</td>
        <td class="py-1.5 px-2"><div class="flex flex-wrap items-center gap-0.5"><span class="max-w-[96px] truncate">${entry.name}${entry.isPlayer ? ' (Bạn)' : ''}</span>${goldenBadgeHtml}</div></td>
        <td class="py-1.5 px-1.5 text-center">${tierBadgeHtml}</td>
        ${vo2CellHtml}
        <td class="py-1.5 px-2 text-right font-black text-slate-900">${formatTime(entry.finishTimeSec)}</td>
        <td class="py-1.5 px-2 text-right text-slate-500 font-bold">${formatPaceSeconds(entry.avgPaceSecPerKm)}</td>
      `;
      this.finishLeaderboard.appendChild(tr);

      // Expandable IQ, Pack, 6-Skill Loadout & Post-Race Incident detail row on click for Bot entries
      if (isBotWithMeta && entry.traitSummary) {
        const detailTr = document.createElement('tr');
        detailTr.className = 'hidden bg-slate-50 text-[10px] text-slate-600';
        const packHtml = entry.packSummary
          ? `<span class="inline-block ml-1.5 px-1.5 py-0.5 rounded bg-sky-100 border border-sky-300 text-sky-900 font-extrabold">${entry.packSummary}</span>`
          : '';
        const personalityHtml = entry.personalitySummary
          ? `<span class="inline-block ml-1.5 px-1.5 py-0.5 rounded bg-violet-100 border border-violet-300 text-violet-900 font-extrabold">${entry.personalitySummary}</span>`
          : '';
        const specialRoleHtml = entry.specialRoleTag
          ? entry.specialRoleTag === 'Đầu đàn giải nhỏ'
            ? `<span class="inline-block ml-1.5 px-1.5 py-0.5 rounded bg-emerald-100 border border-emerald-300 text-emerald-900 font-extrabold">${entry.specialRoleTag}</span>`
            : `<span class="inline-block ml-1.5 px-1.5 py-0.5 rounded bg-orange-100 border border-orange-300 text-orange-900 font-extrabold">${entry.specialRoleTag}</span>`
          : '';
        const incidentHtml = entry.incidentSummary
          ? `<span class="inline-block ml-1.5 px-1.5 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-900 font-extrabold">${entry.incidentSummary}</span>`
          : '';
        const skillLineHtml = entry.skillSummary
          ? `<div class="mt-0.5 pl-3 text-[9.5px] text-slate-500 font-semibold">${entry.skillSummary}</div>`
          : '';
        detailTr.innerHTML = `
          <td colspan="6" class="py-1.5 px-3 font-semibold border-t border-slate-100">
            <div class="flex flex-wrap items-center gap-y-0.5">
              <span class="text-slate-400 mr-1">↳</span>
              <span>${entry.traitSummary}</span>${packHtml}${personalityHtml}${specialRoleHtml}${incidentHtml}
            </div>
            ${skillLineHtml}
          </td>
        `;
        this.finishLeaderboard.appendChild(detailTr);
        tr.addEventListener('click', () => {
          detailTr.classList.toggle('hidden');
        });
      }
    });

    // Keep unused import check clean if BOT_TOURNAMENTS isn't referenced elsewhere
    void BOT_TOURNAMENTS;
  }
}
