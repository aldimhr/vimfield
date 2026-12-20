/**
 * Text <-> DOM mapping for plain contenteditable hosts.
 *
 * The buffer model is a plain string where:
 *  - text nodes contribute their data verbatim (literal `\n` included),
 *  - block elements (p, div, li, ...) separate lines,
 *  - `<br>` contributes a line break, except a lone placeholder `<br>` inside a
 *    block (Chrome's empty-line marker), which contributes an empty line.
 *
 * `ContentMap` records every text segment and every newline character together
 * with the DOM points just before and after it, so offsets can be translated
 * to DOM Ranges (for execCommand edits / selections) and DOM selections can be
 * translated back to offsets.
 */

import type { CaretRect } from './types.js';
import { graphemeAt } from '../engine/graphemes.js';
import { lineEndAt } from '../engine/text.js';

export interface DomPoint {
  node: Node;
  offset: number;
}

export interface TextSegment {
  node: Text;
  textStart: number;
  textEnd: number;
}

export interface ContentBreak {
  /** Text offset of the newline character. */
  at: number;
  /** DOM point just before the line break. */
  before: DomPoint;
  /** DOM point just after the line break. */
  after: DomPoint;
}

export interface ContentLine {
  textStart: number;
  textEnd: number;
  startPoint: DomPoint;
  endPoint: DomPoint;
}

export interface ContentMap {
  root: HTMLElement;
  text: string;
  segments: TextSegment[];
  breaks: ContentBreak[];
  lines: ContentLine[];
  rootPoint: DomPoint;
  /** Empty block elements mapped to the text offset of their (empty) line. */
  emptyLineOffsets: Map<Node, number>;
}

const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'DD',
  'DIV',
  'DL',
  'DT',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'TBODY',
  'TD',
  'TFOOT',
  'TH',
  'THEAD',
  'TR',
  'UL',
]);

type RawPart =
  | { kind: 'text'; node: Text }
  | { kind: 'zero'; node: Text }
  | { kind: 'br'; parent: Node; index: number };

interface RawLine {
  parts: RawPart[];
  emptyPoint?: DomPoint;
}

function isBlockElement(node: Node): node is Element {
  return node.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((node as Element).tagName);
}

function collectRawLines(root: HTMLElement): RawLine[] {
  const lines: RawLine[] = [];
  let current: RawLine = { parts: [] };

  const pushCurrent = (emptyPoint?: DomPoint): void => {
    if (current.parts.length === 0 && emptyPoint) current.emptyPoint = emptyPoint;
    lines.push(current);
    current = { parts: [] };
  };

  const walkChildren = (parent: Node): void => {
    for (const child of Array.from(parent.childNodes)) walk(child, parent);
  };

  const walk = (node: Node, parent: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const textNode = node as Text;
      if (textNode.data.length === 0) return;
      // Slate renders empty text leaves with zero-width spaces; they are caret
      // anchors, not content.
      if (/^\uFEFF+$/.test(textNode.data)) {
        current.parts.push({ kind: 'zero', node: textNode });
        return;
      }
      current.parts.push({ kind: 'text', node: textNode });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;

    if (element.tagName === 'BR') {
      // Lexical / Slate caret placeholders are not visible line breaks.
      if (element.hasAttribute('data-lexical-managed-linebreak')) return;
      if (element.closest('[data-slate-zero-width]')) return;
      const index = Array.prototype.indexOf.call(parent.childNodes, element) as number;
      current.parts.push({ kind: 'br', parent, index });
      return;
    }

    if (element !== root && isBlockElement(element)) {
      if (current.parts.length > 0) pushCurrent();
      const linesBefore = lines.length;
      walkChildren(element);
      if (current.parts.length > 0) pushCurrent();
      else if (lines.length === linesBefore) pushCurrent({ node: element, offset: 0 });
      return;
    }

    walkChildren(element);
  };

  walkChildren(root);
  if (current.parts.length > 0) pushCurrent();
  else if (lines.length === 0) pushCurrent({ node: root, offset: 0 });
  return lines;
}

