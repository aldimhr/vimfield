import type { DocsMode, DocsVimState } from './docs-vim.js';

const MODE_LABELS: Record<DocsMode, string> = {
  away: '',
  insert: 'INSERT',
  normal: 'NORMAL',
  visual: 'VISUAL',
  'visual-line': 'V-LINE',
};

const STYLES = `
  :host { all: initial; }
  .panel {
    position: fixed;
    left: 12px;
    bottom: 12px;
    z-index: 2147483647;
    display: flex;
    align-items: stretch;
    gap: 0;
    border-radius: 5px;
    overflow: hidden;
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.4);
    font: 600 11px/1.6 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    letter-spacing: 0.04em;
    color: #f9fafb;
    pointer-events: none;
    user-select: none;
    white-space: pre;
  }
  .badge {
    padding: 3px 9px;
    background: #111827;
    color: #93c5fd;
  }
  .badge[data-mode="insert"] { color: #86efac; }
  .badge[data-mode="visual"], .badge[data-mode="visual-line"] { color: #fdba74; }
  .badge[data-search="true"] { color: #fde68a; }
  .status {
    padding: 3px 8px;
    background: rgba(17, 24, 39, 0.88);
    color: #e5e7eb;
    font-weight: 500;
  }
  .status:empty { display: none; }
`;

const CURSOR_STYLE = `
html.vib-docs-block-cursor .kix-cursor-caret {
  border-left-width: 7px !important;
  opacity: 0.55;
}
`;

export class DocsOverlay {
  private host: HTMLDivElement | null = null;
  private badge: HTMLSpanElement | null = null;
  private status: HTMLSpanElement | null = null;
  private styleElement: HTMLStyleElement | null = null;
  private blockCursor = false;

  private ensure(): void {
    if (this.host) return;
    const host = document.createElement('div');
    host.setAttribute('data-vib-docs-overlay', '');
    const shadow = host.attachShadow({ mode: 'open' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    shadow.adoptedStyleSheets = [sheet];

    const panel = document.createElement('div');
    panel.className = 'panel';
    const badge = document.createElement('span');
    badge.className = 'badge';
    const status = document.createElement('span');
    status.className = 'status';
    panel.append(badge, status);
    shadow.append(panel);
    host.style.display = 'none';
    (document.documentElement ?? document.body).appendChild(host);
    this.host = host;
    this.badge = badge;
    this.status = status;
  }

  private ensureStyle(): void {
    if (this.styleElement) return;
    const style = document.createElement('style');
    style.setAttribute('data-vib-docs-style', '');
    style.textContent = CURSOR_STYLE;
    (document.head ?? document.documentElement).appendChild(style);
    this.styleElement = style;
  }

  update(state: DocsVimState, searching: boolean): void {
    if (state.mode === 'away' && !searching) {
      this.hide();
      this.setBlockCursor(false);
      return;
    }
    this.ensure();
    if (!this.host || !this.badge || !this.status) return;
    this.host.style.display = 'block';
    const label = searching ? 'SEARCH' : MODE_LABELS[state.mode];
    this.badge.textContent = label;
    this.badge.dataset.mode = state.mode;
    this.badge.dataset.search = searching ? 'true' : 'false';
    this.status.textContent = state.message || state.pending;
    const showBlock =
      !searching &&
      (state.mode === 'normal' || state.mode === 'visual' || state.mode === 'visual-line');
    this.setBlockCursor(showBlock);
  }

  hide(): void {
    if (this.host) this.host.style.display = 'none';
  }

  setBlockCursor(active: boolean): void {
    if (active === this.blockCursor && (!active || this.styleElement)) return;
    this.blockCursor = active;
    if (active) this.ensureStyle();
    document.documentElement.classList.toggle('vib-docs-block-cursor', active);
  }
}
