import { createAdapter } from '../adapters/create-adapter.js';
import type { SurfaceAdapter, SurfaceCapabilities } from '../adapters/types.js';
import type { RegisterValue } from '../engine/index.js';
import {
  DEFAULT_SETTINGS,
  loadSettings,
  matchesSite,
  onSettingsChange,
  type Settings,
} from '../shared/settings.js';
import {
  deepActiveElement,
  describeUnsupportedTarget,
  eventElement,
  resolveEditableTarget,
  type SupportedElement,
} from './field-utils.js';
import {
  getHostRule,
  getSiteRule,
  isGoogleDocsDocument,
  isNotionHost,
  scratchFallbackHint,
} from '../shared/site-rules.js';
import {
  NotionAdapter,
  isNotionSurfaceElement,
  notionSurfaceHasEditableLeaves,
  resolveNotionSurface,
} from '../adapters/notion.js';
import { DocsController } from './docs/docs-controller.js';
import { Overlay } from './overlay.js';
import { ScratchBuffer } from './scratch.js';
import { Session } from './session.js';

let started = false;

const OWN_UI_HOST_ATTRIBUTES = [
  'data-vib-overlay',
  'data-vib-scratch',
  'data-vib-mirror',
  'data-vib-clipboard',
  'data-vib-docs-overlay',
];

const INTERACTIVE_CONTROL_SELECTOR = [
  'button',
  'a',
  'input',
  'textarea',
  'select',
  'option',
  'summary',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="slider"]',
  '[role="combobox"]',
].join(',');

function isInteractiveControl(element: Element): boolean {
  try {
    return element.closest(INTERACTIVE_CONTROL_SELECTOR) !== null;
  } catch {
    return false;
  }
}

function isOwnUiElement(element: Element): boolean {
  if (OWN_UI_HOST_ATTRIBUTES.some((attribute) => element.hasAttribute(attribute))) return true;
  const root = element.getRootNode();
  if (root instanceof ShadowRoot && root.host instanceof HTMLElement) {
    return OWN_UI_HOST_ATTRIBUTES.some((attribute) => root.host.hasAttribute(attribute));
  }
  return false;
}

