import { InputTextareaAdapter } from '../adapters/input-textarea.js';
import type { SurfaceAdapter } from '../adapters/types.js';
import type { EngineState, Mode, RegisterValue } from '../engine/index.js';
import { copyTextSynchronously } from './clipboard.js';
import { Session, type InsertAssistOptions, type SessionOverlay } from './session.js';

const MODE_LABELS: Record<Mode, string> = {
  normal: 'NORMAL',
  insert: 'INSERT',
  visual: 'VISUAL',
  'visual-line': 'V-LINE',
};

const STYLES = `
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(15, 23, 42, 0.45);
  }
  .panel {
    position: fixed;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    width: min(760px, 92vw);
    height: min(460px, 78vh);
    display: flex;
    flex-direction: column;
    background: #ffffff;
    border: 1px solid #cbd5e1;
    border-radius: 10px;
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.35);
    overflow: hidden;
    color: #111827;
  }
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 12px;
    background: #111827;
    color: #e5e7eb;
    font: 600 11px/1.2 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    letter-spacing: 0.05em;
  }
  .hint {
    font-weight: 400;
    color: #9ca3af;
    letter-spacing: 0;
  }
  .close {
    border: none;
    background: transparent;
    color: #9ca3af;
    font-size: 16px;
    line-height: 1;
    padding: 0 4px;
    cursor: pointer;
  }
  .close:hover { color: #ffffff; }
  textarea {
    flex: 1;
    width: 100%;
    box-sizing: border-box;
    border: 0;
    outline: none;
    resize: none;
    padding: 10px 12px;
    font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    color: #111827;
    background: #ffffff;
    white-space: pre-wrap;
    tab-size: 2;
  }
  .footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 5px 10px;
    background: #f1f5f9;
    border-top: 1px solid #e2e8f0;
    font: 500 11px/1.3 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    color: #334155;
  }
  .badge {
    padding: 2px 6px;
    border-radius: 3px;
    background: #111827;
    color: #93c5fd;
  }
  .badge[data-mode="insert"] { color: #86efac; }
  .badge[data-mode="visual"], .badge[data-mode="visual-line"] { color: #fdba74; }
  .footer.bell .badge { outline: 2px solid #f87171; }
  .footer.flash .badge { background: #166534; color: #dcfce7; }
  .status {
    flex: 1;
    text-align: right;
    color: #475569;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`;

class ScratchView implements SessionOverlay {
  constructor(private readonly scratch: ScratchBuffer) {}

  update(
    _adapter: SurfaceAdapter,
    state: EngineState,
    pendingLabel: string,
    note: string | null,
  ): void {
    this.scratch.renderStatus(state, pendingLabel, note);
  }

  flashYank(): void {
    this.scratch.flashFooter();
  }

  bell(): void {
    this.scratch.bellFooter();
  }

  hide(): void {
    // Driven by ScratchBuffer.close(); nothing to hide independently.
  }
}

export interface ScratchOptions {
  initialText: string;
  register: RegisterValue | null;
  onRegister: (register: RegisterValue) => void;
  /**
   * `field`: `:w` calls onWrite to write back to the source field.
   * `clipboard`: `:w` / `:wq` copy the scratch text to the clipboard, then
   * call onWrite (if provided) only on success.
   */
  mode?: 'field' | 'clipboard';
  /** Called on `:w` / `:wq` with the scratch buffer text. */
  onWrite: (text: string) => void | boolean | string;
  /** Called once the scratch buffer closes (focus should return to the field). */
  onClose: (info: { copied: boolean }) => void;
  /** `:help` opens the help & settings page. */
  onHelp?: () => void;
  clipboardSync?: boolean;
  textWidth?: number;
  insertAssist?: InsertAssistOptions;
}

/**
 * The `:e` scratch buffer: a plain textarea panel with its own engine/session,
 * used to edit hostile or rich fields with guaranteed plain-text Vim behaviour.
 */
export class ScratchBuffer {
  private readonly host: HTMLDivElement;
  private readonly textarea: HTMLTextAreaElement;
  private readonly footer: HTMLDivElement;
  private readonly badge: HTMLSpanElement;
  private readonly status: HTMLSpanElement;
  private readonly options: ScratchOptions;
  private session: Session | null = null;
  private closed = false;
  private flashTimer: number | null = null;
  private bellTimer: number | null = null;
  private readonly clipboardMode: boolean;
  private justCopied = false;
  private copiedFlagTimer: number | null = null;

