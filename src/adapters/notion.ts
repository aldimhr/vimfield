import {
  buildContentMap,
  caretRectFromContent,
  offsetToPoint,
  pointToOffset,
  rangeFor,
  type ContentMap,
} from './contenteditable-map.js';
import {
  buildNotionModel,
  offsetToLocation,
  planNotionTextChange,
  type NotionEditPlan,
  type NotionModel,
} from './notion-model.js';
import type { CaretRect, SurfaceAdapter, SurfaceCapabilities } from './types.js';
import { deepActiveElement } from '../content/field-utils.js';

const LEAF_SELECTOR = '[data-content-editable-leaf], [data-content-editable-leaf="true"]';
const LEAF_FALLBACK_SELECTOR = '[contenteditable="true"]';
const NON_PAGE_SELECTOR = [
  '[role="dialog"]',
  '.notion-overlay-container',
  '.notion-sidebar-container',
  '.notion-sidebar',
  '.notion-topbar',
  'nav',
  'aside',
  '[class*="discussion"]',
  '.notion-agent-writer-ui',
].join(',');

const SELECTION_SETTLE_MS = 40;
const EDIT_WAIT_MS = 1200;
const POLL_MS = 12;
const CUT_WAIT_MS = 1200;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(Math.trunc(value), max));
}

function isEditableLeaf(element: HTMLElement): boolean {
  if (!element.isConnected) return false;
  if (element.getAttribute('contenteditable') === 'false') return false;
  if (element.matches('.content-editable-void-no-select')) return false;
  if (!element.isContentEditable) return false;
  try {
    if (element.getClientRects().length === 0) return false;
  } catch {
    return false;
  }
  return true;
}

function leafIsExcluded(element: HTMLElement): boolean {
  if (element.closest('[class*="discussion"], .notion-agent-writer-ui')) return true;
  if (
    element.closest('[role="dialog"], .notion-overlay-container') &&
    !element.closest('.notion-peek-renderer')
  ) {
    return true;
  }
  return false;
}

function findLeafElements(surface: HTMLElement): HTMLElement[] {
  let candidates = Array.from(surface.querySelectorAll<HTMLElement>(LEAF_SELECTOR));
  if (candidates.length === 0) {
    candidates = Array.from(surface.querySelectorAll<HTMLElement>(LEAF_FALLBACK_SELECTOR));
  }
  const result: HTMLElement[] = [];
  const seenBlocks = new Set<string>();
  for (const candidate of candidates) {
    if (!isEditableLeaf(candidate)) continue;
    if (leafIsExcluded(candidate)) continue;
    // Wrapper contenteditables contain the real leaf (e.g. the page-title
    // wrapper around the H1 leaf or the page root around every leaf).
    const nested = candidate.querySelector<HTMLElement>(
      `${LEAF_SELECTOR}, ${LEAF_FALLBACK_SELECTOR}`,
    );
    if (nested && nested !== candidate && nested.isContentEditable) continue;
    const blockId = candidate.closest('[data-block-id]')?.getAttribute('data-block-id') ?? null;
    if (blockId) {
      if (seenBlocks.has(blockId)) continue;
      seenBlocks.add(blockId);
    }
    result.push(candidate);
  }
  return result;
}

/**
 * Resolve the Notion page surface (main frame or peek) for a focus target.
 * Returns null for sidebar/dialog inputs and ordinary form controls.
 */
export function resolveNotionSurface(target: Element | null): HTMLElement | null {
  if (!(target instanceof Element) || !target.isConnected) return null;
  if (target.closest('input, textarea, select')) return null;
  const peek = target.closest<HTMLElement>('.notion-peek-renderer');
  if (peek) return peek;
  if (target.closest(NON_PAGE_SELECTOR)) return null;
  const frame = target.closest<HTMLElement>('.notion-frame');
  if (frame) return frame;
  const root = target.closest<HTMLElement>('[data-content-editable-root], .notion-page-content');
  if (root) return root;
  return null;
}

export function isNotionSurfaceElement(element: Element | null): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    element.matches('.notion-peek-renderer, .notion-frame, [data-content-editable-root], .notion-page-content') &&
    resolveNotionSurface(element) === element
  );
}

export function notionSurfaceHasEditableLeaves(element: Element): boolean {
  return element instanceof HTMLElement && findLeafElements(element).length > 0;
}

interface LiveLeaf {
  id: string;
  leaf: HTMLElement;
  block: Element | null;
  map: ContentMap;
  text: string;
  start: number;
  end: number;
}

