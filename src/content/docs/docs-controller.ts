import {
  BrowserDocsDriver,
  findDocsEditableTarget,
  findDocsIframe,
  getDocsIframeDocument,
  isDocsIframeElement,
  type DocsDriver,
} from './docs-driver.js';
import { DocsEditor } from './docs-editor.js';
import { DocsOverlay } from './docs-overlay.js';
import { DocsVim, type DocsMode, type DocsVimState } from './docs-vim.js';
import type { SurfaceCapabilities } from '../../adapters/types.js';

export interface DocsControllerOptions {
  isAllowed: () => boolean;
  onOpenScratch?: () => void;
  driver?: DocsDriver;
}

export interface DocsDiagnostics {
  supported: boolean;
  adapter: string | null;
  field: string;
  capabilities: SurfaceCapabilities | null;
  mode: string | null;
  active: boolean;
  reason: string | null;
  url: string;
  timestamp: number;
}

interface SearchState {
  reverse: boolean;
}

function isPrintableToken(event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return false;
  if (event.key === 'Dead' || event.key === 'Unidentified' || event.key === 'Process') return false;
  return Array.from(event.key).length === 1;
}

/**
 * In-place Vim controller for Google Docs canvas documents. It attaches to the
 * hidden Docs event-target iframe, intercepts trusted keydown events there and
 * drives the editor through synthetic keys/copy/paste via the MAIN-world bridge.
 */
export class DocsController {
  private readonly driver: DocsDriver;
  private readonly editor: DocsEditor;
  private readonly vim: DocsVim;
  private readonly overlay: DocsOverlay;
  private readonly options: DocsControllerOptions;

  private iframe: HTMLIFrameElement | null = null;
  private frameDoc: Document | null = null;
  private frameWin: Window | null = null;
  private observer: MutationObserver | null = null;
  private attachTimer: number | null = null;
  private searching: SearchState | null = null;
  private started = false;

  constructor(options: DocsControllerOptions) {
    this.options = options;
    this.driver = options.driver ?? new BrowserDocsDriver();
    this.editor = new DocsEditor(this.driver);
    this.overlay = new DocsOverlay();
    this.vim = new DocsVim(this.editor, {
      onState: (state) => this.render(state),
      startSearch: (reverse) => this.startSearch(reverse),
      leave: () => this.handleLeave(),
    });
  }

  // ------------------------------------------------------------------
  // Lifecycle / attachment
  // ------------------------------------------------------------------

  start(): void {
    if (this.started) return;
    this.started = true;
    document.addEventListener('focusin', this.onTopFocus, true);
    document.addEventListener('focusout', this.onTopFocus, true);
    try {
      this.observer = new MutationObserver(() => {
        if (!this.isReady()) this.attach();
      });
      this.observer.observe(document.documentElement, { childList: true, subtree: true });
    } catch {
      this.observer = null;
    }
    this.attach();
    // Docs creates/recreates its hidden iframe asynchronously; keep a light
    // check only until it is attached.
    this.attachTimer = window.setInterval(() => {
      if (!this.isReady()) this.attach();
    }, 1000);
  }

  dispose(): void {
    this.started = false;
    document.removeEventListener('focusin', this.onTopFocus, true);
    document.removeEventListener('focusout', this.onTopFocus, true);
    this.observer?.disconnect();
    this.observer = null;
    if (this.attachTimer !== null) {
      window.clearInterval(this.attachTimer);
      this.attachTimer = null;
    }
    this.detachListeners();
    this.vim.dispose();
    this.overlay.hide();
  }

  isReady(): boolean {
    if (!this.iframe || !this.iframe.isConnected) return false;
    const doc = getDocsIframeDocument(this.iframe);
    if (!doc || doc !== this.frameDoc) return false;
    return findDocsEditableTarget(this.iframe) !== null;
  }

  isAllowed(): boolean {
    return this.options.isAllowed();
  }

  handlesElement(element: Element | null): boolean {
    return isDocsIframeElement(element);
  }

  getDiagnostics(): DocsDiagnostics {
    const ready = this.isReady();
    return {
      supported: ready,
      adapter: ready ? 'google-docs' : null,
      field: 'iframe.docs-texteventtarget-iframe',
      capabilities: ready ? { supportsMultiline: true, richText: true } : null,
      mode: ready ? this.vim.mode : null,
      active: this.editorFocused(),
      reason: ready ? null : 'Google Docs editing iframe not detected yet',
      url: location.href,
      timestamp: Date.now(),
    };
  }

  refresh(): void {
    if (!this.started) return;
    if (!this.options.isAllowed()) {
      this.vim.suspend();
      this.overlay.hide();
      this.overlay.setBlockCursor(false);
      return;
    }
    if (this.isReady() && this.editorFocused()) {
      this.vim.enter();
    }
    this.renderCurrent();
  }

