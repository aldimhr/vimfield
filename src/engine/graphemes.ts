/**
 * Grapheme-cluster helpers.
 *
 * All engine offsets are UTF-16 code unit offsets (same as DOM selection
 * offsets). Motions and edits step by grapheme cluster so emoji, combining
 * marks and surrogate pairs are never split.
 */

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Offset of the next grapheme boundary after `offset`, capped at `limit`. */
export function nextGrapheme(text: string, offset: number, limit = text.length): number {
  if (offset >= limit) return limit;
  for (const segment of segmenter.segment(text.slice(offset, limit))) {
    return offset + segment.segment.length;
  }
  return limit;
}

/** Offset of the previous grapheme boundary before `offset`, bounded by `floor`. */
export function prevGrapheme(text: string, offset: number, floor = 0): number {
  if (offset <= floor) return floor;
  let start = floor;
  for (const segment of segmenter.segment(text.slice(floor, offset))) {
    start = floor + segment.index;
  }
  return start;
}

/** The grapheme cluster starting at `offset`, or '' if none. */
export function graphemeAt(text: string, offset: number, limit = text.length): string {
  if (offset >= limit) return '';
  for (const segment of segmenter.segment(text.slice(offset, limit))) {
    return segment.segment;
  }
  return '';
}

/** Number of grapheme clusters in `text`. */
export function countGraphemes(text: string): number {
  let count = 0;
  for (const _segment of segmenter.segment(text)) count += 1;
  return count;
}

/** Start offsets of every grapheme cluster in `text`. */
export function graphemeStarts(text: string): number[] {
  const starts: number[] = [];
  for (const segment of segmenter.segment(text)) starts.push(segment.index);
  return starts;
}