interface LiveDoc {
  leaves: LiveLeaf[];
  text: string;
  model: NotionModel;
}

interface CursorAnchor {
  blockId: string;
  localOffset: number;
  globalOffset: number;
}

interface DomPointLocation {
  global: number;
  blockId: string;
  localOffset: number;
}

type AdapterTask =
  | {
      kind: 'replace';
      from: number;
      to: number;
      text: string;
      baseText: string;
      expectedText: string;
    }
  | { kind: 'cursor'; from: number; to: number; activate: boolean };

/**
 * Dedicated adapter for Notion's block-tree contenteditable editor.
 *
 * Notion is a controlled contenteditable: each block is its own leaf, focus
 * normally lives on the page root, and React re-renders leaves after edits.
 * The adapter keeps a virtual multi-line text buffer over the editable leaves
 * and serializes edits into block-aware primitives (Range + execCommand
 * insertText/delete, native cut for whole blocks, synthetic Enter for block
 * splits), waiting for Notion's DOM to commit after each step.
 */
export class NotionAdapter implements SurfaceAdapter {
  readonly kind = 'notion';
  readonly element: HTMLElement;
  readonly capabilities: SurfaceCapabilities = {
    supportsMultiline: true,
    richText: true,
    selectionDrift: true,
  };

  private logicalText = '';
  private logicalSelection = { from: 0, to: 0 };
  private visualOverride: { from: number; to: number } | null = null;
  private lastCursor: CursorAnchor | null = null;

  private queue: AdapterTask[] = [];
  private busy = false;
  private onSettledCallback: (() => void) | null = null;
  private disposed = false;

  private anonIds = new WeakMap<HTMLElement, string>();
  private anonCounter = 0;
  private suppressNextCut = false;

  constructor(surface: HTMLElement) {
    this.element = surface;
    const live = this.scanLive();
    this.logicalText = live.text;
    this.logicalSelection = { from: 0, to: 0 };

    window.addEventListener('pointerdown', this.onPointerDown, { capture: true, passive: true });
    window.addEventListener('cut', this.onWindowCut, false);
    this.element.addEventListener('input', this.onInput, true);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.queue.length = 0;
    window.removeEventListener('pointerdown', this.onPointerDown, true);
    window.removeEventListener('cut', this.onWindowCut, false);
    this.element.removeEventListener('input', this.onInput, true);
  }

  // ------------------------------------------------------------------
  // Live DOM model
  // ------------------------------------------------------------------

  private idForLeaf(leaf: HTMLElement): string {
    const blockId = leaf.closest('[data-block-id]')?.getAttribute('data-block-id');
    if (blockId) return blockId;
    let id = this.anonIds.get(leaf);
    if (!id) {
      this.anonCounter += 1;
      id = `__anon_${this.anonCounter}`;
      this.anonIds.set(leaf, id);
    }
    return id;
  }

  private scanLive(): LiveDoc {
    const elements = this.element.isConnected ? findLeafElements(this.element) : [];
    const raw: Array<{
      id: string;
      leaf: HTMLElement;
      block: Element | null;
      map: ContentMap;
      text: string;
    }> = [];
    const seen = new Set<string>();
    const texts: string[] = [];
    for (const leaf of elements) {
      let map: ContentMap;
      try {
        map = buildContentMap(leaf);
      } catch {
        continue;
      }
      const text = map.text;
      const id = this.idForLeaf(leaf);
      if (seen.has(id)) continue;
      seen.add(id);
      raw.push({
        id,
        leaf,
        block: leaf.closest('[data-block-id]'),
        map,
        text,
      });
      texts.push(text);
    }
    const model = buildNotionModel(texts);
    const leaves: LiveLeaf[] = raw.map((entry, index) => {
      const info = model.leaves[index]!;
      return { ...entry, start: info.start, end: info.end };
    });
    return { leaves, text: model.text, model };
  }

  private resolveLeaf(id: string): LiveLeaf | null {
    const live = this.scanLive();
    return live.leaves.find((entry) => entry.id === id) ?? null;
  }

  getText(): string {
    if (this.busy) return this.logicalText;
    const live = this.scanLive();
    this.logicalText = live.text;
    return live.text;
  }

  getCaret(): number {
    if (this.visualOverride) return this.visualOverride.to;
    const dom = this.readDomSelection();
    if (dom) return dom.to;
    if (this.busy) return this.logicalSelection.to;
    return this.resolveLastCursor();
  }