  private attach(): void {
    if (!this.started) return;
    const iframe = findDocsIframe();
    if (!iframe) return;
    const doc = getDocsIframeDocument(iframe);
    if (!doc) return;
    if (this.iframe === iframe && this.frameDoc === doc) return;

    this.detachListeners();
    this.iframe = iframe;
    this.frameDoc = doc;
    this.frameWin = doc.defaultView;
    try {
      iframe.addEventListener('load', this.onFrameLoad);
    } catch {
      // ignore
    }
    const win = this.frameWin;
    if (win) {
      win.addEventListener('keydown', this.onFrameKeyDown, true);
      win.addEventListener('focus', this.onFrameFocus, true);
      win.addEventListener('blur', this.onFrameBlur, true);
    }
    try {
      doc.addEventListener('focusin', this.onFrameFocus, true);
      doc.addEventListener('focusout', this.onFrameBlur, true);
    } catch {
      // ignore
    }
    if (this.editorFocused() && this.options.isAllowed()) {
      this.vim.enter();
    }
    this.renderCurrent();
  }

  private detachListeners(): void {
    if (this.iframe) {
      try {
        this.iframe.removeEventListener('load', this.onFrameLoad);
      } catch {
        // old frame may be gone
      }
    }
    const win = this.frameWin;
    if (win) {
      try {
        win.removeEventListener('keydown', this.onFrameKeyDown, true);
        win.removeEventListener('focus', this.onFrameFocus, true);
        win.removeEventListener('blur', this.onFrameBlur, true);
      } catch {
        // old frame may be gone
      }
    }
    const doc = this.frameDoc;
    if (doc) {
      try {
        doc.removeEventListener('focusin', this.onFrameFocus, true);
        doc.removeEventListener('focusout', this.onFrameBlur, true);
      } catch {
        // old frame may be gone
      }
    }
    this.iframe = null;
    this.frameDoc = null;
    this.frameWin = null;
  }

