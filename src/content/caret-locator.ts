import type { CaretRect } from '../adapters/types.js';
import { graphemeAt } from '../engine/graphemes.js';
import { lineEndAt } from '../engine/text.js';

/**
 * Caret geometry for input/textarea via a hidden mirror element.
 *
 * Neither control exposes caret coordinates, so we clone the relevant text and
 * box styles into a Detached-from-page-CSS Shadow DOM mirror (fixed, off-screen)
 * with a marker span at the cursor position and measure the marker.
 */

let mirrorHost: HTMLDivElement | null = null;
let mirrorEl: HTMLDivElement | null = null;

function ensureMirror(): HTMLDivElement {
  if (mirrorEl && mirrorHost?.isConnected) return mirrorEl;

  const host = document.createElement('div');
  host.setAttribute('data-vib-mirror', '');
  const hostStyle = host.style;
  hostStyle.setProperty('all', 'initial');
  hostStyle.position = 'fixed';
  hostStyle.left = '-99999px';
  hostStyle.top = '0';
  hostStyle.width = '0';
  hostStyle.height = '0';
  hostStyle.overflow = 'hidden';
  hostStyle.visibility = 'hidden';
  hostStyle.pointerEvents = 'none';
  hostStyle.zIndex = '-1';

  const shadow = host.attachShadow({ mode: 'open' });
  const mirror = document.createElement('div');
  const m = mirror.style;
  m.position = 'absolute';
  m.left = '0';
  m.top = '0';
  m.visibility = 'hidden';
  m.boxSizing = 'border-box';
  m.margin = '0';
  m.border = '0';
  m.overflow = 'visible';
  shadow.append(mirror);

  (document.documentElement ?? document.body).appendChild(host);
  mirrorHost = host;
  mirrorEl = mirror;
  return mirror;
}

/**
 * Configure the off-screen mirror for a field (font, box, padding, wrapping).
 * The caller replaces the mirror's children with the content to measure.
 * Returns null when the field is not laid out.
 */
export function prepareMirrorForField(
  field: HTMLInputElement | HTMLTextAreaElement,
): HTMLDivElement | null {
  if (!field.isConnected) return null;
  const width = field.clientWidth;
  if (width <= 0) return null;

  const computed = getComputedStyle(field);
  const mirror = ensureMirror();
  const style = mirror.style;

  style.fontStyle = computed.fontStyle;
  style.fontWeight = computed.fontWeight;
  style.fontSize = computed.fontSize;
  style.fontFamily = computed.fontFamily;
  style.lineHeight = computed.lineHeight;
  style.letterSpacing = computed.letterSpacing;
  style.wordSpacing = computed.wordSpacing;
  style.textTransform = computed.textTransform;
  style.textIndent = computed.textIndent;
  style.fontVariant = computed.fontVariant;
  style.tabSize = computed.tabSize;
  style.wordBreak = computed.wordBreak;
  style.overflowWrap = computed.overflowWrap;
  style.direction = computed.direction;
  style.textAlign = computed.textAlign;
  style.paddingTop = computed.paddingTop;
  style.paddingRight = computed.paddingRight;
  style.paddingBottom = computed.paddingBottom;
  style.paddingLeft = computed.paddingLeft;
  style.width = `${width}px`;
  style.height = 'auto';
  style.minHeight = '0';
  style.maxHeight = 'none';

  if (field instanceof HTMLTextAreaElement) {
    const wrap = (field.getAttribute('wrap') ?? '').toLowerCase();
    style.whiteSpace = wrap === 'off' ? 'pre' : 'pre-wrap';
  } else {
    style.whiteSpace = 'pre';
  }
  return mirror;
}

export function measureCaret(
  field: HTMLInputElement | HTMLTextAreaElement,
  text: string,
  offset: number,
): CaretRect | null {
  const mirror = prepareMirrorForField(field);
  if (!mirror) return null;
  const computed = getComputedStyle(field);

  const clamped = Math.max(0, Math.min(offset, text.length));
  const lineEnd = lineEndAt(text, clamped);
  let markerText = graphemeAt(text, clamped, lineEnd);
  let markerLength = markerText.length;
  if (markerText === '') {
    // Empty line or end-of-line: use a space so the marker has a measurable width.
    markerText = ' ';
    markerLength = 0;
  }

  const before = text.slice(0, clamped);
  const after = text.slice(clamped + markerLength);

  const marker = document.createElement('span');
  marker.style.padding = '0';
  marker.style.margin = '0';
  marker.style.border = '0';
  marker.textContent = markerText;
  mirror.replaceChildren(document.createTextNode(before), marker, document.createTextNode(after));

  const mirrorRect = mirror.getBoundingClientRect();
  const markerRect = marker.getBoundingClientRect();
  const fieldRect = field.getBoundingClientRect();
  const borderLeft = Number.parseFloat(computed.borderLeftWidth) || 0;
  const borderTop = Number.parseFloat(computed.borderTopWidth) || 0;

  const left =
    fieldRect.left + borderLeft + (markerRect.left - mirrorRect.left) - field.scrollLeft;
  const top = fieldRect.top + borderTop + (markerRect.top - mirrorRect.top) - field.scrollTop;

  const caretWidth = markerRect.width > 0 ? markerRect.width : 8;
  let caretHeight = markerRect.height;
  if (!caretHeight || caretHeight <= 0) {
    const lineHeight = Number.parseFloat(computed.lineHeight);
    caretHeight =
      Number.isFinite(lineHeight) && lineHeight > 0
        ? lineHeight
        : (Number.parseFloat(computed.fontSize) || 14) * 1.4;
  }

  return { left, top, width: caretWidth, height: caretHeight };
}
