import type { CaretRect, SurfaceAdapter } from '../adapters/types.js';
import type { EngineState, Mode } from '../engine/index.js';

const MODE_LABELS: Record<Mode, string> = {
  normal: 'NORMAL',
  insert: 'INSERT',
  visual: 'VISUAL',
  'visual-line': 'V-LINE',
};

const STYLES = `
  .badge {
    position: fixed;
    font: 600 11px/1 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    letter-spacing: 0.05em;
    padding: 4px 7px 5px;
    border-radius: 4px;
    background: #111827;
    color: #93c5fd;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35);
    white-space: nowrap;
    pointer-events: none;
    user-select: none;
  }
  .badge[data-mode="insert"] { color: #86efac; }
  .badge[data-mode="visual"], .badge[data-mode="visual-line"] { color: #fdba74; }
  .badge.bell { outline: 2px solid #f87171; }
  .cursor {
    position: fixed;
    background: rgba(96, 165, 250, 0.42);
    box-shadow: 0 0 0 1px rgba(59, 130, 246, 0.9);
    border-radius: 2px;
    pointer-events: none;
    mix-blend-mode: multiply;
  }
  .bar {
    position: fixed;
    font: 500 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    padding: 3px 8px;
    border-radius: 4px;
    background: rgba(17, 24, 39, 0.96);
    color: #f9fafb;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.3);
    white-space: pre;
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
    user-select: none;
  }
  .bar[data-kind="cmdline"] { color: #fde68a; }
  .bar[data-kind="note"] { color: #a7f3d0; }
  .toast {
    position: fixed;
    left: 50%;
    bottom: 20px;
    transform: translateX(-50%);
    max-width: min(560px, calc(100vw - 32px));
    padding: 8px 12px;
    border-radius: 6px;
    background: #111827;
    color: #f9fafb;
    font: 500 12px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
    pointer-events: none;
    user-select: none;
  }
  .flash {
    position: fixed;
    border-radius: 4px;
    background: rgba(34, 197, 94, 0.14);
    box-shadow: inset 0 0 0 2px rgba(34, 197, 94, 0.85);
    pointer-events: none;
    animation: vib-flash 0.18s ease-out;
  }
  @keyframes vib-flash {
    from { opacity: 1; }
    to { opacity: 0.2; }
  }
  @media (prefers-reduced-motion: reduce) {
    .flash { animation: none; }
  }
`;

function hide(element: HTMLElement): void {
  element.style.display = 'none';
}

export class Overlay {
  private readonly host: HTMLDivElement;
  private readonly badge: HTMLDivElement;
  private readonly cursor: HTMLDivElement;
  private readonly bar: HTMLDivElement;
  private readonly flash: HTMLDivElement;
  private readonly toast: HTMLDivElement;
  private visible = false;
  private flashTimer: number | null = null;
  private bellTimer: number | null = null;
  private toastTimer: number | null = null;

  constructor() {
    this.host = document.createElement('div');
    this.host.setAttribute('data-vib-overlay', '');
    const hostStyle = this.host.style;
    hostStyle.setProperty('all', 'initial');
    hostStyle.position = 'fixed';
    hostStyle.inset = '0';
    hostStyle.pointerEvents = 'none';
    hostStyle.zIndex = '2147483647';
    hostStyle.display = 'none';

    const shadow = this.host.attachShadow({ mode: 'open' });
    // Constructable stylesheet: not affected by page CSP style-src rules.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    shadow.adoptedStyleSheets = [sheet];

    this.flash = document.createElement('div');
    this.flash.className = 'flash';
    this.cursor = document.createElement('div');
    this.cursor.className = 'cursor';
    this.badge = document.createElement('div');
    this.badge.className = 'badge';
    this.bar = document.createElement('div');
    this.bar.className = 'bar';
    this.toast = document.createElement('div');
    this.toast.className = 'toast';
    this.toast.setAttribute('role', 'status');

    hide(this.flash);
    hide(this.cursor);
    hide(this.badge);
    hide(this.bar);
    hide(this.toast);
    shadow.append(this.flash, this.cursor, this.badge, this.bar, this.toast);
    (document.documentElement ?? document.body).appendChild(this.host);
  }