  constructor(options: ScratchOptions) {
    this.options = options;
    this.clipboardMode = options.mode === 'clipboard';

    this.host = document.createElement('div');
    this.host.setAttribute('data-vib-scratch', '');
    const hostStyle = this.host.style;
    hostStyle.setProperty('all', 'initial');
    hostStyle.position = 'fixed';
    hostStyle.inset = '0';
    hostStyle.zIndex = '2147483647';

    const shadow = this.host.attachShadow({ mode: 'open' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    shadow.adoptedStyleSheets = [sheet];

    const backdrop = document.createElement('div');
    backdrop.className = 'backdrop';

    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Scratch buffer');

    const header = document.createElement('div');
    header.className = 'header';
    const title = document.createElement('span');
    title.textContent = 'SCRATCH BUFFER';
    const hint = document.createElement('span');
    hint.className = 'hint';
    hint.textContent = this.clipboardMode
      ? ':w copy · :wq copy & close · :q! discard'
      : ':w write · :wq write & close · :q! discard';
    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'close';
    closeButton.setAttribute('aria-label', 'Discard and close scratch buffer');
    closeButton.textContent = '×';
    closeButton.addEventListener('click', () => this.close());
    header.append(title, hint, closeButton);

    this.textarea = document.createElement('textarea');
    this.textarea.value = options.initialText;
    this.textarea.spellcheck = false;
    this.textarea.setAttribute('aria-label', this.clipboardMode ? 'Vim scratch editor' : 'Scratch buffer editor');

    this.footer = document.createElement('div');
    this.footer.className = 'footer';
    this.badge = document.createElement('span');
    this.badge.className = 'badge';
    this.badge.textContent = 'NORMAL';
    this.status = document.createElement('span');
    this.status.className = 'status';
    this.footer.append(this.badge, this.status);

    panel.append(header, this.textarea, this.footer);
    shadow.append(backdrop, panel);
    (document.documentElement ?? document.body).appendChild(this.host);

    backdrop.addEventListener('mousedown', (event) => {
      event.preventDefault();
      this.textarea.focus({ preventScroll: true });
    });

    window.addEventListener('keydown', this.onKeyDown, true);

    this.textarea.focus({ preventScroll: true });
    this.textarea.setSelectionRange(0, 0);

    const adapter = new InputTextareaAdapter(this.textarea);
    this.session = new Session({
      adapter,
      overlay: new ScratchView(this),
      startMode: 'normal',
      register: options.register,
      clipboardSync: options.clipboardSync,
      textWidth: options.textWidth,
      insertAssist: options.insertAssist,
      onHelp: options.onHelp,
      onRegister: options.onRegister,
      onRelease: () => this.close(),
      onWrite: () => this.handleWrite(),
    });
  }

  private handleWrite(): void | boolean | string {
    const text = this.textarea.value;
    if (!this.clipboardMode) return this.options.onWrite(text);
    const copied = this.copyScratchText(text);
    if (!copied) return false;
    this.justCopied = true;
    if (this.copiedFlagTimer !== null) window.clearTimeout(this.copiedFlagTimer);
    this.copiedFlagTimer = window.setTimeout(() => {
      this.copiedFlagTimer = null;
      this.justCopied = false;
    }, 0);
    const result = this.options.onWrite(text);
    if (result === false) return false;
    return typeof result === 'string' ? result : 'copied — press Ctrl+V';
  }

  private copyScratchText(text: string): boolean {
    const start = this.textarea.selectionStart;
    const end = this.textarea.selectionEnd;
    const copied = copyTextSynchronously(text);
    this.textarea.focus({ preventScroll: true });
    try {
      this.textarea.setSelectionRange(start, end);
    } catch {
      // selection unavailable on a detached textarea
    }
    return copied;
  }

  focus(): void {
    if (this.closed) return;
    this.textarea.focus({ preventScroll: true });
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (this.closed || !this.session) return;
    // Let the browser handle real shortcuts only if the session says so.
    this.session.handleKey(event);
  };

  renderStatus(state: EngineState, pendingLabel: string, note: string | null): void {
    this.badge.textContent = MODE_LABELS[state.mode];
    this.badge.dataset.mode = state.mode;

    let statusText = '';
    if (state.cmdline) statusText = state.cmdline.kind + state.cmdline.input;
    else if (pendingLabel.length > 0) statusText = pendingLabel;
    else if (state.message.length > 0) statusText = state.message;
    else if (note) statusText = note;
    this.status.textContent = statusText;
  }

  flashFooter(): void {
    if (this.closed) return;
    this.footer.classList.add('flash');
    if (this.flashTimer !== null) window.clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => {
      this.flashTimer = null;
      this.footer.classList.remove('flash');
    }, 180);
  }

  bellFooter(): void {
    if (this.closed) return;
    this.footer.classList.add('bell');
    if (this.bellTimer !== null) window.clearTimeout(this.bellTimer);
    this.bellTimer = window.setTimeout(() => {
      this.bellTimer = null;
      this.footer.classList.remove('bell');
    }, 170);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const copied = this.justCopied;
    this.justCopied = false;
    window.removeEventListener('keydown', this.onKeyDown, true);
    if (this.flashTimer !== null) window.clearTimeout(this.flashTimer);
    if (this.bellTimer !== null) window.clearTimeout(this.bellTimer);
    if (this.copiedFlagTimer !== null) {
      window.clearTimeout(this.copiedFlagTimer);
      this.copiedFlagTimer = null;
    }
    const session = this.session;
    this.session = null;
    session?.dispose();
    this.host.remove();
    this.options.onClose({ copied });
  }
}