  getSelection(): { from: number; to: number } {
    if (this.visualOverride) return { ...this.visualOverride };
    const dom = this.readDomSelection();
    if (dom) return dom;
    if (this.busy) return { ...this.logicalSelection };
    const caret = this.resolveLastCursor();
    return { from: caret, to: caret };
  }

  private resolveLastCursor(): number {
    const live = this.scanLive();
    if (!this.lastCursor) return 0;
    const index = live.leaves.findIndex((entry) => entry.id === this.lastCursor!.blockId);
    if (index < 0) {
      return clamp(this.lastCursor.globalOffset, 0, live.text.length);
    }
    const entry = live.leaves[index]!;
    const local = clamp(this.lastCursor.localOffset, 0, entry.text.length);
    return entry.start + local;
  }

  private mapDomPoint(
    live: LiveDoc,
    node: Node,
    offset: number,
  ): DomPointLocation | null {
    for (const entry of live.leaves) {
      if (entry.leaf !== node && !entry.leaf.contains(node)) continue;
      try {
        const local = offsetToLocalInMap(entry.map, node, offset);
        if (local === null) return null;
        return {
          global: entry.start + local,
          blockId: entry.id,
          localOffset: local,
        };
      } catch {
        return null;
      }
    }
    return null;
  }

  private readDomSelection(): { from: number; to: number } | null {
    let selection: Selection | null = null;
    try {
      selection = window.getSelection();
    } catch {
      return null;
    }
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    const live = this.scanLive();
    if (live.leaves.length === 0) return null;
    const start = this.mapDomPoint(live, range.startContainer, range.startOffset);
    const end = this.mapDomPoint(live, range.endContainer, range.endOffset);
    if (!start || !end) return null;
    const from = Math.min(start.global, end.global);
    const to = Math.max(start.global, end.global);
    const caret = start.global <= end.global ? end : start;
    this.lastCursor = {
      blockId: caret.blockId,
      localOffset: caret.localOffset,
      globalOffset: caret.global,
    };
    return { from, to };
  }

  // ------------------------------------------------------------------
  // Selection commands
  // ------------------------------------------------------------------