interface FieldDiagnostics {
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

function describeField(element: Element): string {
  if (element instanceof HTMLInputElement) {
    const type = (element.getAttribute('type') ?? 'text').toLowerCase();
    return `input[type=${type}]`;
  }
  if (element instanceof HTMLTextAreaElement) return 'textarea';
  const tag = element.tagName.toLowerCase();
  const className = typeof (element as HTMLElement).className === 'string'
    ? (element as HTMLElement).className
    : '';
  const classes = className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
  return classes ? `${tag}.${classes}` : tag;
}

export function startContent(): void {
  if (started) return;
  started = true;

  let lastDiagnostics: FieldDiagnostics | null = null;
  const markInactive = (): void => {
    if (lastDiagnostics && lastDiagnostics.active) {
      lastDiagnostics = { ...lastDiagnostics, active: false };
    }
  };
  const openHelp = (): void => {
    try {
      void chrome.runtime.sendMessage({ type: 'vib:open-help' }).catch(() => undefined);
    } catch {
      // runtime unavailable after extension reload
    }
  };

  // Created lazily so non-whitelisted sites and non-editable pages get no injected UI.
  let overlay: Overlay | null = null;
  const getOverlay = (): Overlay => {
    if (!overlay) overlay = new Overlay();
    return overlay;
  };

  const registerHolder: { value: RegisterValue | null } = { value: null };
  const released = new WeakSet<Element>();
  let settings: Settings = { ...DEFAULT_SETTINGS, allowedSites: [] };
  let session: Session | null = null;
  let scratch: ScratchBuffer | null = null;
  let attachTimer: number | null = null;
  let docsController: DocsController | null = null;
  const notionHost = isNotionHost(window.location.href);

  // Whitelist model: Vim only attaches where the user explicitly allows the site.
  const isAllowed = (): boolean =>
    settings.enabled && matchesSite(window.location.href, settings.allowedSites);

  const createAdapterFor = (element: SupportedElement): SurfaceAdapter | null => {
    if (notionHost && isNotionSurfaceElement(element)) {
      return new NotionAdapter(element);
    }
    return createAdapter(element);
  };

  /** Resolve the focused/clicked element, keeping Notion panels unsupported. */
  const resolveTargetForPage = (candidate: Element | null): SupportedElement | null => {
    if (notionHost) {
      const surface = resolveNotionSurface(candidate);
      if (surface) {
        return notionSurfaceHasEditableLeaves(surface) ? surface : null;
      }
      const generic = resolveEditableTarget(candidate);
      if (
        generic instanceof HTMLInputElement ||
        generic instanceof HTMLTextAreaElement
      ) {
        return generic;
      }
      return null;
    }
    return resolveEditableTarget(candidate);
  };

  const notionPanelHint = (): string =>
    scratchFallbackHint('This Notion panel is not supported in place');

  const insertAssist = () => ({
    expandTabWidth: settings.expandTab ? settings.tabWidth : 0,
    autoIndent: settings.autoIndent,
    autoCloseBrackets: settings.autoCloseBrackets,
  });

  const disposeSession = (): void => {
    if (!session) return;
    const current = session;
    session = null;
    markInactive();
    current.dispose();
  };

  const clearAttachTimer = (): void => {
    if (attachTimer !== null) {
      window.clearTimeout(attachTimer);
      attachTimer = null;
    }
  };

  const writeFieldText = (element: SupportedElement, text: string): void => {
    const adapter = createAdapterFor(element);
    if (!adapter) return;
    const oldText = adapter.getText();
    if (oldText === text) return;
    const previousActive = deepActiveElement();
    adapter.replace(0, oldText.length, text);
    // Writing back to a contenteditable may need temporary focus; return it.
    if (
      previousActive instanceof HTMLElement &&
      previousActive.isConnected &&
      previousActive !== document.activeElement
    ) {
      previousActive.focus({ preventScroll: true });
    }
  };

  const launchFieldScratch = (
    element: SupportedElement,
    sourceAdapter: SurfaceAdapter,
    initialText: string,
  ): void => {
    if (scratch) return;
    clearAttachTimer();
    let instance: ScratchBuffer | null = null;
    instance = new ScratchBuffer({
      initialText,
      register: registerHolder.value,
      mode: 'field',
      clipboardSync: settings.clipboardSync,
      textWidth: settings.textWidth,
      insertAssist: insertAssist(),
      onHelp: openHelp,
      onRegister: (register) => {
        registerHolder.value = register;
      },
      onWrite: (text) => {
        writeFieldText(element, text);
      },
      onClose: () => {
        if (scratch === instance) scratch = null;
        if (!element.isConnected) return;
        // Monaco/framework hosts may need their adapter to move focus into the
        // real editing target; plain fields can be focused directly.
        sourceAdapter.focus();
        if (resolveEditableTarget(deepActiveElement()) !== element) {
          element.focus({ preventScroll: true });
        }
      },
    });
    scratch = instance;
  };

  const openScratch = (source: Session): void => {
    if (scratch) return;
    const element = source.adapter.element;
    const sourceAdapter = source.adapter;
    const initialText = source.engine.text;
    if (session === source) session = null;
    markInactive();
    source.dispose();
    launchFieldScratch(element, sourceAdapter, initialText);
  };

  const readSelectionText = (): string => {
    const active = deepActiveElement();
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
      try {
        const start = active.selectionStart;
        const end = active.selectionEnd;
        if (start !== null && end !== null && end > start) {
          return active.value.slice(start, end);
        }
      } catch {
        // exotic inputs may reject selection reads
      }
    }
    try {
      return window.getSelection()?.toString() ?? '';
    } catch {
      return '';
    }
  };

  const restoreFocus = (element: Element | null): void => {
    if (!(element instanceof HTMLElement) || !element.isConnected) return;
    if (isOwnUiElement(element)) return;
    if (element === document.body || element === document.documentElement) return;
    try {
      element.focus({ preventScroll: true });
    } catch {
      // element is not focusable
    }
  };

  const launchClipboardScratch = (initialText: string): void => {
    if (scratch) {
      scratch.focus();
      return;
    }
    const previousFocus = deepActiveElement();
    let instance: ScratchBuffer | null = null;
    instance = new ScratchBuffer({
      mode: 'clipboard',
      initialText,
      register: registerHolder.value,
      clipboardSync: settings.clipboardSync,
      textWidth: settings.textWidth,
      insertAssist: insertAssist(),
      onHelp: openHelp,
      onRegister: (register) => {
        registerHolder.value = register;
      },
      // Clipboard copy is done by ScratchBuffer; nothing else to write.
      onWrite: () => undefined,
      onClose: ({ copied }) => {
        if (scratch === instance) scratch = null;
        restoreFocus(previousFocus);
        if (copied) {
          getOverlay().showToast('Copied — press Ctrl+V to paste into the document.');
        }
      },
    });
    scratch = instance;
  };

