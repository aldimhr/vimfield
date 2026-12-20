import { scratchFallbackHint } from '../shared/site-rules.js';

export type TextField = HTMLInputElement | HTMLTextAreaElement;
export type SupportedElement = TextField | HTMLElement;

/**
 * Chrome only exposes the selection API on these input types.
 * `number`, `email`, `date`, ... return null / throw InvalidStateError.
 */
export const SUPPORTED_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'password']);

/** Framework editors with dedicated adapters (or T4 handling). */
export const FRAMEWORK_EDITOR_SELECTOR = [
  '.ProseMirror',
  '.cm-content',
  '.cm-editor',
  '[data-lexical-editor]',
  '[data-slate-editor]',
  '.monaco-editor',
  '.DraftEditor-root',
  '[data-contents="true"]',
].join(',');

const KNOWN_CANVAS_HELPERS = [
  '.docs-texteventtarget',
  '.docs-texteventtarget-iframe',
  '.kix-appview-editor',
].join(',');

export function isTextField(element: Element | null | undefined): element is TextField {
  return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
}

/** True for editable text controls the Tier 1 adapter can handle. */
export function isSupportedField(element: Element | null | undefined): element is TextField {
  if (!element) return false;
  if (element instanceof HTMLTextAreaElement) {
    return !element.disabled && !element.readOnly;
  }
  if (element instanceof HTMLInputElement) {
    if (element.disabled || element.readOnly) return false;
    const type = (element.getAttribute('type') ?? 'text').toLowerCase();
    if (!SUPPORTED_INPUT_TYPES.has(type)) return false;
    try {
      return element.selectionStart !== null;
    } catch {
      return false;
    }
  }
  return false;
}

export type FrameworkKind =
  | 'prosemirror'
  | 'lexical'
  | 'slate'
  | 'codemirror'
  | 'monaco'
  | 'draftjs'
  | null;

export function detectFramework(element: Element): FrameworkKind {
  if (element.closest('.monaco-editor')) return 'monaco';
  if (element.closest('.ProseMirror')) return 'prosemirror';
  if (element.closest('[data-lexical-editor]')) return 'lexical';
  if (element.closest('[data-slate-editor]')) return 'slate';
  if (element.closest('.cm-content, .cm-editor')) return 'codemirror';
  if (element.closest('.DraftEditor-root, [data-contents="true"]')) return 'draftjs';
  return null;
}

function isHiddenEditableHelper(host: HTMLElement): boolean {
  if (host.getAttribute('aria-hidden') === 'true') return true;
  if (host.matches(KNOWN_CANVAS_HELPERS) || host.closest(KNOWN_CANVAS_HELPERS)) return true;
  const rect = host.getBoundingClientRect();
  return rect.width < 2 || rect.height < 2;
}

/**
 * Resolve any focused/clicked element to the editing surface the extension can
 * drive: an input/textarea, a contenteditable host, a framework root, or the
 * `.monaco-editor` host for Monaco's hidden textarea. Returns null for
 * unsupported controls, hidden canvas helpers and non-editable elements.
 */
export function resolveEditableTarget(element: Element | null | undefined): SupportedElement | null {
  if (!element) return null;

  // Monaco focuses a hidden textarea inside the editor; use the editor host.
  const monacoHost = element.closest?.('.monaco-editor');
  if (monacoHost instanceof HTMLElement) return monacoHost;

  if (isSupportedField(element)) return element;
  if (!(element instanceof HTMLElement)) return null;
  if (!element.isContentEditable) return null;

  let host: HTMLElement = element;
  while (host.parentElement && host.parentElement.isContentEditable) {
    host = host.parentElement;
  }

  if (host.getAttribute('aria-readonly') === 'true') return null;
  if (host.getAttribute('aria-disabled') === 'true') return null;
  if (isHiddenEditableHelper(host)) return null;

  // Draft.js (legacy) ignores DOM-based and synthetic beforeinput edits, so it
  // is handled as Tier 4 (hint toast, stays native) rather than risking desync.
  if (host.closest('.DraftEditor-root, [data-contents="true"]')) return null;

  const frameworkRoot = host.closest(FRAMEWORK_EDITOR_SELECTOR);
  if (frameworkRoot instanceof HTMLElement) return frameworkRoot;
  return host;
}

/** True when the element is (or resolves to) a supported editing surface. */
export function isSupportedElement(element: Element | null | undefined): element is SupportedElement {
  return resolveEditableTarget(element) !== null;
}

/**
 * Explain why an editable-looking target is not supported in place (Tier 4),
 * so the app can show a "use :e" hint instead of silently doing nothing.
 */
export function describeUnsupportedTarget(element: Element | null | undefined): string | null {
  if (!element) return null;
  if (element.closest(KNOWN_CANVAS_HELPERS)) {
    return scratchFallbackHint('Canvas-style editors are not supported in place');
  }
  if (element.closest('.DraftEditor-root, [data-contents="true"]')) {
    return scratchFallbackHint('This rich editor is not supported in place yet');
  }
  if (element instanceof HTMLElement && element.isContentEditable) {
    let host: HTMLElement = element;
    while (host.parentElement && host.parentElement.isContentEditable) host = host.parentElement;
    if (isHiddenEditableHelper(host)) {
      return scratchFallbackHint('This editor is not supported in place');
    }
  }
  const role = element.getAttribute('role');
  if (role === 'textbox' && !(element instanceof HTMLInputElement) && !(element instanceof HTMLTextAreaElement)) {
    if (!(element instanceof HTMLElement) || !element.isContentEditable) {
      return scratchFallbackHint('Custom textbox not supported in place');
    }
  }
  return null;
}

/** Active element, piercing open shadow roots. */
export function deepActiveElement(root: Document = document): Element | null {
  let active: Element | null = root.activeElement;
  while (active && active.shadowRoot && active.shadowRoot.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

/** Real target of an event, even when dispatched inside a shadow tree. */
export function eventElement(event: Event): Element | null {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  const target = path.length > 0 ? path[0] : event.target;
  return target instanceof Element ? target : null;
}

export function isElementFocused(element: Element): boolean {
  return deepActiveElement() === element;
}