export function buildContentMap(root: HTMLElement): ContentMap {
  const rawLines = collectRawLines(root);
  const segments: TextSegment[] = [];
  const breaks: ContentBreak[] = [];
  const lines: ContentLine[] = [];
  const emptyLineOffsets = new Map<Node, number>();
  let text = '';
  let previousEnd: DomPoint | null = null;

  for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex += 1) {
    const raw = rawLines[lineIndex]!;
    const onlyPart = raw.parts.length === 1 ? raw.parts[0]! : null;
    const placeholder = onlyPart !== null && onlyPart.kind === 'br';
    const parts = placeholder ? [] : raw.parts;

    let startPoint: DomPoint;
    let endPoint: DomPoint;

    if (parts.length === 0) {
      let point = raw.emptyPoint;
      if (!point && onlyPart && onlyPart.kind === 'br') {
        point = { node: onlyPart.parent, offset: onlyPart.index };
      }
      if (!point) point = { node: root, offset: 0 };
      startPoint = point;
      endPoint = point;
    } else {
      const first = parts[0]!;
      const last = parts[parts.length - 1]!;
      if (first.kind === 'text') startPoint = { node: first.node, offset: 0 };
      else if (first.kind === 'zero') startPoint = { node: first.node, offset: 0 };
      else startPoint = { node: first.parent, offset: first.index };
      if (last.kind === 'text') endPoint = { node: last.node, offset: last.node.data.length };
      else if (last.kind === 'zero') endPoint = { node: last.node, offset: 0 };
      else endPoint = { node: last.parent, offset: last.index + 1 };
    }

    if (lineIndex > 0 && previousEnd) {
      const at = text.length;
      breaks.push({ at, before: previousEnd, after: startPoint });
      text += '\n';
    }

    const lineStart = text.length;
    let lastPartEnd: DomPoint | null = null;

    for (const part of parts) {
      if (part.kind === 'text') {
        const value = part.node.data;
        // Editors (ProseMirror etc.) render layout-preserving spaces as NBSP;
        // treat them as regular spaces in the Vim buffer. Same UTF-16 length.
        segments.push({
          node: part.node,
          textStart: text.length,
          textEnd: text.length + value.length,
        });
        text += value.replace(/\u00a0/g, ' ');
        lastPartEnd = { node: part.node, offset: value.length };
      } else if (part.kind === 'zero') {
        if (!lastPartEnd) lastPartEnd = { node: part.node, offset: 0 };
      } else {
        const at = text.length;
        const before: DomPoint = lastPartEnd ?? { node: part.parent, offset: part.index };
        const after: DomPoint = { node: part.parent, offset: part.index + 1 };
        breaks.push({ at, before, after });
        text += '\n';
        lastPartEnd = after;
      }
    }

    const lineEnd = text.length;
    lines.push({ textStart: lineStart, textEnd: lineEnd, startPoint, endPoint });

    if (parts.length === 0) {
      emptyLineOffsets.set(startPoint.node, lineStart);
    }
    previousEnd = parts.length > 0 ? (lastPartEnd ?? endPoint) : endPoint;
  }

  return {
    root,
    text,
    segments,
    breaks,
    lines,
    rootPoint: { node: root, offset: 0 },
    emptyLineOffsets,
  };
}

/** Convert a text offset into a DOM point. */
export function offsetToPoint(map: ContentMap, offset: number): DomPoint {
  const clamped = Math.max(0, Math.min(offset, map.text.length));

  for (const segment of map.segments) {
    if (clamped >= segment.textStart && clamped <= segment.textEnd) {
      return { node: segment.node, offset: clamped - segment.textStart };
    }
  }
  for (const lineBreak of map.breaks) {
    if (clamped === lineBreak.at) return lineBreak.before;
    if (clamped === lineBreak.at + 1) return lineBreak.after;
  }
  if (clamped === map.text.length) {
    const lastLine = map.lines[map.lines.length - 1];
    if (lastLine) return lastLine.endPoint;
  }
  const firstLine = map.lines[0];
  if (firstLine) return firstLine.startPoint;
  return map.rootPoint;
}

function samePoint(point: DomPoint, node: Node, offset: number): boolean {
  return point.node === node && point.offset === offset;
}

function firstText(node: Node): Text | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node as Text).data.length > 0 ? (node as Text) : null;
  }
  for (const child of Array.from(node.childNodes)) {
    const found = firstText(child);
    if (found) return found;
  }
  return null;
}

function lastText(node: Node): Text | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node as Text).data.length > 0 ? (node as Text) : null;
  }
  const children = Array.from(node.childNodes);
  for (let i = children.length - 1; i >= 0; i -= 1) {
    const found = lastText(children[i]!);
    if (found) return found;
  }
  return null;
}

function segmentForNode(map: ContentMap, node: Node): TextSegment | null {
  for (const segment of map.segments) {
    if (segment.node === node) return segment;
  }
  return null;
}