  const openGlobalScratch = (): { ok: boolean; reason?: string } => {
    if (scratch) {
      scratch.focus();
      return { ok: true };
    }
    if (!settings.enabled) return { ok: false, reason: 'disabled' };

    if (session) {
      if (notionHost && session.adapter.kind === 'notion') {
        launchClipboardScratch(readSelectionText());
        return { ok: true };
      }
      openScratch(session);
      return { ok: true };
    }

    const active = resolveTargetForPage(deepActiveElement());
    if (active && !isOwnUiElement(active) && isAllowed()) {
      if (notionHost && isNotionSurfaceElement(active)) {
        launchClipboardScratch(readSelectionText());
        return { ok: true };
      }
      const adapter = createAdapterFor(active);
      if (adapter) {
        const siteRule = getSiteRule(window.location.href, adapter.element);
        if (!siteRule?.unsupportedReason) {
          clearAttachTimer();
          launchFieldScratch(active, adapter, adapter.getText());
          return { ok: true };
        }
      }
    }

    // On a non-whitelisted site the manual scratch stays clipboard-only: the
    // page's fields are never modified unless the user explicitly pastes back.
    launchClipboardScratch(readSelectionText());
    return { ok: true };
  };

  if (window === window.top && isGoogleDocsDocument(window.location.href)) {
    docsController = new DocsController({
      isAllowed,
      onOpenScratch: () => {
        openGlobalScratch();
      },
    });
    docsController.start();
  }

  const attach = (element: SupportedElement): void => {
    if (session) return;
    if (scratch) return;
    if (!isAllowed()) return;
    if (released.has(element)) return;
    const activeTarget = resolveTargetForPage(deepActiveElement());
    if (activeTarget !== element) return;

    const adapter = createAdapterFor(element);
    if (!adapter) {
      lastDiagnostics = {
        supported: false,
        adapter: null,
        field: describeField(element),
        capabilities: null,
        mode: null,
        active: false,
        reason: 'No adapter available for this field on this page',
        url: window.location.href,
        timestamp: Date.now(),
      };
      return;
    }
    const siteRule = getSiteRule(window.location.href, adapter.element);
    const notionBlocked =
      notionHost &&
      adapter.kind !== 'notion' &&
      !(adapter.element instanceof HTMLInputElement) &&
      !(adapter.element instanceof HTMLTextAreaElement)
        ? notionPanelHint()
        : null;
    const unsupportedReason = siteRule?.unsupportedReason ?? notionBlocked;
    if (unsupportedReason) {
      lastDiagnostics = {
        supported: false,
        adapter: null,
        field: describeField(adapter.element),
        capabilities: null,
        mode: null,
        active: false,
        reason: unsupportedReason,
        url: window.location.href,
        timestamp: Date.now(),
      };
      getOverlay().showToast(unsupportedReason);
      return;
    }

    // Publish diagnostics before the session render makes the badge visible,
    // so a popup query right after focus never sees a stale/null entry.
    lastDiagnostics = {
      supported: true,
      adapter: adapter.kind,
      field: describeField(adapter.element),
      capabilities: { ...adapter.capabilities },
      mode: settings.startMode === 'insert' ? 'insert' : 'normal',
      active: true,
      reason: null,
      url: window.location.href,
      timestamp: Date.now(),
    };

    let created: Session | null = null;
    created = new Session({
      adapter,
      overlay: getOverlay(),
      startMode: settings.startMode,
      blockNormalEnter: siteRule?.blockNormalEnter ?? false,
      register: registerHolder.value,
      clipboardSync: settings.clipboardSync,
      textWidth: settings.textWidth,
      insertAssist: insertAssist(),
      onHelp: openHelp,
      onRegister: (register) => {
        registerHolder.value = register;
      },
      onRelease: (releasedElement) => {
        released.add(releasedElement);
        markInactive();
        if (session === created) session = null;
      },
      onScratch: () => {
        if (session !== created || !created) return;
        if (notionHost && adapter.kind === 'notion') {
          launchClipboardScratch(readSelectionText());
          return;
        }
        openScratch(created);
      },
    });
    session = created;
  };

