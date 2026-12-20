import {
  BRIDGE_EVENT,
  BRIDGE_RESPONSE_EVENT,
  REACT_SET_VALUE_EVENT,
  type BridgeRequestDetail,
  type BridgeResponseDetail,
  type ReactSetValueDetail,
} from '../shared/dom-events.js';
import {
  parseDocsKeySpec,
  type DocsCopyResult,
  type DocsKeySpec,
} from '../shared/docs-protocol.js';

/**
 * Runs in the page's MAIN world (ADR-0005; no chrome.* APIs, visible to the page).
 *
 * 1. React helper: applies text edits to React-controlled inputs the way React
 *    expects (un-patched prototype value setter + bubbling input event).
 * 2. Synchronous bridge: answers namespaced requests from the isolated world
 *    (Monaco editor API access, dispatching page-realm beforeinput events).
 *
 * Everything arriving here is treated as untrusted page input: payloads are
 * validated and clamped, only real, connected targets are touched.
 */

const MAX_TEXT_LENGTH = 1_000_000;

// ---------------------------------------------------------------------------
// React controlled inputs
// ---------------------------------------------------------------------------

function isReactControlled(element: Element): boolean {
  for (const key of Object.keys(element)) {
    if (key.startsWith('__reactProps$') || key.startsWith('__reactFiber$')) return true;
  }
  return false;
}

function resolveTarget(event: Event): HTMLInputElement | HTMLTextAreaElement | null {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  const raw = path.length > 0 ? path[0] : event.target;
  if (raw instanceof HTMLInputElement || raw instanceof HTMLTextAreaElement) return raw;

  const active = document.activeElement;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return active;
  const shadowActive = active?.shadowRoot?.activeElement;
  if (shadowActive instanceof HTMLInputElement || shadowActive instanceof HTMLTextAreaElement) {
    return shadowActive;
  }
  const host = path[path.length - 1];
  if (host instanceof Element && host.shadowRoot) {
    const inner = host.shadowRoot.activeElement;
    if (inner instanceof HTMLInputElement || inner instanceof HTMLTextAreaElement) return inner;
  }
  return null;
}

function parseDetail(event: Event): ReactSetValueDetail | null {
  let detail: unknown;
  try {
    detail = (event as CustomEvent<unknown>).detail;
  } catch {
    return null;
  }
  if (typeof detail !== 'object' || detail === null) return null;
  const record = detail as Record<string, unknown>;
  const { from, to, text } = record;
  if (typeof from !== 'number' || !Number.isFinite(from)) return null;
  if (typeof to !== 'number' || !Number.isFinite(to)) return null;
  if (typeof text !== 'string' || text.length > MAX_TEXT_LENGTH) return null;
  return { from, to, text };
}

function handleSetValue(event: Event): void {
  const detail = parseDetail(event);
  if (!detail) return;

  const target = resolveTarget(event);
  if (!target || !target.isConnected) return;
  if (target.disabled || target.readOnly) return;
  if (!isReactControlled(target)) return;

  const oldValue = target.value;
  const from = Math.max(0, Math.min(Math.trunc(detail.from), oldValue.length));
  const to = Math.max(from, Math.min(Math.trunc(detail.to), oldValue.length));
  const next = oldValue.slice(0, from) + detail.text + oldValue.slice(to);
  if (next === oldValue || next.length > MAX_TEXT_LENGTH) {
    event.preventDefault();
    return;
  }

  const proto =
    target instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (!setter) return;

  setter.call(target, next);
  target.dispatchEvent(
    new InputEvent('input', {
      bubbles: true,
      composed: true,
      inputType: detail.text.length > 0 ? 'insertText' : 'deleteContentBackward',
      data: detail.text.length > 0 ? detail.text : null,
    }),
  );
  // Tell the isolated-world caller the edit was applied from this world.
  event.preventDefault();
}

// ---------------------------------------------------------------------------
// Monaco (page world global / ESM import attached to window.monaco)
// ---------------------------------------------------------------------------

interface MonacoPosition {
  lineNumber: number;
  column: number;
}