  /** Transient bottom-center hint (used for Tier 4 unsupported editors). */
  showToast(text: string): void {
    this.toast.textContent = text;
    this.toast.style.display = 'block';
    this.host.style.display = 'block';
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastTimer = null;
      hide(this.toast);
      if (!this.visible) this.host.style.display = 'none';
    }, 3500);
  }

  get isVisible(): boolean {
    return this.visible;
  }

  /** Mode badge text currently rendered (for tests/diagnostics). */
  get badgeText(): string {
    return this.badge.textContent ?? '';
  }

  update(adapter: SurfaceAdapter, state: EngineState, pendingLabel: string, note: string | null): void {
    if (!adapter.element.isConnected) {
      this.hide();
      return;
    }
    if (!this.visible) {
      this.visible = true;
      this.host.style.display = 'block';
    }

    const fieldRect = adapter.getFieldRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    // --- Mode badge ---
    this.badge.textContent = MODE_LABELS[state.mode];
    this.badge.dataset.mode = state.mode;
    this.badge.style.display = 'block';
    const badgeWidth = this.badge.offsetWidth || 64;
    const badgeHeight = this.badge.offsetHeight || 20;
    let badgeLeft = fieldRect.right - badgeWidth;
    badgeLeft = Math.max(4, Math.min(badgeLeft, viewportWidth - badgeWidth - 4));
    let badgeTop = fieldRect.top - badgeHeight - 4;
    if (badgeTop < 4) badgeTop = fieldRect.top + 4;
    badgeLeft = Math.round(badgeLeft);
    badgeTop = Math.round(badgeTop);
    this.badge.style.left = `${badgeLeft}px`;
    this.badge.style.top = `${badgeTop}px`;

    // --- Block cursor ---
    if (state.mode !== 'insert') {
      const rect = adapter.getCaretRect(state.cursor);
      if (rect && this.intersectsField(rect, fieldRect)) {
        this.cursor.style.display = 'block';
        this.cursor.style.left = `${rect.left}px`;
        this.cursor.style.top = `${rect.top}px`;
        this.cursor.style.width = `${Math.max(1, rect.width)}px`;
        this.cursor.style.height = `${Math.max(1, rect.height)}px`;
      } else {
        hide(this.cursor);
      }
    } else {
      hide(this.cursor);
    }

    // --- Pending / command line / message bar ---
    let barText = '';
    let barKind = 'pending';
    if (state.cmdline) {
      barText = state.cmdline.kind + state.cmdline.input;
      barKind = 'cmdline';
    } else if (pendingLabel.length > 0) {
      barText = pendingLabel;
      barKind = 'pending';
    } else if (state.message.length > 0) {
      barText = state.message;
      barKind = 'note';
    } else if (note) {
      barText = note;
      barKind = 'note';
    }

    if (barText.length > 0) {
      this.bar.textContent = barText;
      this.bar.dataset.kind = barKind;
      this.bar.style.display = 'block';
      const barHeight = this.bar.offsetHeight || 22;
      let barTop = fieldRect.bottom + 4;
      if (barTop + barHeight > viewportHeight - 4) {
        barTop = Math.max(4, badgeTop - barHeight - 4);
      }
      const barLeft = Math.round(Math.max(4, Math.min(fieldRect.left, viewportWidth - 120)));
      this.bar.style.left = `${barLeft}px`;
      this.bar.style.top = `${Math.round(barTop)}px`;
      this.bar.style.maxWidth = `${Math.max(80, viewportWidth - barLeft - 8)}px`;
    } else {
      hide(this.bar);
    }
  }

  private intersectsField(rect: CaretRect, fieldRect: DOMRect): boolean {
    return (
      rect.left + rect.width > fieldRect.left &&
      rect.left < fieldRect.right &&
      rect.top + rect.height > fieldRect.top &&
      rect.top < fieldRect.bottom
    );
  }

  flashYank(adapter: SurfaceAdapter): void {
    if (!this.visible) return;
    const rect = adapter.getFieldRect();
    if (this.flashTimer !== null) window.clearTimeout(this.flashTimer);
    this.flash.style.display = 'none';
    // restart the CSS animation
    void this.flash.offsetWidth;
    this.flash.style.left = `${rect.left}px`;
    this.flash.style.top = `${rect.top}px`;
    this.flash.style.width = `${rect.width}px`;
    this.flash.style.height = `${rect.height}px`;
    this.flash.style.display = 'block';
    this.flashTimer = window.setTimeout(() => {
      this.flashTimer = null;
      hide(this.flash);
    }, 200);
  }

  bell(): void {
    this.badge.classList.add('bell');
    if (this.bellTimer !== null) window.clearTimeout(this.bellTimer);
    this.bellTimer = window.setTimeout(() => {
      this.bellTimer = null;
      this.badge.classList.remove('bell');
    }, 170);
  }

  hide(): void {
    this.visible = false;
    if (this.toastTimer === null) this.host.style.display = 'none';
    hide(this.flash);
    hide(this.cursor);
    hide(this.badge);
    hide(this.bar);
    this.badge.classList.remove('bell');
    if (this.flashTimer !== null) {
      window.clearTimeout(this.flashTimer);
      this.flashTimer = null;
    }
    if (this.bellTimer !== null) {
      window.clearTimeout(this.bellTimer);
      this.bellTimer = null;
    }
  }
}
