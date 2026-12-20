import { bridgeRequest } from '../../adapters/bridge.js';
import type {
  DocsCopyResult,
  DocsKeySpec,
  DocsPasteParams,
} from '../../shared/docs-protocol.js';

export type DocsKeyName =
  | 'left'
  | 'right'
  | 'up'
  | 'down'
  | 'home'
  | 'end'
  | 'pageup'
  | 'pagedown'
  | 'backspace'
  | 'delete'
  | 'enter'
  | 'tab'
  | 'escape'
  | 'space'
  | '[';

export interface DocsMods {
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  meta?: boolean;
}

export interface DocsDriver {
  readonly isMac: boolean;
  isAvailable(): boolean;
  key(name: DocsKeyName | string, mods?: DocsMods): void;
  copy(): DocsCopyResult;
  paste(params: DocsPasteParams): boolean;
  focus(): void;
  blur(): void;
  settle(): Promise<void>;
}

export function findDocsIframe(root: Document = document): HTMLIFrameElement | null {
  try {
    return root.querySelector<HTMLIFrameElement>('iframe.docs-texteventtarget-iframe');
  } catch {
    return null;
  }
}

export function getDocsIframeDocument(iframe: HTMLIFrameElement): Document | null {
  try {
    return iframe.contentDocument;
  } catch {
    return null;
  }
}

export function findDocsEditableTarget(
  iframe: HTMLIFrameElement,
): HTMLElement | null {
  const doc = getDocsIframeDocument(iframe);
  if (!doc) return null;
  try {
    const active = doc.activeElement;
    if (
      active &&
      active.nodeType === 1 &&
      ((active as HTMLElement).isContentEditable ||
        active.getAttribute('role') === 'textbox')
    ) {
      return active as HTMLElement;
    }
    const target =
      doc.querySelector<HTMLElement>('[contenteditable="true"], [role="textbox"]') ??
      doc.body;
    return target ?? null;
  } catch {
    return null;
  }
}

export function isDocsIframeElement(element: Element | null): boolean {
  return element instanceof HTMLIFrameElement && element.matches('iframe.docs-texteventtarget-iframe');
}

interface KeySpecEntry {
  key: string;
  code: string;
  keyCode: number;
}

const FIXED_KEYS: Record<string, KeySpecEntry> = {
  left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  enter: { key: 'Enter', code: 'Enter', keyCode: 13 },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  space: { key: ' ', code: 'Space', keyCode: 32 },
  '[': { key: '[', code: 'BracketLeft', keyCode: 219 },
  ']': { key: ']', code: 'BracketRight', keyCode: 221 },
};

function keySpecFor(name: string, mods: DocsMods): DocsKeySpec | null {
  let entry = FIXED_KEYS[name];
  if (!entry) {
    if (name.length !== 1) return null;
    if (/[a-zA-Z]/.test(name)) {
      const upper = name.toUpperCase();
      entry = { key: name, code: `Key${upper}`, keyCode: upper.charCodeAt(0) };
    } else if (/[0-9]/.test(name)) {
      entry = { key: name, code: `Digit${name}`, keyCode: name.charCodeAt(0) };
    } else {
      return null;
    }
  }
  const shift = mods.shift === true;
  const key =
    shift && entry.key.length === 1 && /[a-zA-Z]/.test(entry.key)
      ? entry.key.toUpperCase()
      : entry.key;
  return {
    key,
    code: entry.code,
    keyCode: entry.keyCode,
    shiftKey: shift,
    ctrlKey: mods.ctrl === true,
    altKey: mods.alt === true,
    metaKey: mods.meta === true,
  };
}

const IS_MAC =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * Content-script side of the Docs bridge. All synthetic events are created and
 * dispatched by the MAIN-world helper inside the hidden iframe's realm.
 */
export class BrowserDocsDriver implements DocsDriver {
  readonly isMac: boolean;

  constructor(options: { isMac?: boolean } = {}) {
    this.isMac = options.isMac ?? IS_MAC;
  }

  private bridgeHost(): Element | null {
    return document.documentElement ?? document.body;
  }

  isAvailable(): boolean {
    const iframe = findDocsIframe();
    if (!iframe) return false;
    return findDocsEditableTarget(iframe) !== null;
  }

  key(name: DocsKeyName | string, mods: DocsMods = {}): void {
    const host = this.bridgeHost();
    if (!host) return;
    const spec = keySpecFor(name, mods);
    if (!spec) return;
    bridgeRequest<boolean>(host, 'docs:key', { key: spec });
  }

  copy(): DocsCopyResult {
    const host = this.bridgeHost();
    if (!host) return { text: '', html: '', data: {} };
    const result = bridgeRequest<DocsCopyResult>(host, 'docs:copy');
    if (!result || typeof result.text !== 'string') {
      return { text: '', html: '', data: {} };
    }
    const data: Record<string, string> = {};
    if (result.data && typeof result.data === 'object') {
      for (const [key, value] of Object.entries(result.data)) {
        if (typeof value === 'string') data[key] = value;
      }
    }
    return {
      text: result.text.replace(/\r\n?/g, '\n'),
      html: typeof result.html === 'string' ? result.html : '',
      data,
    };
  }

  paste(params: DocsPasteParams): boolean {
    const host = this.bridgeHost();
    if (!host) return false;
    const result = bridgeRequest<{ handled?: boolean }>(host, 'docs:paste', {
      text: params.text,
      html: params.html ?? '',
    });
    return result?.handled === true;
  }

  focus(): void {
    const host = this.bridgeHost();
    if (host) bridgeRequest<boolean>(host, 'docs:focus');
  }

  blur(): void {
    const host = this.bridgeHost();
    if (host) bridgeRequest<boolean>(host, 'docs:blur');
  }

  settle(): Promise<void> {
    return new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}
