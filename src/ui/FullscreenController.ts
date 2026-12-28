/**
 * Manages Mobile-Only Fullscreen Prompt (with iOS Safari fallback)
 * and Universal Small Corner Fullscreen Toggle Icon (Desktop + Mobile).
 * Strictly zero backdrop-filter and lightweight event handling.
 */
interface FullscreenElementExt extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface FullscreenDocumentExt extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

export class FullscreenController {
  private readonly promptEl = document.getElementById('fullscreen-prompt')!;
  private readonly promptMsg = document.getElementById('fullscreen-prompt-msg')!;
  private readonly btnEnter = document.getElementById('btn-fs-enter')!;
  private readonly btnSkip = document.getElementById('btn-fs-skip')!;
  private readonly btnToggle = document.getElementById('btn-fullscreen-toggle')!;
  private readonly iconExpand = document.getElementById('fs-icon-expand')!;
  private readonly iconCompress = document.getElementById('fs-icon-compress')!;

  private dismissedInSession = false;
  private readonly isMobileDevice: boolean;
  private readonly supportsFullscreenApi: boolean;

  constructor() {
    this.isMobileDevice = this.detectMobileTouchDevice();
    const docEl = document.documentElement as FullscreenElementExt;
    this.supportsFullscreenApi =
      typeof docEl.requestFullscreen === 'function' ||
      typeof docEl.webkitRequestFullscreen === 'function';

    this.bindEvents();
    this.updateToggleIcon();
    this.evaluatePromptVisibility();
  }

  private detectMobileTouchDevice(): boolean {
    const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    const minScreen = Math.min(window.screen.width || window.innerWidth, window.screen.height || window.innerHeight);
    const mobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
    return (coarse && minScreen <= 920) || (mobileUa && minScreen <= 920);
  }

  private isFullscreenActive(): boolean {
    const doc = document as FullscreenDocumentExt;
    return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
  }

  private isStandalonePWA(): boolean {
    const nav = navigator as Navigator & { standalone?: boolean };
    return (
      window.matchMedia?.('(display-mode: standalone)').matches ||
      window.matchMedia?.('(display-mode: fullscreen)').matches ||
      Boolean(nav.standalone)
    );
  }

  private bindEvents(): void {
    this.btnEnter.addEventListener('click', () => {
      if (!this.supportsFullscreenApi) {
        this.dismissPrompt();
        return;
      }
      this.requestFullscreenAndLock();
    });

    this.btnSkip.addEventListener('click', () => {
      this.dismissPrompt();
    });

    this.btnToggle.addEventListener('click', () => {
      if (this.isFullscreenActive()) {
        this.exitFullscreen();
      } else if (this.supportsFullscreenApi) {
        this.requestFullscreenAndLock();
      } else {
        // On iOS Safari, tapping the icon opens the helpful Add-to-Home-Screen hint
        this.showIosFallbackPrompt();
      }
    });

    const onFsChange = () => {
      this.updateToggleIcon();
      if (this.isFullscreenActive()) {
        this.hidePrompt();
      }
    };

    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    window.addEventListener('resize', () => this.evaluatePromptVisibility());
    window.addEventListener('orientationchange', () => {
      window.setTimeout(() => this.evaluatePromptVisibility(), 150);
    });
  }

  private async requestFullscreenAndLock(): Promise<void> {
    const docEl = document.documentElement as FullscreenElementExt;
    try {
      if (typeof docEl.requestFullscreen === 'function') {
        await docEl.requestFullscreen();
      } else if (typeof docEl.webkitRequestFullscreen === 'function') {
        await docEl.webkitRequestFullscreen();
      }
      try {
        const orient = screen.orientation as ScreenOrientation & {
          lock?: (orientation: string) => Promise<void>;
        };
        orient?.lock?.('landscape')?.catch(() => {});
      } catch {
        // Orientation lock is optional and unsupported on some browsers
      }
      this.hidePrompt();
    } catch {
      // Fallback gracefully on restricted browsers (e.g., iOS Safari / WebViews)
      this.showIosFallbackPrompt();
    }
  }

  private exitFullscreen(): void {
    const doc = document as FullscreenDocumentExt;
    try {
      if (typeof doc.exitFullscreen === 'function') {
        doc.exitFullscreen().catch(() => {});
      } else if (typeof doc.webkitExitFullscreen === 'function') {
        doc.webkitExitFullscreen();
      }
    } catch {
      // Ignore exit errors
    }
  }

  private showIosFallbackPrompt(): void {
    this.promptMsg.textContent =
      'Trên iPhone/Safari: chọn Chia sẻ → Thêm vào Màn hình chính để chơi toàn màn hình không thanh địa chỉ.';
    this.btnEnter.textContent = 'Vào chơi ngay';
    this.btnSkip.classList.add('hidden');
    this.promptEl.classList.remove('hidden');
    this.promptEl.classList.add('flex');
  }

  private dismissPrompt(): void {
    this.dismissedInSession = true;
    this.hidePrompt();
  }

  private hidePrompt(): void {
    this.promptEl.classList.add('hidden');
    this.promptEl.classList.remove('flex');
  }

  private evaluatePromptVisibility(): void {
    // Desktop NEVER gets the fullscreen modal prompt
    if (!this.isMobileDevice) {
      this.hidePrompt();
      return;
    }

    // Wait until rotated to landscape (portrait guard owns portrait orientation)
    const isLandscape = window.innerWidth > window.innerHeight;
    if (!isLandscape || this.dismissedInSession || this.isFullscreenActive() || this.isStandalonePWA()) {
      this.hidePrompt();
      return;
    }

    if (!this.supportsFullscreenApi) {
      this.showIosFallbackPrompt();
    } else {
      this.promptMsg.textContent =
        'Mở toàn màn hình để ẩn thanh trình duyệt, giúp quan sát đường chạy 5km và mặt đồng hồ rõ nét hơn.';
      this.btnEnter.textContent = 'Mở toàn màn hình';
      this.btnSkip.classList.remove('hidden');
      this.promptEl.classList.remove('hidden');
      this.promptEl.classList.add('flex');
    }
  }

  private updateToggleIcon(): void {
    const active = this.isFullscreenActive();
    this.iconExpand.classList.toggle('hidden', active);
    this.iconCompress.classList.toggle('hidden', !active);
    this.btnToggle.title = active ? 'Thoát toàn màn hình' : 'Toàn màn hình';
  }
}