  const scheduleAttach = (element: SupportedElement): void => {
    clearAttachTimer();
    // Let the browser finish placing the caret for the focus/mousedown first.
    attachTimer = window.setTimeout(() => {
      attachTimer = null;
      attach(element);
    }, 0);
  };

  const handleFocusIn = (event: FocusEvent): void => {
    const rawTarget = eventElement(event);
    if (rawTarget && docsController?.handlesElement(rawTarget)) return;
    const active = deepActiveElement();
    let element: SupportedElement | null = null;
    if (notionHost) {
      const surface = resolveNotionSurface(rawTarget) ?? resolveNotionSurface(active);
      if (surface) {
        if (!notionSurfaceHasEditableLeaves(surface)) {
          if (isAllowed()) {
            const reason = scratchFallbackHint('Notion blocks are not editable in place here');
            lastDiagnostics = {
              supported: false,
              adapter: null,
              field: describeField(rawTarget ?? surface),
              capabilities: null,
              mode: null,
              active: false,
              reason,
              url: window.location.href,
              timestamp: Date.now(),
            };
            getOverlay().showToast(reason);
          }
          return;
        }
        element = surface;
      } else {
        const generic = resolveEditableTarget(rawTarget) ?? resolveEditableTarget(active);
        if (
          generic &&
          !(generic instanceof HTMLInputElement) &&
          !(generic instanceof HTMLTextAreaElement)
        ) {
          const reason = notionPanelHint();
          if (isAllowed() && rawTarget && !isOwnUiElement(rawTarget)) {
            lastDiagnostics = {
              supported: false,
              adapter: null,
              field: describeField(rawTarget),
              capabilities: null,
              mode: null,
              active: false,
              reason,
              url: window.location.href,
              timestamp: Date.now(),
            };
            getOverlay().showToast(reason);
          }
          return;
        }
        element = generic;
      }
    } else {
      element = resolveEditableTarget(rawTarget);
    }
    if (!element) {
      element = resolveTargetForPage(active);
      if (!element) {
        // Tier 4: editable-looking but unsupported (canvas helper, custom
        // textbox, Draft.js, ...), or a host whose canvas editor is known to
        // need the global scratch buffer (Sheets/Slides, Word Online).
        if (rawTarget && !isOwnUiElement(rawTarget) && isAllowed()) {
          let reason = describeUnsupportedTarget(rawTarget) ?? describeUnsupportedTarget(active);
          if (!reason && !docsController?.isReady()) {
            const hostRule = getHostRule(window.location.href);
            if (hostRule?.unsupportedEditorReason && !isInteractiveControl(rawTarget)) {
              reason = hostRule.unsupportedEditorReason;
            }
          }
          if (reason) {
            lastDiagnostics = {
              supported: false,
              adapter: null,
              field: describeField(rawTarget),
              capabilities: null,
              mode: null,
              active: false,
              reason,
              url: window.location.href,
              timestamp: Date.now(),
            };
            getOverlay().showToast(reason);
          }
        }
        return;
      }
    }
    if (isOwnUiElement(element)) return;
    if (!isAllowed()) return;
    if (released.has(element)) return;
    if (session) {
      if (session.adapter.element === element) return;
      disposeSession();
    }
    if (scratch) return;
    scheduleAttach(element);
  };

  const handleFocusOut = (event: FocusEvent): void => {
    const raw = eventElement(event);
    if (notionHost && session && session.adapter.kind === 'notion' && raw) {
      const surface = session.adapter.element;
      if (surface === raw || surface.contains(raw)) {
        const related = event.relatedTarget as Element | null;
        if (related && (related === surface || surface.contains(related))) return;
        if (session.adapter.isBusy?.()) return;
        const activeNow = deepActiveElement();
        if (activeNow && (activeNow === surface || surface.contains(activeNow))) return;
        if (related && related !== document.body && related !== document.documentElement) {
          disposeSession();
          return;
        }
        const current = session;
        window.setTimeout(() => {
          if (session !== current || current.isDisposed) return;
          const active = deepActiveElement();
          if (
            active &&
            (active === current.adapter.element || current.adapter.element.contains(active))
          ) {
            return;
          }
          disposeSession();
        }, 0);
        return;
      }
    }
    const resolved = resolveTargetForPage(raw);
    const element = resolved ?? raw;
    if (!element) return;

    if (released.has(element)) released.delete(element);

    if (session && session.adapter.element === element) {
      const current = session;
      const related = event.relatedTarget as Element | null;
      const movedToElement =
        related && related !== document.body && related !== document.documentElement;
      if (
        movedToElement ||
        related instanceof HTMLIFrameElement ||
        document.activeElement instanceof HTMLIFrameElement
      ) {
        disposeSession();
      } else {
        // Clicking into a child frame focuses the iframe slightly after this
        // focusout and never reaches this frame's pointerdown listener. Wait
        // one task so the iframe shows up as activeElement and the
        // focus-steal guard does not steal focus back from the iframe.
        window.setTimeout(() => {
          if (session !== current || current.isDisposed) return;
          if (document.activeElement instanceof HTMLIFrameElement) {
            disposeSession();
            return;
          }
          if (current.maybeGuardBlur(event)) return;
          disposeSession();
        }, 0);
      }
    }

    if (attachTimer !== null) {
      const active = deepActiveElement();
      if (active === element || !resolveTargetForPage(active)) clearAttachTimer();
    }
  };