  private editorFocused(): boolean {
    const iframe = findDocsIframe();
    if (!iframe || document.activeElement !== iframe) return false;
    const doc = getDocsIframeDocument(iframe);
    if (!doc) return false;
    try {
      return doc.hasFocus();
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------
  // DOM event handlers
  // ------------------------------------------------------------------

  private readonly onFrameLoad = (): void => {
    // Docs may reload its hidden event-target iframe in place.
    if (this.frameDoc && this.iframe?.contentDocument === this.frameDoc) return;
    this.attach();
  };

  private readonly onTopFocus = (): void => {
    window.setTimeout(() => {
      if (!this.started) return;
      if (this.searching) return;
      if (this.editorFocused()) {
        if (this.options.isAllowed()) this.vim.enter();
      } else if (document.hasFocus() && this.vim.mode !== 'away') {
        this.vim.suspend();
      }
      this.renderCurrent();
    }, 0);
  };

  private readonly onFrameFocus = (): void => {
    if (this.searching) return;
    if (this.options.isAllowed()) this.vim.enter();
    this.renderCurrent();
  };

  private readonly onFrameBlur = (): void => {
    window.setTimeout(() => {
      if (!this.started || this.searching) return;
      if (document.hasFocus() && !this.editorFocused() && this.vim.mode !== 'away') {
        this.vim.suspend();
        this.renderCurrent();
      }
    }, 0);
  };

  private readonly onFrameKeyDown = (event: KeyboardEvent): void => {
    if (!event.isTrusted) return;
    if (event.isComposing || event.keyCode === 229) return;
    if (!this.options.isAllowed()) return;
    const iframe = findDocsIframe();
    if (!iframe) return;

    // Keep the universal scratch shortcut working while focus is inside the
    // hidden Docs iframe (the top-window listener does not see these keys).
    if (
      !event.ctrlKey &&
      event.shiftKey &&
      event.code === 'KeyE' &&
      (event.altKey || event.metaKey)
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.options.onOpenScratch?.();
      return;
    }

    const mode = this.vim.mode;
    if (mode === 'away') {
      this.vim.enter();
      return;
    }

    if (mode === 'insert') {
      if (this.vim.isBusy()) {
        const token = this.tokenForInsertQueue(event);
        if (token !== null) {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.vim.feed(token);
        }
        return;
      }
      const exit =
        event.key === 'Escape' ||
        (event.ctrlKey && (event.key === '[' || event.key === '{'));
      if (exit && !event.altKey && !event.metaKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.vim.feed('<Esc>');
        return;
      }
      this.recordNativeInsertKey(event);
      return;
    }

    // Normal / Visual / Visual-Line.
    if (event.metaKey) return; // Cmd shortcuts belong to Docs/browser
    const token = this.tokenForNormal(event);
    if (token === null) return;
    if (token === 'NATIVE') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.vim.feed(token);
  };

  private tokenForInsertQueue(event: KeyboardEvent): string | null {
    if (event.key === 'Escape' || (event.ctrlKey && event.key === '[')) return '<Esc>';
    if (event.ctrlKey || event.metaKey || event.altKey) return null;
    if (event.key === 'Enter') return '<CR>';
    if (event.key === 'Backspace') return '<BS>';
    if (event.key === 'Tab') return '<Tab>';
    if (event.key === 'Delete') return '<Del>';
    if (isPrintableToken(event)) return event.key;
    return null;
  }

  private recordNativeInsertKey(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      this.vim.noteInsertToken('<CR>');
      return;
    }
    if (event.key === 'Backspace') {
      this.vim.noteInsertToken('<BS>');
      return;
    }
    if (event.key === 'Tab') {
      this.vim.noteInsertToken('<Tab>');
      return;
    }
    if (event.key === 'Delete') {
      this.vim.noteInsertToken('<Del>');
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      if (!(event.ctrlKey && event.key === '[')) this.vim.noteInsertToken('<Nav>');
      return;
    }
    if (isPrintableToken(event)) {
      this.vim.noteInsertToken(event.key);
      return;
    }
    // Arrows / Home / End / PageUp / PageDown move the caret natively.
    this.vim.noteInsertToken('<Nav>');
  }

  private tokenForNormal(event: KeyboardEvent): string | null {
    const key = event.key;
    if (key === 'Escape') return '<Esc>';
    if (event.ctrlKey) {
      if (event.altKey) return null;
      if (key === '[') return '<C-[>';
      const lower = key.length === 1 ? key.toLowerCase() : '';
      if (lower === 'r') return '<C-r>';
      if (lower === 'd') return '<C-d>';
      if (lower === 'u') return '<C-u>';
      if (lower === 'f') return '<C-f>';
      if (lower === 'b') return '<C-b>';
      return 'NATIVE';
    }
    if (event.altKey) return 'NATIVE';
    if (event.shiftKey && key.length !== 1) {
      // Shift+special keys belong to Docs.
      return 'NATIVE';
    }
    switch (key) {
      case 'Enter':
        return '<CR>';
      case 'Backspace':
        return '<BS>';
      case 'Tab':
        return '<Tab>';
      case 'Delete':
        return '<Del>';
      case 'ArrowLeft':
        return '<Left>';
      case 'ArrowRight':
        return '<Right>';
      case 'ArrowUp':
        return '<Up>';
      case 'ArrowDown':
        return '<Down>';
      case 'Home':
        return 'NATIVE';
      case 'End':
        return 'NATIVE';
      case 'PageUp':
        return 'NATIVE';
      case 'PageDown':
        return 'NATIVE';
      default:
        break;
    }
    if (key.length === 1) return key;
    return null;
  }

  // ------------------------------------------------------------------
  // Search via Docs' own Find box
  // ------------------------------------------------------------------

  private async startSearch(reverse: boolean): Promise<void> {
    this.searching = { reverse };
    this.renderCurrent();
    document.addEventListener('keydown', this.onSearchKeyDown, true);
    this.editor.find();
    await this.editor.settle();
    window.setTimeout(() => {
      if (!this.searching) return;
      if (this.editorFocused()) {
        // Focus never left the editor: Docs didn't open its Find box.
        this.finishSearch(false);
        this.vim.setMessage("Couldn't open Docs' Find box");
      }
    }, 600);
  }

  private readonly onSearchKeyDown = (event: KeyboardEvent): void => {
    if (!this.searching || !event.isTrusted) return;
    if (event.key === 'Enter') {
      // Let Docs jump to the match, then close its Find box and refocus.
      const input = document.activeElement;
      this.searching = null;
      window.setTimeout(() => {
        this.closeFindBox(input);
        this.finishSearch(true);
      }, 80);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      const input = document.activeElement;
      this.searching = null;
      window.setTimeout(() => {
        this.closeFindBox(input);
        this.finishSearch(false);
      }, 0);
    }
  };

  private closeFindBox(input: Element | null): void {
    if (input instanceof HTMLElement && input.isConnected) {
      try {
        input.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            keyCode: 27,
            which: 27,
            bubbles: true,
            cancelable: true,
          }),
        );
        input.blur();
      } catch {
        // ignore
      }
    }
  }

  private finishSearch(jumped: boolean): void {
    document.removeEventListener('keydown', this.onSearchKeyDown, true);
    this.searching = null;
    this.editor.focus();
    this.vim.setNormalAfterSearch();
    if (jumped) {
      void (async () => {
        const selection = await this.editor.read();
        if (selection.selected) {
          this.editor.collapseStart();
          await this.editor.settle();
        }
        this.renderCurrent();
      })();
    } else {
      this.renderCurrent();
    }
  }

  // ------------------------------------------------------------------
  // Vim hooks / overlay
  // ------------------------------------------------------------------

  private handleLeave(): void {
    this.editor.blur();
    this.renderCurrent();
  }

  private render(state: DocsVimState): void {
    this.overlay.update(state, this.searching !== null);
  }

  private renderCurrent(): void {
    this.overlay.update(
      { mode: this.vim.mode, pending: this.vim.pendingLabel, message: this.vim.message },
      this.searching !== null,
    );
  }

  /** Exposed for tests/e2e diagnostics. */
  get mode(): DocsMode {
    return this.vim.mode;
  }
}