/** Convert a DOM point inside the root into a text offset. */
export function pointToOffset(map: ContentMap, node: Node, offset: number): number {
  if (node.nodeType === Node.TEXT_NODE) {
    const segment = segmentForNode(map, node);
    if (segment) {
      const clamped = Math.max(0, Math.min(offset, segment.node.data.length));
      return segment.textStart + clamped;
    }
  }

  for (const line of map.lines) {
    if (samePoint(line.startPoint, node, offset)) return line.textStart;
    if (samePoint(line.endPoint, node, offset)) return line.textEnd;
  }
  for (const lineBreak of map.breaks) {
    if (samePoint(lineBreak.before, node, offset)) return lineBreak.at;
    if (samePoint(lineBreak.after, node, offset)) return lineBreak.at + 1;
  }

  if (node.nodeType === Node.ELEMENT_NODE) {
    const element = node as Element;
    const emptyOffset = map.emptyLineOffsets.get(element);
    if (emptyOffset !== undefined) return emptyOffset;

    const childCount = element.childNodes.length;
    const clampedOffset = Math.max(0, Math.min(offset, childCount));
    const before = clampedOffset > 0 ? element.childNodes[clampedOffset - 1] ?? null : null;
    const after = clampedOffset < childCount ? element.childNodes[clampedOffset] ?? null : null;

    if (before) {
      const text = lastText(before);
      if (text) {
        const segment = segmentForNode(map, text);
        if (segment) return segment.textEnd;
      }
      if (before.nodeType === Node.ELEMENT_NODE) {
        const mapped = map.emptyLineOffsets.get(before);
        if (mapped !== undefined) return mapped;
      }
    }
    if (after) {
      const text = firstText(after);
      if (text) {
        const segment = segmentForNode(map, text);
        if (segment) return segment.textStart;
      }
      if (after.nodeType === Node.ELEMENT_NODE) {
        const mapped = map.emptyLineOffsets.get(after);
        if (mapped !== undefined) return mapped;
      }
    }
  }

  return map.text.length === 0 ? 0 : 0;
}

/** DOM Range covering text offsets [from, to). */
export function rangeFor(map: ContentMap, from: number, to: number): Range {
  const range = document.createRange();
  const start = offsetToPoint(map, from);
  const end = offsetToPoint(map, to);
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

/** Caret geometry for a contenteditable host at a text offset (DOM Range based). */
export function caretRectFromContent(
  root: HTMLElement,
  map: ContentMap,
  offset: number,
): CaretRect | null {
  if (!root.isConnected) return null;
  const clamped = Math.max(0, Math.min(offset, map.text.length));
  const lineEnd = lineEndAt(map.text, clamped);
  const grapheme = graphemeAt(map.text, clamped, lineEnd);

  const range = document.createRange();
  if (grapheme.length > 0 && grapheme !== '\n') {
    const start = offsetToPoint(map, clamped);
    const end = offsetToPoint(map, clamped + grapheme.length);
    try {
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
    } catch {
      return null;
    }
  } else {
    const point = offsetToPoint(map, clamped);
    try {
      range.setStart(point.node, point.offset);
      range.collapse(true);
    } catch {
      return null;
    }
  }

  const rects = range.getClientRects();
  const box = rects.length > 0 ? rects[0]! : range.getBoundingClientRect();
  const computed = getComputedStyle(root);
  const fallbackHeight =
    Number.parseFloat(computed.lineHeight) ||
    (Number.parseFloat(computed.fontSize) || 14) * 1.4;

  if (box.width === 0 && box.height === 0) {
    // Collapsed caret in an empty block: use the block's own box when possible
    // so wrapped-line navigation can target blank lines inside a paragraph.
    const collapsedPoint =
      grapheme.length === 0 || grapheme === '\n'
        ? offsetToPoint(map, clamped)
        : null;
    const collapsedElement =
      collapsedPoint &&
      (collapsedPoint.node.nodeType === Node.ELEMENT_NODE
        ? (collapsedPoint.node as Element)
        : collapsedPoint.node.parentElement);
    if (collapsedElement && root.contains(collapsedElement)) {
      const box = collapsedElement.getBoundingClientRect();
      if (box.width > 0 || box.height > 0) {
        return {
          left: box.left + (Number.parseFloat(computed.paddingLeft) || 0),
          top: box.top + (Number.parseFloat(computed.paddingTop) || 0),
          width: 8,
          height: box.height > 0 ? Math.min(box.height, fallbackHeight) : fallbackHeight,
        };
      }
    }
    const fieldRect = root.getBoundingClientRect();
    return {
      left: fieldRect.left + (Number.parseFloat(computed.paddingLeft) || 0),
      top: fieldRect.top + (Number.parseFloat(computed.paddingTop) || 0),
      width: 8,
      height: fallbackHeight,
    };
  }

  return {
    left: box.left,
    top: box.top,
    width: box.width > 0 ? box.width : 8,
    height: box.height > 0 ? box.height : fallbackHeight,
  };
}

/** Replace the root's content with plain blocks for `text` (last-resort fallback). */
export function setPlainContent(root: HTMLElement, text: string): void {
  const lines = text.split('\n');
  const nodes: Node[] = [];
  if (lines.length === 1) {
    if (lines[0]!.length > 0) nodes.push(document.createTextNode(lines[0]!));
  } else {
    for (const line of lines) {
      const block = document.createElement('div');
      if (line.length > 0) block.textContent = line;
      else block.appendChild(document.createElement('br'));
      nodes.push(block);
    }
  }
  root.replaceChildren(...nodes);
}