  const handleShortcutKey = (event: KeyboardEvent): void => {
    if (
      event.isComposing ||
      event.repeat ||
      event.ctrlKey ||
      !event.shiftKey ||
      event.code !== 'KeyE' ||
      (!event.altKey && !event.metaKey)
    ) {
      return;
    }
    if (!settings.enabled) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openGlobalScratch();
  };

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (!session) return;
    // Synthetic keys dispatched by a dedicated adapter (e.g. Notion's block
    // split Enter) go to the host editor, not back into our Vim session.
    if ((event as KeyboardEvent & { __vibInternal?: boolean }).__vibInternal) return;
    session.handleKey(event);
    if (lastDiagnostics && lastDiagnostics.active) {
      const mode = session.engine.mode;
      if (lastDiagnostics.mode !== mode) lastDiagnostics = { ...lastDiagnostics, mode };
    }
  };

  document.addEventListener('focusin', handleFocusIn, true);
  document.addEventListener('focusout', handleFocusOut, true);
  window.addEventListener('keydown', handleShortcutKey, true);
  window.addEventListener('keydown', handleKeyDown, true);

  const applySettings = (next: Settings): void => {
    settings = next;
    docsController?.refresh();
    if (!isAllowed()) {
      clearAttachTimer();
      disposeSession();
      return;
    }
    // Re-enabling while a supported field is already focused attaches right away.
    if (!session && !scratch) {
      const active = resolveTargetForPage(deepActiveElement());
      if (active && !isOwnUiElement(active) && !released.has(active)) scheduleAttach(active);
    }
  };

  onSettingsChange(applySettings);

  try {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (
        message &&
        typeof message === 'object' &&
        (message as { type?: string }).type === 'vib:open-scratch'
      ) {
        if (window !== window.top) return false;
        sendResponse(openGlobalScratch());
        return false;
      }
      if (
        message &&
        typeof message === 'object' &&
        (message as { type?: string }).type === 'vib:diagnostics'
      ) {
        // Every frame has its own content script and receives the broadcast
        // tabs.sendMessage. Only the frame that owns focus (or the last active
        // session) answers, otherwise an idle iframe's null summary could win
        // the race against the top frame's real diagnostics.
        const focusInChildFrame = document.activeElement instanceof HTMLIFrameElement;
        const docsManaged = docsController !== null && isGoogleDocsDocument(window.location.href);
        const diagnostics =
          docsManaged && docsController ? docsController.getDiagnostics() : lastDiagnostics;
        const ownsDocsFrame =
          docsManaged &&
          document.activeElement instanceof HTMLIFrameElement &&
          docsController !== null &&
          docsController.handlesElement(document.activeElement);
        const ownsFocus =
          ownsDocsFrame ||
          (!focusInChildFrame &&
            (document.hasFocus() || diagnostics?.active === true));
        if (diagnostics && ownsFocus) {
          sendResponse({
            ok: true,
            diagnostics,
            url: window.location.href,
            frame: window === window.top ? 'top' : 'subframe',
          });
        }
      }
      return false;
    });
  } catch {
    // runtime messaging unavailable
  }

  void loadSettings().then((loaded) => {
    applySettings(loaded);
    const active = resolveTargetForPage(deepActiveElement());
    if (active && !isOwnUiElement(active) && isAllowed() && !released.has(active) && !session && !scratch) {
      scheduleAttach(active);
    }
  });
}