  private focusLeaf(leaf: HTMLElement): void {
    if (!leaf.isConnected) return;
    const active = deepActiveElement();
    if (
      active &&
      (active === leaf || active.contains(leaf) || leaf.contains(active))
    ) {
      return;
    }
    try {
      leaf.focus({ preventScroll: true });
    } catch {
      // ignore focus failures on detached/non-focusable leaves
    }
    try {
      const rect = leaf.getBoundingClientRect();
      if (rect.height > 0 && (rect.bottom < 0 || rect.top > window.innerHeight)) {
        leaf.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    } catch {
      // ignore scroll errors
    }
  }

  private setRangeInLeaf(entry: LiveLeaf, localFrom: number, localTo: number): boolean {
    const selection = window.getSelection();
    if (!selection) return false;
    try {
      const range = rangeFor(entry.map, localFrom, localTo);
      selection.removeAllRanges();
      selection.addRange(range);
      return true;
    } catch {
      return false;
    }
  }

  private applySelectionNow(
    from: number,
    to: number,
    options: { focus: boolean } = { focus: true },
  ): boolean {
    const live = this.scanLive();
    const startLoc = offsetToLocation(live.model, from);
    const endLoc = offsetToLocation(live.model, to);
    if (!startLoc || !endLoc) return false;
    const startLeaf = live.leaves[startLoc.leafIndex];
    const endLeaf = live.leaves[endLoc.leafIndex];
    if (!startLeaf || !endLeaf) return false;
    if (options.focus) this.focusLeaf(startLeaf.leaf);
    const selection = window.getSelection();
    if (!selection) return false;
    try {
      let range: Range;
      if (startLoc.leafIndex === endLoc.leafIndex) {
        range = rangeFor(startLeaf.map, startLoc.localOffset, endLoc.localOffset);
      } else {
        const startPoint = offsetToPoint(startLeaf.map, startLoc.localOffset);
        const endPoint = offsetToPoint(endLeaf.map, endLoc.localOffset);
        range = document.createRange();
        range.setStart(startPoint.node, startPoint.offset);
        range.setEnd(endPoint.node, endPoint.offset);
      }
      selection.removeAllRanges();
      selection.addRange(range);
    } catch {
      return false;
    }
    if (startLoc.leafIndex === endLoc.leafIndex && startLoc.localOffset === endLoc.localOffset) {
      this.lastCursor = {
        blockId: startLeaf.id,
        localOffset: startLoc.localOffset,
        globalOffset: from,
      };
    } else {
      this.lastCursor = {
        blockId: endLeaf.id,
        localOffset: endLoc.localOffset,
        globalOffset: to,
      };
    }
    return true;
  }

  setCursor(offset: number): void {
    if (this.disposed) return;
    this.visualOverride = null;
    const max = (this.busy ? this.logicalText : this.getText()).length;
    const target = clamp(offset, 0, max);
    this.logicalSelection = { from: target, to: target };
    if (this.busy) {
      this.queue.push({ kind: 'cursor', from: target, to: target, activate: false });
      this.kick();
      return;
    }
    this.applySelectionNow(target, target);
  }

  setSelection(from: number, to: number): void {
    if (this.disposed) return;
    if (from === to) {
      this.setCursor(from);
      return;
    }
    const max = (this.busy ? this.logicalText : this.getText()).length;
    const a = clamp(Math.min(from, to), 0, max);
    const b = clamp(Math.max(from, to), 0, max);
    this.logicalSelection = { from: a, to: b };
    this.visualOverride = { from: a, to: b };
    if (this.busy) {
      this.queue.push({ kind: 'cursor', from: a, to: b, activate: false });
      this.kick();
      return;
    }
    this.applySelectionNow(a, b);
  }

  beginInsert(offset: number): void {
    if (this.disposed) return;
    this.visualOverride = null;
    const max = (this.busy ? this.logicalText : this.getText()).length;
    const target = clamp(offset, 0, max);
    this.logicalSelection = { from: target, to: target };
    this.queue.push({ kind: 'cursor', from: target, to: target, activate: true });
    this.kick();
  }

  endInsert(): void {
    // no-op: Notion's native Insert typing is kept as-is.
  }

  focus(): void {
    if (this.disposed) return;
    const live = this.scanLive();
    if (live.leaves.length === 0) return;
    const anchorIndex = this.lastCursor
      ? live.leaves.findIndex((entry) => entry.id === this.lastCursor!.blockId)
      : -1;
    const entry = anchorIndex >= 0 ? live.leaves[anchorIndex]! : live.leaves[0]!;
    this.focusLeaf(entry.leaf);
    this.applySelectionNow(this.logicalSelection.from, this.logicalSelection.to, {
      focus: false,
    });
  }

  isFocused(): boolean {
    const active = deepActiveElement();
    if (!active || !this.element.isConnected) return false;
    return this.element.contains(active) || this.element === active;
  }

  getFieldRect(): DOMRect {
    const content =
      this.element.querySelector<HTMLElement>('.notion-page-content') ?? this.element;
    const rect = content.getBoundingClientRect();
    const viewportWidth = window.innerWidth || 0;
    const viewportHeight = window.innerHeight || 0;
    const left = Math.max(rect.left, 0);
    const top = Math.max(rect.top, 0);
    const right = Math.min(rect.right || viewportWidth, viewportWidth);
    const bottom = Math.min(rect.bottom || viewportHeight, viewportHeight);
    if (right > left && bottom > top) {
      return new DOMRect(left, top, right - left, bottom - top);
    }
    const live = this.scanLive();
    const fallback = live.leaves[0]?.leaf.getBoundingClientRect();
    if (fallback) return fallback;
    return new DOMRect(0, 0, viewportWidth, viewportHeight);
  }

  getCaretRect(offset: number): CaretRect | null {
    if (!this.element.isConnected) return null;
    const live = this.scanLive();
    if (live.leaves.length === 0) return null;
    const clamped = clamp(offset, 0, live.text.length);
    const loc = offsetToLocation(live.model, clamped);
    if (!loc) return null;
    const entry = live.leaves[loc.leafIndex];
    if (!entry) return null;
    const rect = caretRectFromContent(entry.leaf, entry.map, loc.localOffset);
    if (!rect) return null;
    return {
      left: rect.left,
      top: rect.top,
      width: Math.max(2, rect.width || 8),
      height: Math.max(2, rect.height || 18),
    };
  }

  // ------------------------------------------------------------------
  // Replacement queue
  // ------------------------------------------------------------------

  isBusy(): boolean {
    return this.busy;
  }

  setOnSettled(callback: () => void): void {
    this.onSettledCallback = callback;
  }

  replace(from: number, to: number, text: string): boolean {
    if (this.disposed) return false;
    const base = this.busy ? this.logicalText : this.getText();
    const start = clamp(from, 0, base.length);
    const end = Math.max(start, clamp(to, 0, base.length));
    const expected = base.slice(0, start) + text + base.slice(end);
    if (expected === base) return true;
    this.queue.push({
      kind: 'replace',
      from: start,
      to: end,
      text,
      baseText: base,
      expectedText: expected,
    });
    this.logicalText = expected;
    this.visualOverride = null;
    this.kick();
    return true;
  }

  private kick(): void {
    if (this.busy || this.disposed) return;
    this.busy = true;
    void this.flush();
  }

  private async flush(): Promise<void> {
    try {
      while (this.queue.length > 0 && !this.disposed) {
        const task = this.queue.shift()!;
        if (task.kind === 'replace') {
          await this.applyReplace(task);
        } else {
          await this.applyCursorTask(task);
        }
      }
    } finally {
      if (this.queue.length > 0 && !this.disposed) {
        this.busy = true;
        void this.flush();
        return;
      }
      let observed = this.logicalText;
      try {
        observed = this.scanLive().text;
      } catch {
        observed = this.logicalText;
      }
      this.logicalText = observed;
      this.busy = false;
      const callback = this.onSettledCallback;
      if (callback && !this.disposed) {
        try {
          callback();
        } catch {
          // ignore callback failures
        }
      }
    }
  }

  private async applyCursorTask(
    task: Extract<AdapterTask, { kind: 'cursor' }>,
  ): Promise<void> {
    if (task.activate) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const ok = this.applySelectionNow(task.from, task.to, { focus: true });
        if (!ok) return;
        await sleep(SELECTION_SETTLE_MS);
        const dom = this.readDomSelection();
        if (dom && dom.from === task.from && dom.to === task.to) break;
        if (attempt === 1) {
          // Final best effort: place selection again without waiting.
          this.applySelectionNow(task.from, task.to, { focus: true });
        }
      }
    } else {
      this.applySelectionNow(task.from, task.to, { focus: true });
    }
  }

  private async waitForLiveText(expected: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      let current = '';
      try {
        current = this.scanLive().text;
      } catch {
        current = '';
      }
      if (current === expected) return true;
      if (Date.now() >= deadline) return false;
      await sleep(POLL_MS);
    }
  }

  private async applyReplace(task: Extract<AdapterTask, { kind: 'replace' }>): Promise<void> {
    if (!(await this.waitForLiveText(task.baseText, 500))) {
      let live = this.scanLive();
      if (live.text === task.expectedText) return;
      // Wait a little longer for a pending Notion transaction.
      if (!(await this.waitForLiveText(task.baseText, 900))) {
        live = this.scanLive();
        if (live.text === task.expectedText) return;
        return;
      }
    }
    const live = this.scanLive();
    const liveTexts = live.leaves.map((entry) => entry.text);
    const plan = planNotionTextChange(liveTexts, task.expectedText);
    if (!plan) return;
    await this.executePlan(live, plan);
    await this.waitForLiveText(task.expectedText, EDIT_WAIT_MS);
  }

  private async executePlan(live: LiveDoc, plan: NotionEditPlan): Promise<void> {
    switch (plan.kind) {
      case 'noop':
        return;
      case 'edit-leaf': {
        const entry = live.leaves[plan.leafIndex];
        if (!entry) return;
        await this.replaceLeafRange(
          entry.id,
          plan.baseLeafText,
          plan.localFrom,
          plan.localTo,
          plan.text,
          plan.expectedLeafText,
        );
        return;
      }
      case 'insert-lines': {
        const entry = live.leaves[plan.anchorLeaf];
        if (!entry) return;
        if (plan.where === 'before') {
          for (const line of plan.lines) {
            const created = await this.splitBlockBefore(entry.id);
            if (!created) return;
            if (line.length > 0) await this.setLeafText(created, line);
          }
        } else {
          let anchorId = entry.id;
          for (const line of plan.lines) {
            const created = await this.splitBlockAfter(anchorId);
            if (!created) return;
            if (line.length > 0) await this.setLeafText(created, line);
            anchorId = created;
          }
        }
        return;
      }
      case 'rewrite-range': {
        const ids: string[] = [];
        for (let i = plan.startLeaf; i <= plan.endLeaf; i += 1) {
          const entry = live.leaves[i];
          if (entry) ids.push(entry.id);
        }
        if (ids.length === 0) return;
        if (plan.collapseToOne) {
          await this.setLeafText(ids[0]!, plan.desiredLeafTexts[0] ?? '');
          for (let i = ids.length - 1; i >= 1; i -= 1) {
            await this.deleteBlock(ids[i]!);
          }
          return;
        }
        const desired = plan.desiredLeafTexts;
        const updateCount = Math.min(ids.length, desired.length);
        for (let i = 0; i < updateCount; i += 1) {
          const id = ids[i]!;
          const fresh = this.resolveLeaf(id);
          if (!fresh) continue;
          if (fresh.text !== desired[i]) {
            await this.setLeafText(id, desired[i]!);
          }
        }
        if (desired.length < ids.length) {
          for (let i = ids.length - 1; i >= desired.length; i -= 1) {
            await this.deleteBlock(ids[i]!);
          }
        } else if (desired.length > ids.length) {
          let anchorId = ids[ids.length - 1]!;
          for (let i = ids.length; i < desired.length; i += 1) {
            const created = await this.splitBlockAfter(anchorId);
            if (!created) return;
            const line = desired[i] ?? '';
            if (line.length > 0) await this.setLeafText(created, line);
            anchorId = created;
          }
        }
        return;
      }
    }
  }

  // ------------------------------------------------------------------
  // DOM editing primitives
  // ------------------------------------------------------------------

  private async prepareLeafSelection(
    id: string,
    localFrom: number,
    localTo: number,
  ): Promise<LiveLeaf | null> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const entry = this.resolveLeaf(id);
      if (!entry) return null;
      this.focusLeaf(entry.leaf);
      if (!this.setRangeInLeaf(entry, localFrom, localTo)) continue;
      await sleep(SELECTION_SETTLE_MS);
      const fresh = this.resolveLeaf(id);
      if (!fresh) continue;
      let selection: Selection | null = null;
      try {
        selection = window.getSelection();
      } catch {
        selection = null;
      }
      if (
        selection &&
        selection.rangeCount > 0 &&
        fresh.leaf.contains(selection.getRangeAt(0).startContainer) &&
        fresh.leaf.contains(selection.getRangeAt(0).endContainer)
      ) {
        return fresh;
      }
    }
    return this.resolveLeaf(id);
  }

  private replaceSelectionCommand(text: string): boolean {
    try {
      if (text.length === 0) return document.execCommand('delete', false);
      return document.execCommand('insertText', false, text);
    } catch {
      return false;
    }
  }

  private async waitForLeafText(id: string, expected: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const entry = this.resolveLeaf(id);
      if (entry && entry.text === expected) {
        // Brief recheck so a Notion rollback/re-render is detected.
        await sleep(10);
        const again = this.resolveLeaf(id);
        if (again && again.text === expected) return true;
      }
      if (Date.now() >= deadline) return false;
      await sleep(POLL_MS);
    }
  }

  private async replaceLeafRange(
    id: string,
    baseLeafText: string,
    localFrom: number,
    localTo: number,
    text: string,
    expectedLeafText: string,
  ): Promise<boolean> {
    const existing = this.resolveLeaf(id);
    if (existing && existing.text === expectedLeafText) return true;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const entry = await this.prepareLeafSelection(id, localFrom, localTo);
      if (!entry) return false;
      if (entry.text !== baseLeafText) {
        const freshLoc = this.resolveLeaf(id);
        if (freshLoc && freshLoc.text === expectedLeafText) return true;
        return false;
      }
      this.replaceSelectionCommand(text);
      if (await this.waitForLeafText(id, expectedLeafText, 900)) return true;
      await sleep(20);
    }
    return false;
  }

  private async setLeafText(id: string, text: string): Promise<boolean> {
    const current = this.resolveLeaf(id);
    if (!current) return false;
    if (current.text === text) return true;
    return this.replaceLeafRange(id, current.text, 0, current.text.length, text, text);
  }

  private makeKeyEvent(type: 'keydown' | 'keyup', key: string, keyCode: number): KeyboardEvent {
    const event = new KeyboardEvent(type, {
      key,
      code: key === 'Enter' ? 'Enter' : key,
      keyCode,
      which: keyCode,
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    for (const property of ['keyCode', 'which'] as const) {
      try {
        Object.defineProperty(event, property, { get: () => keyCode });
      } catch {
        // ignore read-only property in this engine
      }
    }
    return event;
  }

  private dispatchEnter(leaf: HTMLElement): void {
    try {
      const down = this.makeKeyEvent('keydown', 'Enter', 13);
      (down as KeyboardEvent & { __vibInternal?: boolean }).__vibInternal = true;
      leaf.dispatchEvent(down);
      const up = this.makeKeyEvent('keyup', 'Enter', 13);
      (up as KeyboardEvent & { __vibInternal?: boolean }).__vibInternal = true;
      leaf.dispatchEvent(up);
    } catch {
      // ignore dispatch failures
    }
  }

  private async waitForNewLeaf(beforeIds: Set<string>, timeoutMs: number): Promise<string | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const live = this.scanLive();
      const created = live.leaves.find((entry) => !beforeIds.has(entry.id));
      if (created) return created.id;
      if (Date.now() >= deadline) return null;
      await sleep(POLL_MS);
    }
  }

  private async splitBlockAfter(anchorId: string): Promise<string | null> {
    const before = new Set(this.scanLive().leaves.map((entry) => entry.id));
    if (!(await this.prepareLeafSelectionAtEnd(anchorId))) return null;
    const current = this.resolveLeaf(anchorId);
    if (!current) return null;
    this.dispatchEnter(current.leaf);
    let created = await this.waitForNewLeaf(before, 1000);
    if (created) {
      await sleep(15);
      return this.resolveLeaf(created) ? created : null;
    }
    // Fallback: native paragraph insertion at the end of the leaf.
    const retry = this.resolveLeaf(anchorId);
    if (retry) {
      this.setRangeInLeaf(retry, retry.text.length, retry.text.length);
      try {
        document.execCommand('insertParagraph', false);
      } catch {
        // ignore
      }
    }
    created = await this.waitForNewLeaf(before, 700);
    return created;
  }

  private async prepareLeafSelectionAtEnd(anchorId: string): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const fresh = this.resolveLeaf(anchorId);
      if (!fresh) return false;
      this.focusLeaf(fresh.leaf);
      this.setRangeInLeaf(fresh, fresh.text.length, fresh.text.length);
      await sleep(SELECTION_SETTLE_MS);
      const selection = window.getSelection();
      const after = this.resolveLeaf(anchorId);
      if (
        selection &&
        selection.rangeCount > 0 &&
        after &&
        after.leaf.contains(selection.getRangeAt(0).startContainer)
      ) {
        return true;
      }
    }
    return this.resolveLeaf(anchorId) !== null;
  }

  private async splitBlockBefore(anchorId: string): Promise<string | null> {
    const before = new Set(this.scanLive().leaves.map((entry) => entry.id));
    const entry = await this.prepareLeafSelection(anchorId, 0, 0);
    if (!entry) return null;
    const current = this.resolveLeaf(anchorId);
    if (!current) return null;
    this.dispatchEnter(current.leaf);
    let created = await this.waitForNewLeaf(before, 1000);
    if (created) {
      await sleep(15);
      return this.resolveLeaf(created) ? created : null;
    }
    const retry = this.resolveLeaf(anchorId);
    if (retry) {
      this.setRangeInLeaf(retry, 0, 0);
      try {
        document.execCommand('insertParagraph', false);
      } catch {
        // ignore
      }
    }
    created = await this.waitForNewLeaf(before, 700);
    return created;
  }

  private async waitForBlockGone(id: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const live = this.scanLive();
      if (!live.leaves.some((entry) => entry.id === id)) return true;
      if (Date.now() >= deadline) return false;
      await sleep(POLL_MS);
    }
  }

  private directChildBlockIds(blockId: string): string[] {
    const live = this.scanLive();
    const entry = live.leaves.find((candidate) => candidate.id === blockId);
    const block = entry?.block ?? null;
    if (!block) return [];
    const children: string[] = [];
    const nested = Array.from(block.querySelectorAll('[data-block-id]'));
    for (const element of nested) {
      const childId = element.getAttribute('data-block-id');
      if (!childId || childId === blockId) continue;
      if (element.parentElement?.closest('[data-block-id]') !== block) continue;
      if (!children.includes(childId)) children.push(childId);
    }
    return children;
  }

  private dispatchOutdent(leaf: HTMLElement): void {
    try {
      const down = new KeyboardEvent('keydown', {
        key: 'Tab',
        code: 'Tab',
        keyCode: 9,
        which: 9,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      for (const property of ['keyCode', 'which'] as const) {
        try {
          Object.defineProperty(down, property, { get: () => 9 });
        } catch {
          // ignore read-only property in this engine
        }
      }
      (down as KeyboardEvent & { __vibInternal?: boolean }).__vibInternal = true;
      leaf.dispatchEvent(down);
      const up = new KeyboardEvent('keyup', {
        key: 'Tab',
        code: 'Tab',
        keyCode: 9,
        which: 9,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      (up as KeyboardEvent & { __vibInternal?: boolean }).__vibInternal = true;
      leaf.dispatchEvent(up);
    } catch {
      // ignore dispatch failures
    }
  }

  private async liftBlockBeforeCut(childId: string, parentId: string): Promise<boolean> {
    const entry = await this.prepareLeafSelection(childId, 0, 0);
    if (!entry) return false;
    const fresh = this.resolveLeaf(childId);
    if (!fresh) return true;
    this.dispatchOutdent(fresh.leaf);
    const deadline = Date.now() + 800;
    for (;;) {
      const live = this.scanLive();
      const child = live.leaves.find((candidate) => candidate.id === childId);
      if (!child) return true;
      const ancestor = child.block?.parentElement?.closest('[data-block-id]') ?? null;
      if (ancestor?.getAttribute('data-block-id') !== parentId) return true;
      if (Date.now() >= deadline) return false;
      await sleep(POLL_MS);
    }
  }

  private async deleteBlock(id: string): Promise<boolean> {
    const existing = this.resolveLeaf(id);
    if (!existing) return true;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      // Cutting a Notion block removes its nested children too. Lift direct
      // child blocks that are not part of this deletion first (last-first so
      // sibling order is preserved), mirroring Notion's own outdent.
      const children = this.directChildBlockIds(id);
      if (children.length > 0) {
        let allLifted = true;
        for (let index = children.length - 1; index >= 0; index -= 1) {
          if (!(await this.liftBlockBeforeCut(children[index]!, id))) {
            allLifted = false;
            break;
          }
        }
        if (!allLifted) return false;
      }
      const entry = await this.prepareLeafSelection(id, 0, 0);
      if (!entry) return true;
      const fresh = this.resolveLeaf(id);
      if (!fresh) return true;
      this.suppressNextCut = true;
      try {
        document.execCommand('cut', false);
      } catch {
        // ignore
      } finally {
        this.suppressNextCut = false;
      }
      if (await this.waitForBlockGone(id, CUT_WAIT_MS)) return true;
      await sleep(20);
    }
    return false;
  }

  // ------------------------------------------------------------------
  // DOM event guards
  // ------------------------------------------------------------------

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (this.disposed) return;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const raw = path.length > 0 ? path[0] : event.target;
    if (raw instanceof Node && (raw === this.element || this.element.contains(raw))) {
      this.visualOverride = null;
    }
  };

  private readonly onWindowCut = (event: ClipboardEvent): void => {
    if (!this.suppressNextCut) return;
    // Keep internal block cuts from overwriting the user's OS clipboard while
    // still letting Notion's cut handler consume the event.
    event.preventDefault();
  };

  private readonly onInput = (): void => {
    if (this.disposed) return;
    this.visualOverride = null;
    // Native Insert typing may be followed by a Notion re-render that drops
    // the DOM selection; remember the caret while it is still valid.
    if (!this.busy) this.readDomSelection();
  };
}

/** Local wrapper that rejects points outside the leaf's text content. */
function offsetToLocalInMap(map: ContentMap, node: Node, offset: number): number | null {
  if (node.nodeType === Node.TEXT_NODE) {
    for (const segment of map.segments) {
      if (segment.node === node) {
        const clamped = Math.max(0, Math.min(offset, segment.node.data.length));
        return segment.textStart + clamped;
      }
    }
    return null;
  }
  for (const line of map.lines) {
    if (line.startPoint.node === node && line.startPoint.offset === offset) {
      return line.textStart;
    }
    if (line.endPoint.node === node && line.endPoint.offset === offset) {
      return line.textEnd;
    }
  }
  for (const lineBreak of map.breaks) {
    if (lineBreak.before.node === node && lineBreak.before.offset === offset) {
      return lineBreak.at;
    }
    if (lineBreak.after.node === node && lineBreak.after.offset === offset) {
      return lineBreak.at + 1;
    }
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    const element = node as Element;
    const emptyOffset = map.emptyLineOffsets.get(element);
    if (emptyOffset !== undefined) return emptyOffset;
    if (element !== map.root && !map.root.contains(element)) return null;
    try {
      return pointToOffset(map, node, offset);
    } catch {
      return null;
    }
  }
  return null;
}
