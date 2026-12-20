import { prepareMirrorForField } from '../content/caret-locator.js';
import { nextGrapheme } from '../engine/graphemes.js';
import { lineEndAt, normalizeNormal } from '../engine/text.js';
import type { VerticalMoveRequest, VerticalMoveResult } from '../engine/types.js';
import { buildContentMap, caretRectFromContent } from './contenteditable-map.js';

export interface VisualRowItem {
  /** Grapheme start offset in the field text. */
  offset: number;
  /** Horizontal position relative to the field content box. */
  left: number;
  width: number;
}

export interface VisualRow {
  lineStart: number;
  lineEnd: number;
  /** Empty for blank logical lines. */
  items: VisualRowItem[];
}

const MAX_TEXT_LENGTH = 20_000;

/**
 * Shared visual-row navigation: find the row containing the cursor, walk
 * `delta * count` rows, and pick the grapheme nearest the preferred x column.
 */
export function moveAcrossVisualRows(
  text: string,
  rows: VisualRow[],
  request: VerticalMoveRequest,
): VerticalMoveResult | null {
  if (rows.length === 0) return null;

  let currentRowIndex = -1;
  let currentItem: VisualRowItem | null = null;
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex]!;
    for (const item of row.items) {
      if (item.offset === request.cursor) {
        currentRowIndex = rowIndex;
        currentItem = item;
        break;
      }
    }
    if (currentRowIndex !== -1) break;
  }
  if (currentRowIndex === -1) {
    // Cursor between grapheme starts or on a blank logical line.
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex]!;
      if (
        row.items.length === 0 &&
        request.cursor >= row.lineStart &&
        request.cursor <= row.lineEnd
      ) {
        currentRowIndex = rowIndex;
        break;
      }
      if (row.items.length > 0) {
        const first = row.items[0]!;
        const last = row.items[row.items.length - 1]!;
        if (request.cursor >= first.offset && request.cursor <= last.offset) {
          let candidate = first;
          for (const item of row.items) {
            if (item.offset <= request.cursor) candidate = item;
          }
          currentRowIndex = rowIndex;
          currentItem = candidate;
          break;
        }
      }
    }
    if (currentRowIndex === -1) return null;
  }

  let desiredX = request.preferredCol;
  if (desiredX === null) {
    desiredX = currentItem
      ? currentItem.left + Math.max(currentItem.width, 1) / 2
      : 0;
  }

  const targetRowIndex = Math.max(
    0,
    Math.min(currentRowIndex + request.delta * request.count, rows.length - 1),
  );
  if (targetRowIndex === currentRowIndex) {
    return { target: request.cursor, desiredCol: desiredX, failed: true };
  }

  const targetRow = rows[targetRowIndex]!;
  let target: number;
  if (targetRow.items.length === 0) {
    target = targetRow.lineStart;
  } else {
    let bestItem = targetRow.items[0]!;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const item of targetRow.items) {
      const center = item.left + Math.max(item.width, 1) / 2;
      const distance = Math.abs(center - desiredX);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestItem = item;
      }
    }
    target = bestItem.offset;
  }
  return { target: normalizeNormal(text, target), desiredCol: desiredX };
}

/**
 * Measure soft-wrapped visual rows of a textarea with the off-screen mirror.
 * Returns rows in visual order, each carrying grapheme offsets with their
 * horizontal positions. Returns null when the field is not laid out or the
 * text is too large (callers fall back to logical lines).
 */
export function computeVisualRows(
  field: HTMLTextAreaElement,
  text: string,
): VisualRow[] | null {
  if (text.length > MAX_TEXT_LENGTH) return null;
  const mirror = prepareMirrorForField(field);
  if (!mirror) return null;

  if (text.length === 0) return [{ lineStart: 0, lineEnd: 0, items: [] }];

  const textNode = document.createTextNode(text);
  mirror.replaceChildren(textNode);
  const mirrorRect = mirror.getBoundingClientRect();
  const rows: VisualRow[] = [];

  let lineStart = 0;
  while (lineStart <= text.length) {
    const lineEnd = lineEndAt(text, lineStart);
    if (lineEnd === lineStart) {
      rows.push({ lineStart, lineEnd, items: [] });
    } else {
      let current: VisualRow | null = null;
      let currentTop: number | null = null;
      let offset = lineStart;
      while (offset < lineEnd) {
        const next = nextGrapheme(text, offset, lineEnd);
        const range = document.createRange();
        range.setStart(textNode, offset);
        range.setEnd(textNode, next);
        const rect = range.getBoundingClientRect();
        if (current === null || currentTop === null || Math.abs(rect.top - currentTop) > 1) {
          current = { lineStart, lineEnd, items: [] };
          rows.push(current);
          currentTop = rect.top;
        }
        current.items.push({
          offset,
          left: rect.left - mirrorRect.left,
          width: rect.width,
        });
        offset = next;
      }
    }
    if (lineEnd >= text.length) break;
    lineStart = lineEnd + 1;
  }

  return rows;
}

/**
 * Measure soft-wrapped visual rows of a contenteditable host using DOM Range
 * geometry (caret rects per grapheme). Used for plain contenteditable; returns
 * null for oversized text so callers fall back to logical lines.
 */
export function computeContentVisualRows(root: HTMLElement): VisualRow[] | null {
  if (!root.isConnected) return null;
  const map = buildContentMap(root);
  const text = map.text;
  if (text.length > MAX_TEXT_LENGTH) return null;
  if (map.lines.length === 0) return [{ lineStart: 0, lineEnd: 0, items: [] }];

  const rootRect = root.getBoundingClientRect();
  const computed = getComputedStyle(root);
  const lineHeight =
    Number.parseFloat(computed.lineHeight) ||
    (Number.parseFloat(computed.fontSize) || 14) * 1.4;
  const rows: VisualRow[] = [];

  for (const line of map.lines) {
    if (line.textEnd <= line.textStart) {
      rows.push({ lineStart: line.textStart, lineEnd: line.textStart, items: [] });
      continue;
    }
    let current: VisualRow | null = null;
    let currentTop: number | null = null;
    let offset = line.textStart;
    while (offset < line.textEnd) {
      const next = nextGrapheme(text, offset, line.textEnd);
      const rect = caretRectFromContent(root, map, offset);
      if (!rect) return null;
      const top = rect.top - rootRect.top;
      if (
        current === null ||
        currentTop === null ||
        Math.abs(top - currentTop) > Math.max(2, lineHeight * 0.4)
      ) {
        current = { lineStart: line.textStart, lineEnd: line.textEnd, items: [] };
        rows.push(current);
        currentTop = top;
      }
      current.items.push({
        offset,
        left: rect.left - rootRect.left,
        width: rect.width,
      });
      offset = next;
    }
  }

  return rows;
}
