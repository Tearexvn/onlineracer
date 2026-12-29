import {
  BODY_TYPES,
  BOT_TOURNAMENTS,
  DEFAULT_RACE_CONFIG,
  DEFAULT_RUNNER_PROFILE,
  DISTANCES,
  EVENTS,
  GEAR_CATEGORIES,
} from '../config/catalogs';
import { isFirebaseConfigured } from '../firebaseConfig';
import {
  AppScreenState,
  BotTournamentId,
  GearSlotKey,
  RaceConfig,
  RaceMode,
  RunnerProfile,
} from '../types';

const STORAGE_KEY_PROFILE = 'raceonline_runner_profile_v1';

export interface MenuCallbacks {
  onScreenChange: (state: AppScreenState) => void;
  onProfileChange: (profile: RunnerProfile) => void;
  onLaunchRace: (profile: RunnerProfile, config: RaceConfig) => void;
  onQuickMatch: (profile: RunnerProfile) => void;
  onCancelMatchmaking: () => void;
}

export class MenuController {
  private readonly screenMainMenu = document.getElementById('screen-main-menu')!;
  private readonly screenCustomize = document.getElementById('screen-customize')!;
  private readonly screenModeSelect = document.getElementById('screen-mode-select')!;
  private readonly screenRaceSetup = document.getElementById('screen-race-setup')!;
  private readonly screenMatchmaking = document.getElementById('screen-matchmaking')!;

  // Main Menu elements
  private readonly menuRunnerName = document.getElementById('menu-runner-name')!;
  private readonly menuGearSummary = document.getElementById('menu-gear-summary')!;
  private readonly nameEditPopover = document.getElementById('name-edit-popover')!;
  private readonly playerNameInput = document.getElementById('player-name-input') as HTMLInputElement;
  private readonly menuServerDot = document.getElementById('menu-server-dot')!;
  private readonly menuServerText = document.getElementById('menu-server-text')!;
  private readonly btnQuickMatch = document.getElementById('btn-menu-quick-match') as HTMLButtonElement;
  private readonly menuQuickMatchSub = document.getElementById('menu-quick-match-sub')!;

  // Customize elements
  private readonly customizeSlotList = document.getElementById('customize-slot-list')!;
  private readonly customizeCategoryLabel = document.getElementById('customize-category-label')!;
  private readonly customizeItemName = document.getElementById('customize-item-name')!;
  private readonly customizeItemBadge = document.getElementById('customize-item-badge')!;
  private readonly customizeItemIndex = document.getElementById('customize-item-index')!;
  private readonly customizeBodyList = document.getElementById('customize-body-list')!;

  // Mode Select elements
  private readonly modeOnlinePill = document.getElementById('mode-online-pill')!;
  private readonly modeServerDot = document.getElementById('mode-server-dot')!;
  private readonly modeServerText = document.getElementById('mode-server-text')!;

  private serverOnline = false;

  // Race Setup elements
  private readonly setupModeTitle = document.getElementById('setup-mode-title')!;
  private readonly setupBotRow = document.getElementById('setup-bot-row')!;
  private readonly setupBotDesc = document.getElementById('setup-bot-desc')!;
  private readonly setupTournamentList = document.getElementById('setup-tournament-list')!;
  private readonly setupOnlineRow = document.getElementById('setup-online-row')!;
  private readonly setupOnlineStatus = document.getElementById('setup-online-status')!;
  private readonly setupRoomInput = document.getElementById('setup-room-input') as HTMLInputElement;
  private readonly setupDistanceList = document.getElementById('setup-distance-list')!;
  private readonly setupEventList = document.getElementById('setup-event-list')!;
  private readonly btnSetupLaunch = document.getElementById('btn-setup-launch')!;

  // Matchmaking elements
  private readonly matchmakingBadge = document.getElementById('matchmaking-badge')!;
  private readonly matchmakingHeadline = document.getElementById('matchmaking-headline')!;
  private readonly matchmakingTimer = document.getElementById('matchmaking-timer')!;
  private readonly matchmakingProgress = document.getElementById('matchmaking-progress')!;
  private readonly matchmakingRoom = document.getElementById('matchmaking-room')!;
  private readonly matchmakingPlayers = document.getElementById('matchmaking-players')!;
  private readonly matchmakingRoster = document.getElementById('matchmaking-roster')!;
  private readonly matchmakingNote = document.getElementById('matchmaking-note')!;
  private prevMatchmakingRosterKey = '';