interface MonacoRangeLike {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

interface MonacoModel {
  getValue(): string;
  getOffsetAt(position: MonacoPosition): number;
  getPositionAt(offset: number): MonacoPosition;
}

interface MonacoSelection {
  getStartPosition(): MonacoPosition;
  getEndPosition(): MonacoPosition;
}

interface MonacoEditor {
  getModel(): MonacoModel | null;
  getSelection(): MonacoSelection | null;
  executeEdits(
    source: string,
    edits: Array<{ range: MonacoRangeLike; text: string; forceMoveMarkers?: boolean }>,
  ): boolean;
  setSelection(selection: unknown): void;
  focus(): void;
  getDomNode(): HTMLElement;
  getScrolledVisiblePosition(position: MonacoPosition): { left: number; top: number; height: number } | null;
  getOption(option: unknown): unknown;
}

interface MonacoNamespace {
  editor?: {
    getEditors?: () => MonacoEditor[];
    Range?: new (sl: number, sc: number, el: number, ec: number) => unknown;
    Selection?: new (sl: number, sc: number, el: number, ec: number) => unknown;
    EditorOption?: { fontInfo?: unknown };
  };
}

function getMonaco(): MonacoNamespace | undefined {
  return (window as unknown as { monaco?: MonacoNamespace }).monaco;
}

function findMonacoEditorFor(target: Element): MonacoEditor | null {
  const api = getMonaco()?.editor;
  if (!api || typeof api.getEditors !== 'function') return null;
  let editors: MonacoEditor[];
  try {
    editors = api.getEditors();
  } catch {
    return null;
  }
  const normalized: Element = target.closest('.monaco-editor') ?? target;
  for (const editor of editors) {
    try {
      const dom = editor.getDomNode();
      if (!dom) continue;
      if (
        dom === target ||
        dom === normalized ||
        dom.contains(target) ||
        dom.contains(normalized) ||
        normalized.contains(dom)
      ) {
        return editor;
      }
    } catch {
      // skip broken editor entries
    }
  }
  return null;
}

function finiteInt(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function clampInt(value: unknown, min: number, max: number): number {
  return Math.max(min, Math.min(max, finiteInt(value, min)));
}

function handleMonacoMethod(
  method: string,
  target: Element,
  params: Record<string, unknown>,
): unknown {
  const editor = findMonacoEditorFor(target);
  if (method === 'monaco:probe') return editor !== null;
  if (!editor) throw new Error('Monaco editor not found');

  const model = editor.getModel();
  switch (method) {
    case 'monaco:state': {
      if (!model) return null;
      const selection = editor.getSelection();
      let selectionStart = 0;
      let selectionEnd = 0;
      if (selection) {
        selectionStart = model.getOffsetAt(selection.getStartPosition());
        selectionEnd = model.getOffsetAt(selection.getEndPosition());
      }
      return { value: model.getValue(), selectionStart, selectionEnd };
    }
    case 'monaco:replace': {
      if (!model) return false;
      const old = model.getValue();
      const start = clampInt(params.from, 0, old.length);
      const end = Math.max(start, clampInt(params.to, 0, old.length));
      const text = typeof params.text === 'string' ? params.text : '';
      if (text.length > MAX_TEXT_LENGTH) return false;
      const expected = old.slice(0, start) + text + old.slice(end);
      if (expected === old) return true;
      const startPos = model.getPositionAt(start);
      const endPos = model.getPositionAt(end);
      const range: MonacoRangeLike = {
        startLineNumber: startPos.lineNumber,
        startColumn: startPos.column,
        endLineNumber: endPos.lineNumber,
        endColumn: endPos.column,
      };
      const ok = editor.executeEdits('vi-binding-ext', [
        { range, text, forceMoveMarkers: false },
      ]);
      return ok && model.getValue() === expected;
    }
    case 'monaco:set-selection': {
      if (!model) return false;
      const length = model.getValue().length;
      const from = clampInt(params.from, 0, length);
      const to = clampInt(params.to, 0, length);
      const startPos = model.getPositionAt(Math.min(from, to));
      const endPos = model.getPositionAt(Math.max(from, to));
      const api = getMonaco()?.editor;
      const selection = api?.Selection
        ? new api.Selection(
            startPos.lineNumber,
            startPos.column,
            endPos.lineNumber,
            endPos.column,
          )
        : {
            startLineNumber: startPos.lineNumber,
            startColumn: startPos.column,
            endLineNumber: endPos.lineNumber,
            endColumn: endPos.column,
          };
      editor.setSelection(selection);
      return true;
    }
    case 'monaco:focus': {
      editor.focus();
      return true;
    }
    case 'monaco:caret-rect': {
      if (!model) return null;
      const offset = clampInt(params.offset, 0, model.getValue().length);
      const position = model.getPositionAt(offset);
      const visible = editor.getScrolledVisiblePosition(position);
      if (!visible) return null;
      const dom = editor.getDomNode();
      const rect = dom.getBoundingClientRect();
      const api = getMonaco()?.editor;
      let fontInfo = null as { typicalHalfwidthCharacterWidth?: number; lineHeight?: number } | null;
      try {
        if (api?.EditorOption?.fontInfo !== undefined) {
          fontInfo = editor.getOption(api.EditorOption.fontInfo) as {
            typicalHalfwidthCharacterWidth?: number;
            lineHeight?: number;
          } | null;
        }
      } catch {
        fontInfo = null;
      }
      const width = fontInfo?.typicalHalfwidthCharacterWidth ?? 8;
      const height = visible.height || fontInfo?.lineHeight || 16;
      return { left: rect.left + visible.left, top: rect.top + visible.top, width, height };
    }
    default:
      throw new Error(`Unknown Monaco method: ${method}`);
  }
}

// ---------------------------------------------------------------------------
// Page-realm events (Slate / Lexical dispatch synthetic beforeinput)
// ---------------------------------------------------------------------------

function dispatchBeforeInput(target: Element, params: Record<string, unknown>): { canceled: boolean } {
  const inputType = typeof params.inputType === 'string' ? params.inputType : '';
  if (!inputType) return { canceled: false };
  const data = typeof params.data === 'string' ? params.data : null;
  const event = new InputEvent('beforeinput', {
    inputType,
    data,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  const notPrevented = target.dispatchEvent(event);
  return { canceled: !notPrevented };
}

interface PmNodeLike {
  content?: { size: number };
  textContent?: string;
  textBetween?: (from: number, to: number, blockSeparator: string, leafText: string) => string;
}

function getProseMirrorText(target: Element): string | null {
  try {
    const root = target.closest('.ProseMirror') ?? target.querySelector('.ProseMirror') ?? target;
    const desc = (root as unknown as { pmViewDesc?: { node?: PmNodeLike } }).pmViewDesc;
    const node = desc?.node;
    if (!node) return null;
    if (typeof node.textBetween === 'function' && node.content) {
      return node.textBetween(0, node.content.size, '\n', '\n');
    }
    return typeof node.textContent === 'string' ? node.textContent : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Google Docs canvas editor (hidden event-target iframe)
// ---------------------------------------------------------------------------

type PageWindow = Window & typeof globalThis;

interface DocsFrameTarget {
  iframe: HTMLIFrameElement;
  doc: Document;
  win: PageWindow;
  target: HTMLElement;
}

function docsFrameTarget(rootDoc: Document): DocsFrameTarget | null {
  const iframe = rootDoc.querySelector<HTMLIFrameElement>('iframe.docs-texteventtarget-iframe');
  if (!iframe) return null;
  let doc: Document | null = null;
  let win: PageWindow | null = null;
  try {
    doc = iframe.contentDocument;
    win = iframe.contentWindow as PageWindow | null;
  } catch {
    return null;
  }
  if (!doc || !win) return null;
  const active = doc.activeElement;
  let target: HTMLElement | null = null;
  if (active && active.nodeType === Node.ELEMENT_NODE) {
    const activeEl = active as HTMLElement;
    if (activeEl.isContentEditable || activeEl.getAttribute('role') === 'textbox') {
      target = activeEl;
    }
  }
  if (!target) {
    target =
      doc.querySelector<HTMLElement>('[contenteditable="true"], [role="textbox"]') ??
      (doc.body as HTMLElement | null);
  }
  if (!target) return null;
  return { iframe, doc, win, target };
}

function makeDocsKeyEvent(
  win: PageWindow,
  type: 'keydown' | 'keyup',
  spec: DocsKeySpec,
): KeyboardEvent {
  const event = new win.KeyboardEvent(type, {
    key: spec.key,
    code: spec.code,
    keyCode: spec.keyCode,
    which: spec.keyCode,
    charCode: 0,
    shiftKey: spec.shiftKey,
    ctrlKey: spec.ctrlKey,
    altKey: spec.altKey,
    metaKey: spec.metaKey,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  for (const property of ['keyCode', 'which'] as const) {
    try {
      Object.defineProperty(event, property, { get: () => spec.keyCode });
    } catch {
      // ignore read-only event property in this engine
    }
  }
  return event;
}

function makeDataTransfer(win: PageWindow): DataTransfer {
  try {
    return new win.DataTransfer();
  } catch {
    return new DataTransfer();
  }
}

function handleDocsMethod(
  method: string,
  rootDoc: Document,
  params: Record<string, unknown>,
): unknown {
  const ctx = docsFrameTarget(rootDoc);
  if (!ctx) throw new Error('Google Docs editing iframe not found');

  switch (method) {
    case 'docs:probe':
      return {
        available: true,
        activeTag: ctx.doc.activeElement?.tagName ?? null,
        targetTag: ctx.target.tagName,
        targetEditable: ctx.target.isContentEditable,
      };
    case 'docs:key': {
      const spec = parseDocsKeySpec(params.key);
      if (!spec) throw new Error('Invalid Docs key spec');
      ctx.target.dispatchEvent(makeDocsKeyEvent(ctx.win, 'keydown', spec));
      ctx.target.dispatchEvent(makeDocsKeyEvent(ctx.win, 'keyup', spec));
      return true;
    }
    case 'docs:copy': {
      const data = makeDataTransfer(ctx.win);
      const event = new ctx.win.ClipboardEvent('copy', {
        bubbles: true,
        cancelable: true,
        composed: true,
        clipboardData: data,
      });
      ctx.target.dispatchEvent(event);
      const result: DocsCopyResult = { text: '', html: '', data: {} };
      let types: string[] = [];
      try {
        types = Array.from(data.types);
      } catch {
        types = [];
      }
      for (const type of types) {
        if (type === 'Files') continue;
        let value = '';
        try {
          value = data.getData(type);
        } catch {
          value = '';
        }
        result.data[type] = value;
        if (type === 'text/plain') result.text = value;
        if (type === 'text/html') result.html = value;
      }
      return result;
    }
    case 'docs:paste': {
      const text = typeof params.text === 'string' ? params.text : '';
      const html = typeof params.html === 'string' ? params.html : '';
      if (text.length > MAX_TEXT_LENGTH || html.length > MAX_TEXT_LENGTH) {
        return { handled: false };
      }
      const data = makeDataTransfer(ctx.win);
      data.setData('text/plain', text);
      if (html) data.setData('text/html', html);
      const event = new ctx.win.ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        composed: true,
        clipboardData: data,
      });
      const notPrevented = ctx.target.dispatchEvent(event);
      if (!notPrevented) return { handled: true };
      // Some Chrome builds/models ignore untrusted paste events; fall back to
      // the editable document command so plain text still lands at the caret.
      try {
        const ok = ctx.win.document.execCommand('insertText', false, text);
        return { handled: ok };
      } catch {
        return { handled: false };
      }
    }
    case 'docs:focus':
      try {
        ctx.iframe.focus({ preventScroll: true });
        ctx.target.focus({ preventScroll: true });
        ctx.win.focus();
      } catch {
        // best-effort
      }
      return true;
    case 'docs:blur':
      try {
        ctx.target.blur();
        ctx.iframe.blur();
      } catch {
        // best-effort
      }
      return true;
    default:
      throw new Error(`Unknown Docs method: ${method}`);
  }
}

// ---------------------------------------------------------------------------
// Bridge request handler
// ---------------------------------------------------------------------------

function parseBridgeRequest(event: Event): BridgeRequestDetail | null {
  let raw: unknown;
  try {
    raw = (event as CustomEvent<unknown>).detail;
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== 'number' || !Number.isFinite(record.id)) return null;
  if (typeof record.method !== 'string') return null;
  let params: Record<string, unknown> = {};
  if (typeof record.params === 'object' && record.params !== null) {
    try {
      params = record.params as Record<string, unknown>;
    } catch {
      params = {};
    }
  }
  return { id: record.id, method: record.method, params };
}

function handleBridgeRequest(event: Event): void {
  const request = parseBridgeRequest(event);
  if (!request) return;

  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  const rawTarget = path.length > 0 ? path[0] : event.target;
  const target = rawTarget instanceof Element ? rawTarget : null;

  let response: BridgeResponseDetail;
  try {
    if (!target || !target.isConnected) throw new Error('Bridge target is not connected');
    const params = request.params ?? {};
    let result: unknown;
    if (request.method.startsWith('docs:')) {
      result = handleDocsMethod(request.method, target.ownerDocument, params);
    } else if (request.method.startsWith('monaco:')) {
      result = handleMonacoMethod(request.method, target, params);
    } else if (request.method === 'dom:beforeinput') {
      result = dispatchBeforeInput(target, params);
    } else if (request.method === 'pm:text') {
      result = getProseMirrorText(target);
    } else {
      throw new Error(`Unknown bridge method: ${request.method}`);
    }
    response = { id: request.id, ok: true, result };
  } catch (error) {
    response = {
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const responseTarget = target ?? document.documentElement;
  if (responseTarget) {
    try {
      responseTarget.dispatchEvent(
        new CustomEvent<BridgeResponseDetail>(BRIDGE_RESPONSE_EVENT, {
          detail: response,
          bubbles: true,
          composed: true,
        }),
      );
    } catch {
      // ignore dispatch failures (target detached between request and response)
    }
  }
  event.preventDefault();
}

export function installPageHelper(): void {
  document.addEventListener(REACT_SET_VALUE_EVENT, handleSetValue, true);
  document.addEventListener(BRIDGE_EVENT, handleBridgeRequest, true);
}