  public runnerProfile: RunnerProfile;
  public raceConfig: RaceConfig;

  private activeGearSlot: GearSlotKey = 'headId';
  private browsedItemIndex = 0;

  constructor(private readonly callbacks: MenuCallbacks) {
    this.runnerProfile = this.loadProfile();
    this.raceConfig = { ...DEFAULT_RACE_CONFIG };

    this.playerNameInput.value = this.runnerProfile.name;
    this.setupRoomInput.value = this.raceConfig.roomId;

    this.bindEvents();
    this.renderMainMenu();
    this.renderOnlineStatus();
  }

  private loadProfile(): RunnerProfile {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_PROFILE);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<RunnerProfile>;
        return {
          name: (parsed.name || DEFAULT_RUNNER_PROFILE.name).trim().slice(0, 18) || 'Runner VN',
          bodyTypeId: parsed.bodyTypeId || DEFAULT_RUNNER_PROFILE.bodyTypeId,
          gear: {
            headId: parsed.gear?.headId || DEFAULT_RUNNER_PROFILE.gear.headId,
            topId: parsed.gear?.topId || DEFAULT_RUNNER_PROFILE.gear.topId,
            bottomId: parsed.gear?.bottomId || DEFAULT_RUNNER_PROFILE.gear.bottomId,
            shoesId: parsed.gear?.shoesId || DEFAULT_RUNNER_PROFILE.gear.shoesId,
          },
        };
      }
    } catch {
      // Ignore storage access errors
    }
    return {
      name: DEFAULT_RUNNER_PROFILE.name,
      bodyTypeId: DEFAULT_RUNNER_PROFILE.bodyTypeId,
      gear: { ...DEFAULT_RUNNER_PROFILE.gear },
    };
  }

  private saveProfile(): void {
    try {
      localStorage.setItem(STORAGE_KEY_PROFILE, JSON.stringify(this.runnerProfile));
    } catch {
      // Ignore quota errors
    }
  }

  private bindEvents(): void {
    // Quick Inline Name Edit on Main Menu
    document.getElementById('btn-edit-name')!.addEventListener('click', () => {
      const isHidden = this.nameEditPopover.classList.contains('hidden');
      if (isHidden) {
        this.playerNameInput.value = this.runnerProfile.name;
        this.nameEditPopover.classList.remove('hidden');
        this.nameEditPopover.classList.add('flex');
        this.playerNameInput.focus();
        this.playerNameInput.select();
      } else {
        this.commitNameEdit();
      }
    });

    document.getElementById('btn-save-name')!.addEventListener('click', () => {
      this.commitNameEdit();
    });

    this.playerNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        this.commitNameEdit();
      } else if (e.key === 'Escape') {
        this.nameEditPopover.classList.add('hidden');
        this.nameEditPopover.classList.remove('flex');
      }
    });

    // Main Menu Primary Buttons
    this.btnQuickMatch.addEventListener('click', () => {
      if (!this.serverOnline) return;
      this.closeNamePopover();
      this.callbacks.onQuickMatch({
        ...this.runnerProfile,
        gear: { ...this.runnerProfile.gear },
      });
    });

    document.getElementById('btn-menu-start')!.addEventListener('click', () => {
      this.closeNamePopover();
      this.showScreen('MODE_SELECT');
    });

    document.getElementById('btn-menu-customize')!.addEventListener('click', () => {
      this.closeNamePopover();
      this.activeGearSlot = 'headId';
      this.syncBrowsedIndexToEquipped();
      this.renderCustomize();
      this.showScreen('CUSTOMIZE');
    });

    // Customize Controls
    document.getElementById('btn-customize-back')!.addEventListener('click', () => {
      this.renderMainMenu();
      this.showScreen('MAIN_MENU');
    });
    document.getElementById('btn-customize-prev')!.addEventListener('click', () => this.stepGearItem(-1));
    document.getElementById('btn-customize-next')!.addEventListener('click', () => this.stepGearItem(1));

    // Mode Select (Step 1)
    document.getElementById('btn-mode-back')!.addEventListener('click', () => {
      this.showScreen('MAIN_MENU');
    });

    document.getElementById('btn-select-online')!.addEventListener('click', () => {
      this.enterRaceSetup('online');
    });

    document.getElementById('btn-select-bot')!.addEventListener('click', () => {
      this.enterRaceSetup('bot');
    });

    // Race Setup (Step 2)
    document.getElementById('btn-setup-back')!.addEventListener('click', () => {
      this.showScreen('MODE_SELECT');
    });

    this.setupRoomInput.addEventListener('input', () => {
      this.raceConfig.roomId = this.setupRoomInput.value.trim().slice(0, 18) || DEFAULT_RACE_CONFIG.roomId;
    });

    this.btnSetupLaunch.addEventListener('click', () => {
      this.raceConfig.roomId = this.setupRoomInput.value.trim().slice(0, 18) || DEFAULT_RACE_CONFIG.roomId;
      this.callbacks.onLaunchRace(
        { ...this.runnerProfile, gear: { ...this.runnerProfile.gear } },
        { ...this.raceConfig }
      );
    });

    // Matchmaking Cancel
    document.getElementById('btn-cancel-matchmaking')!.addEventListener('click', () => {
      this.callbacks.onCancelMatchmaking();
    });
  }

  private closeNamePopover(): void {
    this.nameEditPopover.classList.add('hidden');
    this.nameEditPopover.classList.remove('flex');
  }

  private commitNameEdit(): void {
    const clean = this.playerNameInput.value.trim().slice(0, 18) || DEFAULT_RUNNER_PROFILE.name;
    this.runnerProfile.name = clean;
    this.playerNameInput.value = clean;
    this.saveProfile();
    this.renderMainMenu();
    this.callbacks.onProfileChange({ ...this.runnerProfile, gear: { ...this.runnerProfile.gear } });
    this.closeNamePopover();
  }

  private renderMainMenu(): void {
    this.menuRunnerName.textContent = this.runnerProfile.name;
    const body = BODY_TYPES.find((b) => b.id === this.runnerProfile.bodyTypeId) || BODY_TYPES[0];
    this.menuGearSummary.textContent = `${body.name} • Trang bị cơ bản`;
  }

  public setServerOnline(online: boolean): void {
    this.serverOnline = online;
    this.renderOnlineStatus();
  }

  private renderOnlineStatus(): void {
    const label = this.serverOnline ? 'Server: Online' : 'Server: Offline';
    const dotClass = this.serverOnline
      ? 'w-2 h-2 rounded-full bg-emerald-400 shrink-0'
      : 'w-2 h-2 rounded-full bg-rose-500 shrink-0';

    if (this.menuServerText.textContent !== label) {
      this.menuServerText.textContent = label;
    }
    if (this.menuServerDot.className !== dotClass) {
      this.menuServerDot.className = dotClass;
    }

    if (this.modeServerText.textContent !== label) {
      this.modeServerText.textContent = label;
    }
    if (this.modeServerDot.className !== dotClass) {
      this.modeServerDot.className = dotClass;
    }

    if (this.serverOnline) {
      this.btnQuickMatch.disabled = false;
      this.btnQuickMatch.classList.remove('opacity-60', 'cursor-not-allowed');
      this.btnQuickMatch.classList.add('cursor-pointer');
      this.menuQuickMatchSub.textContent = 'Online • Tối đa 15 người + Bot (Quy mô TB)';
      this.modeOnlinePill.textContent = 'Server Online';
      this.setupOnlineStatus.textContent =
        'Đã kết nối Firebase (Singapore) — Chờ ghép người chơi thật 10 giây.';
    } else if (isFirebaseConfigured()) {
      this.btnQuickMatch.disabled = true;
      this.btnQuickMatch.classList.add('opacity-60', 'cursor-not-allowed');
      this.btnQuickMatch.classList.remove('cursor-pointer');
      this.menuQuickMatchSub.textContent = 'Server Offline — Chơi đơn Đấu Bot bên dưới';
      this.modeOnlinePill.textContent = 'Offline Fallback';
      this.setupOnlineStatus.textContent =
        'Mất kết nối máy chủ — Vẫn có thể chạy bình thường với dàn Bot tự lấp phòng.';
    } else {
      this.btnQuickMatch.disabled = true;
      this.btnQuickMatch.classList.add('opacity-60', 'cursor-not-allowed');
      this.btnQuickMatch.classList.remove('cursor-pointer');
      this.menuQuickMatchSub.textContent = 'Cần kết nối Server Online';
      this.modeOnlinePill.textContent = 'Ghép phòng 10s';
      this.setupOnlineStatus.textContent =
        'Chưa điền key Firebase — Chờ 10s và tự lấp đầy bằng Bot khi xuất phát.';
    }
  }

  // ---------------- CUSTOMIZE RENDERING ----------------

  private syncBrowsedIndexToEquipped(): void {
    const cat = GEAR_CATEGORIES.find((c) => c.slot === this.activeGearSlot) || GEAR_CATEGORIES[0];
    const equippedId = this.runnerProfile.gear[this.activeGearSlot];
    const idx = cat.items.findIndex((i) => i.id === equippedId);
    this.browsedItemIndex = idx >= 0 ? idx : 0;
  }

  private stepGearItem(delta: number): void {
    const cat = GEAR_CATEGORIES.find((c) => c.slot === this.activeGearSlot) || GEAR_CATEGORIES[0];
    this.browsedItemIndex = (this.browsedItemIndex + delta + cat.items.length) % cat.items.length;
    this.renderCustomizeCarousel();
  }

  private renderCustomize(): void {
    // 1. Left column: Head -> Top -> Bottom -> Shoes
    this.customizeSlotList.innerHTML = '';
    for (const cat of GEAR_CATEGORIES) {
      const equippedId = this.runnerProfile.gear[cat.slot];
      const equipped = cat.items.find((i) => i.id === equippedId) || cat.items[0];
      const active = cat.slot === this.activeGearSlot;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.gearSlot = cat.slot;
      btn.className = active
        ? 'w-full text-left px-3 py-2 sm:py-2.5 rounded-2xl bg-orange-500 text-white border-2 border-slate-900 shadow-[0_4px_0_#0f172a] cursor-pointer transition'
        : 'w-full text-left px-3 py-2 sm:py-2.5 rounded-2xl bg-white/95 hover:bg-slate-50 text-slate-900 border-2 border-slate-900 shadow-[0_3px_0_#0f172a] cursor-pointer transition';

      btn.innerHTML = `
        <div class="text-[10px] font-black uppercase tracking-wider ${active ? 'text-orange-100' : 'text-slate-500'}">${cat.label}</div>
        <div class="text-xs sm:text-sm font-black truncate mt-0.5">${equipped.name}</div>
      `;

      btn.addEventListener('click', () => {
        this.activeGearSlot = cat.slot;
        this.syncBrowsedIndexToEquipped();
        this.renderCustomize();
      });
      this.customizeSlotList.appendChild(btn);
    }

    // 2. Top carousel indicator
    this.renderCustomizeCarousel();

    // 3. Bottom Body Type Row directly under runner's feet
    this.customizeBodyList.innerHTML = '';
    for (const bt of BODY_TYPES) {
      const active = bt.id === this.runnerProfile.bodyTypeId && !bt.locked;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.disabled = bt.locked;
      btn.className = active
        ? 'px-2 py-1.5 rounded-xl bg-emerald-500 text-white border-2 border-slate-900 shadow-[0_3px_0_#0f172a] flex flex-col items-center justify-center cursor-pointer'
        : 'px-2 py-1.5 rounded-xl bg-white/85 text-slate-500 border-2 border-slate-900/50 flex flex-col items-center justify-center opacity-80 cursor-not-allowed';

      btn.innerHTML = `
        <span class="text-[11px] sm:text-xs font-black leading-tight">${bt.name}</span>
        ${
          bt.locked
            ? `<span class="mt-0.5 text-[9px] font-black uppercase px-1.5 rounded bg-amber-300 text-slate-900 border border-slate-900/40">${bt.badge || 'Sắp mở'}</span>`
            : `<span class="mt-0.5 text-[9px] font-extrabold text-emerald-100">Đang chọn</span>`
        }
      `;
      this.customizeBodyList.appendChild(btn);
    }
  }

  private renderCustomizeCarousel(): void {
    const cat = GEAR_CATEGORIES.find((c) => c.slot === this.activeGearSlot) || GEAR_CATEGORIES[0];
    const item = cat.items[this.browsedItemIndex] || cat.items[0];

    this.customizeCategoryLabel.textContent = cat.label;
    this.customizeItemName.textContent = item.name;
    this.customizeItemIndex.textContent = `${this.browsedItemIndex + 1}/${cat.items.length}`;

    if (item.locked) {
      this.customizeItemBadge.textContent = `🔒 ${item.badge || 'Sắp mở'}`;
      this.customizeItemBadge.classList.remove('hidden');
    } else {
      this.customizeItemBadge.classList.add('hidden');
    }
  }

  // ---------------- RACE SETUP RENDERING ----------------

  private enterRaceSetup(mode: RaceMode): void {
    this.raceConfig.mode = mode;
    this.renderRaceSetup();
    this.showScreen('RACE_SETUP');
  }

  private renderRaceSetup(): void {
    const isBot = this.raceConfig.mode === 'bot';

    this.setupModeTitle.textContent = isBot ? 'Thiết lập • Đấu Bot' : 'Thiết lập • Online';

    if (isBot) {
      this.setupBotRow.classList.remove('hidden');
      this.setupBotRow.classList.add('flex');
      this.setupOnlineRow.classList.add('hidden');
      this.setupOnlineRow.classList.remove('flex');

      this.btnSetupLaunch.textContent = 'VÀO ĐƯỜNG ĐUA';
      this.btnSetupLaunch.className =
        'poly-btn-green rounded-2xl px-8 sm:px-12 py-3 sm:py-3.5 text-sm sm:text-lg font-black tracking-wide cursor-pointer min-w-[230px]';
    } else {
      this.setupBotRow.classList.add('hidden');
      this.setupBotRow.classList.remove('flex');
      this.setupOnlineRow.classList.remove('hidden');
      this.setupOnlineRow.classList.add('flex');

      this.btnSetupLaunch.textContent = 'TÌM PHÒNG';
      this.btnSetupLaunch.className =
        'poly-btn-sky rounded-2xl px-8 sm:px-12 py-3 sm:py-3.5 text-sm sm:text-lg font-black tracking-wide cursor-pointer min-w-[230px]';
    }

    // Bot Tournament 2-card row (Giải đấu Phong trào vs Giải đấu Chuyên nghiệp)
    const tournaments: BotTournamentId[] = ['amateur_race', 'pro_race'];
    this.setupTournamentList.innerHTML = '';
    for (const id of tournaments) {
      const spec = BOT_TOURNAMENTS[id];
      const active = this.raceConfig.tournamentId === id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.tournament = id;
      btn.className = active
        ? 'p-2.5 sm:p-3 rounded-2xl bg-orange-500 text-white border-2 border-slate-900 shadow-[0_4px_0_#0f172a] text-left cursor-pointer transition flex flex-col gap-0.5'
        : 'p-2.5 sm:p-3 rounded-2xl bg-white hover:bg-slate-50 text-slate-900 border-2 border-slate-900 shadow-[0_3px_0_#0f172a] text-left cursor-pointer transition flex flex-col gap-0.5';

      btn.innerHTML = `
        <div class="flex items-center justify-between gap-1.5">
          <span class="text-xs sm:text-sm font-black leading-tight">${spec.name}</span>
          <span class="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-black border ${
            active
              ? 'bg-orange-600/80 border-orange-200/70 text-white'
              : 'bg-slate-100 border-slate-900/30 text-slate-700'
          }">${spec.botCountLabel}</span>
        </div>
        <div class="text-[10px] sm:text-[11px] font-semibold leading-snug ${active ? 'text-orange-100' : 'text-slate-500'}">${spec.description}</div>
      `;
      btn.addEventListener('click', () => {
        this.raceConfig.tournamentId = id;
        this.renderRaceSetup();
      });
      this.setupTournamentList.appendChild(btn);
    }
    this.setupBotDesc.textContent = BOT_TOURNAMENTS[this.raceConfig.tournamentId].description;

    // Distance 2x2 grid
    this.setupDistanceList.innerHTML = '';
    for (const d of DISTANCES) {
      const active = d.distanceKm === this.raceConfig.distanceKm && !d.locked;
      const card = document.createElement('button');
      card.type = 'button';
      card.disabled = d.locked;
      card.className = active
        ? 'px-2.5 py-2 rounded-xl bg-emerald-500 text-white border-2 border-slate-900 shadow-[0_3px_0_#0f172a] text-left flex flex-col justify-between cursor-pointer'
        : 'px-2.5 py-2 rounded-xl bg-slate-100 text-slate-500 border-2 border-slate-900/35 text-left flex flex-col justify-between opacity-75 cursor-not-allowed';

      card.innerHTML = `
        <div class="flex items-center justify-between gap-1">
          <span class="text-xs sm:text-sm font-black">${d.name}</span>
          ${
            d.locked
              ? `<span class="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-300 text-slate-900">${d.badge || 'Sắp mở'}</span>`
              : `<span class="text-[10px] font-black text-emerald-100">✓</span>`
          }
        </div>
        <span class="text-[10px] font-semibold truncate ${active ? 'text-emerald-100' : 'text-slate-400'}">${d.subtitle}</span>
      `;
      this.setupDistanceList.appendChild(card);
    }

    // Event 2x2 grid
    this.setupEventList.innerHTML = '';
    for (const ev of EVENTS) {
      const active = ev.id === this.raceConfig.eventId && !ev.locked;
      const card = document.createElement('button');
      card.type = 'button';
      card.disabled = ev.locked;
      card.className = active
        ? 'px-2.5 py-2 rounded-xl bg-emerald-500 text-white border-2 border-slate-900 shadow-[0_3px_0_#0f172a] text-left flex flex-col justify-between cursor-pointer'
        : 'px-2.5 py-2 rounded-xl bg-slate-100 text-slate-500 border-2 border-slate-900/35 text-left flex flex-col justify-between opacity-75 cursor-not-allowed';

      card.innerHTML = `
        <div class="flex items-center justify-between gap-1">
          <span class="text-xs sm:text-sm font-black truncate">${ev.name}</span>
          ${
            ev.locked
              ? `<span class="shrink-0 text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-300 text-slate-900">${ev.badge || 'Sắp mở'}</span>`
              : `<span class="text-[10px] font-black text-emerald-100">✓</span>`
          }
        </div>
        <span class="text-[10px] font-semibold truncate ${active ? 'text-emerald-100' : 'text-slate-400'}">${ev.subtitle}</span>
      `;
      this.setupEventList.appendChild(card);
    }
  }

  // ---------------- SCREEN SWITCHING ----------------

  public showScreen(state: AppScreenState): void {
    const allOverlays = [
      this.screenMainMenu,
      this.screenCustomize,
      this.screenModeSelect,
      this.screenRaceSetup,
      this.screenMatchmaking,
    ];

    for (const el of allOverlays) {
      el.classList.add('hidden');
      el.classList.remove('flex');
    }

    if (state === 'MAIN_MENU') {
      this.renderMainMenu();
      this.screenMainMenu.classList.remove('hidden');
      this.screenMainMenu.classList.add('flex');
    } else if (state === 'CUSTOMIZE') {
      this.screenCustomize.classList.remove('hidden');
    } else if (state === 'MODE_SELECT') {
      this.screenModeSelect.classList.remove('hidden');
      this.screenModeSelect.classList.add('flex');
    } else if (state === 'RACE_SETUP') {
      this.screenRaceSetup.classList.remove('hidden');
      this.screenRaceSetup.classList.add('flex');
    } else if (state === 'MATCHMAKING') {
      this.screenMatchmaking.classList.remove('hidden');
      this.screenMatchmaking.classList.add('flex');
    }

    this.callbacks.onScreenChange(state);
  }

  public showMatchmaking(roomId: string, firebaseReady: boolean): void {
    this.matchmakingBadge.textContent = 'Đang tìm phòng Online';
    this.matchmakingHeadline.textContent = 'Đang chờ người chơi khác...';
    this.matchmakingRoom.textContent = roomId;
    this.matchmakingPlayers.textContent = '1 / 15';
    this.matchmakingTimer.textContent = '10';
    this.matchmakingProgress.style.width = '100%';
    this.matchmakingRoster.innerHTML = '';
    this.prevMatchmakingRosterKey = '';
    this.matchmakingNote.textContent = firebaseReady
      ? 'Đang chờ người chơi thật khác vào phòng. Hết 10 giây sẽ tự động lấp đầy bằng Bot.'
      : 'Chưa điền key Firebase — Hệ thống vẫn đếm ngược 10 giây và tự động lấp đầy bằng Bot.';

    this.showScreen('MATCHMAKING');
  }

  public showQuickMatchWaiting(): void {
    this.matchmakingBadge.textContent = 'Giải Phong trào • Quy mô Trung bình';
    this.matchmakingHeadline.textContent = 'Đang tìm phòng Quick Match...';
    this.matchmakingRoom.textContent = 'Đang kết nối...';
    this.matchmakingPlayers.textContent = '1 / 15';
    this.matchmakingTimer.textContent = '12';
    this.matchmakingProgress.style.width = '100%';
    this.matchmakingRoster.innerHTML = '';
    this.prevMatchmakingRosterKey = '';
    this.matchmakingNote.textContent =
      'Tất cả người chơi thật dùng chung 1 VO2max & 1 thời tiết/gió. Hết giờ chờ, Bot tự lấp đủ 25–30 VĐV.';

    this.showScreen('MATCHMAKING');
  }

  public updateQuickMatchWaiting(params: {
    roomId: string;
    secondsLeft: number;
    totalWaitSec: number;
    playerNames: string[];
    maxPlayers: number;
    isHost: boolean;
  }): void {
    const sec = Math.max(0, Math.ceil(params.secondsLeft));
    const count = Math.max(1, params.playerNames.length);
    this.matchmakingRoom.textContent = params.roomId;
    this.matchmakingHeadline.textContent = `Đang ghép trận: ${count} / ${params.maxPlayers} • Tự bắt đầu sau ${sec}s...`;
    this.matchmakingTimer.textContent = String(sec);
    this.matchmakingPlayers.textContent = `${count} / ${params.maxPlayers}`;
    const pct = Math.max(0, Math.min(100, (params.secondsLeft / Math.max(1, params.totalWaitSec)) * 100));
    this.matchmakingProgress.style.width = `${pct.toFixed(1)}%`;

    const rosterKey = params.playerNames.join('|');
    if (rosterKey !== this.prevMatchmakingRosterKey) {
      this.prevMatchmakingRosterKey = rosterKey;
      this.matchmakingRoster.innerHTML = '';
      for (let i = 0; i < params.playerNames.length; i++) {
        const pill = document.createElement('span');
        pill.className =
          'px-2 py-0.5 rounded-full bg-white border border-slate-300 text-[10px] font-bold text-slate-800';
        pill.textContent = params.playerNames[i];
        this.matchmakingRoster.appendChild(pill);
      }
    }
  }

  public updateMatchmaking(secondsLeft: number, totalHumanPlayers: number): void {
    const sec = Math.max(0, Math.ceil(secondsLeft));
    this.matchmakingTimer.textContent = String(sec);
    this.matchmakingHeadline.textContent = `Đang ghép phòng: ${totalHumanPlayers} / 15 • Xuất phát sau ${sec}s...`;
    const pct = Math.max(0, Math.min(100, (secondsLeft / 10) * 100));
    this.matchmakingProgress.style.width = `${pct.toFixed(1)}%`;
    this.matchmakingPlayers.textContent = `${totalHumanPlayers} / 15`;
  }
}
