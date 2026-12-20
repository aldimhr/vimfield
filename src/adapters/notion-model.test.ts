import { describe, expect, it } from 'vitest';
import {
  buildNotionModel,
  offsetToLocation,
  planNotionReplace,
  planNotionTextChange,
} from './notion-model.js';

describe('buildNotionModel / offsetToLocation', () => {
  it('joins leaves with newlines and maps offsets at boundaries', () => {
    const model = buildNotionModel(['one', 'two', 'three']);
    expect(model.text).toBe('one\ntwo\nthree');
    expect(model.leaves.map((leaf) => [leaf.start, leaf.end])).toEqual([
      [0, 3],
      [4, 7],
      [8, 13],
    ]);
    expect(offsetToLocation(model, 0)).toEqual({ leafIndex: 0, localOffset: 0, globalOffset: 0 });
    expect(offsetToLocation(model, 3)).toEqual({ leafIndex: 0, localOffset: 3, globalOffset: 3 });
    expect(offsetToLocation(model, 4)).toEqual({ leafIndex: 1, localOffset: 0, globalOffset: 4 });
    expect(offsetToLocation(model, 13)).toEqual({ leafIndex: 2, localOffset: 5, globalOffset: 13 });
  });

  it('keeps internal newlines of a multiline leaf inside that leaf', () => {
    const model = buildNotionModel(['a\nb', 'c']);
    expect(model.text).toBe('a\nb\nc');
    expect(offsetToLocation(model, 2)).toEqual({ leafIndex: 0, localOffset: 2, globalOffset: 2 });
    expect(offsetToLocation(model, 3)).toEqual({ leafIndex: 0, localOffset: 3, globalOffset: 3 });
    expect(offsetToLocation(model, 4)).toEqual({ leafIndex: 1, localOffset: 0, globalOffset: 4 });
  });

  it('handles empty leaves and empty documents', () => {
    expect(offsetToLocation(buildNotionModel([]), 0)).toBeNull();
    const model = buildNotionModel(['', 'x']);
    expect(model.text).toBe('\nx');
    expect(offsetToLocation(model, 0)).toEqual({ leafIndex: 0, localOffset: 0, globalOffset: 0 });
    expect(offsetToLocation(model, 1)).toEqual({ leafIndex: 1, localOffset: 0, globalOffset: 1 });
  });
});

describe('planNotionReplace / planNotionTextChange', () => {
  it('plans same-leaf edits including internal newlines', () => {
    const plan = planNotionReplace(['one', 'two'], 1, 2, 'X');
    expect(plan).toMatchObject({
      kind: 'edit-leaf',
      leafIndex: 0,
      localFrom: 1,
      localTo: 2,
      text: 'X',
      expectedLeafText: 'oXe',
      expectedText: 'oXe\ntwo',
    });

    const code = planNotionReplace(['a\nb', 'c'], 0, 3, 'ab');
    expect(code).toMatchObject({
      kind: 'edit-leaf',
      leafIndex: 0,
      localFrom: 1,
      localTo: 2,
      text: '',
      expectedLeafText: 'ab',
      expectedText: 'ab\nc',
    });
  });

  it('plans newline-only inserts as block creation before/after single-line leaves', () => {
    expect(planNotionReplace(['one', 'two'], 4, 4, '\n')).toMatchObject({
      kind: 'insert-lines',
      where: 'before',
      anchorLeaf: 1,
      lines: [''],
      expectedText: 'one\n\ntwo',
    });
    expect(planNotionReplace(['one', 'two'], 7, 7, '\n')).toMatchObject({
      kind: 'insert-lines',
      where: 'after',
      anchorLeaf: 1,
      lines: [''],
      expectedText: 'one\ntwo\n',
    });
    expect(planNotionReplace(['one', 'two'], 0, 0, '\n')).toMatchObject({
      kind: 'insert-lines',
      where: 'before',
      anchorLeaf: 0,
      lines: [''],
      expectedText: '\none\ntwo',
    });
    expect(planNotionReplace([''], 0, 0, '\n')).toMatchObject({
      kind: 'insert-lines',
      where: 'after',
      anchorLeaf: 0,
      lines: [''],
      expectedText: '\n',
    });
    expect(planNotionReplace(['one\ncode', 'two'], 0, 0, '\n')).toMatchObject({
      kind: 'insert-lines',
      where: 'before',
      anchorLeaf: 0,
      lines: [''],
      expectedText: '\none\ncode\ntwo',
    });
  });

  it('plans aligned whole-line deletion as deleting only the covered leaf', () => {
    expect(planNotionReplace(['one', 'two', 'three'], 0, 4, '')).toMatchObject({
      kind: 'rewrite-range',
      startLeaf: 0,
      endLeaf: 0,
      desiredLeafTexts: [],
      collapseToOne: false,
      expectedText: 'two\nthree',
    });
    expect(planNotionReplace(['one', 'two', 'three'], 4, 8, '')).toMatchObject({
      kind: 'rewrite-range',
      startLeaf: 1,
      endLeaf: 1,
      desiredLeafTexts: [],
      collapseToOne: false,
      expectedText: 'one\nthree',
    });
  });

  it('rewrites/merges ranges when deletion does not align to block starts', () => {
    expect(planNotionReplace(['one', 'two'], 2, 7, '')).toMatchObject({
      kind: 'rewrite-range',
      startLeaf: 0,
      endLeaf: 1,
      desiredLeafTexts: ['on'],
      collapseToOne: false,
      expectedText: 'on',
    });
    expect(planNotionReplace(['one', 'two'], 3, 4, ' ')).toMatchObject({
      kind: 'rewrite-range',
      startLeaf: 0,
      endLeaf: 1,
      desiredLeafTexts: ['one two'],
      expectedText: 'one two',
    });
    expect(planNotionReplace(['one', 'two'], 3, 3, '\nx')).toMatchObject({
      kind: 'insert-lines',
      where: 'before',
      anchorLeaf: 1,
      lines: ['x'],
      expectedText: 'one\nx\ntwo',
    });
  });

  it('splits inserted text with newlines across leaves at block boundaries', () => {
    expect(planNotionReplace(['one'], 3, 3, '\na\nb')).toMatchObject({
      kind: 'insert-lines',
      where: 'after',
      anchorLeaf: 0,
      lines: ['a', 'b'],
      expectedText: 'one\na\nb',
    });
    // Linewise paste below a line inserts before the following block.
    expect(planNotionReplace(['a', 'b'], 2, 2, 'x\ny\n')).toMatchObject({
      kind: 'insert-lines',
      where: 'before',
      anchorLeaf: 1,
      lines: ['x', 'y'],
      expectedText: 'a\nx\ny\nb',
    });
    // Inserting at the start of a block keeps the original block last.
    expect(planNotionReplace(['a', 'b'], 2, 2, 'x\n')).toMatchObject({
      kind: 'insert-lines',
      where: 'before',
      anchorLeaf: 1,
      lines: ['x'],
      expectedText: 'a\nx\nb',
    });
  });

  it('edits lines within a multiline leaf without splitting it', () => {
    expect(planNotionReplace(['a\nb', 'c'], 2, 4, '')).toMatchObject({
      kind: 'edit-leaf',
      leafIndex: 0,
      localFrom: 1,
      localTo: 3,
      text: '',
      expectedLeafText: 'a',
      expectedText: 'a\nc',
    });
    const insertInside = planNotionReplace(['a\nb', 'c'], 2, 2, 'x\n');
    expect(insertInside).toMatchObject({
      kind: 'edit-leaf',
      leafIndex: 0,
      expectedLeafText: 'a\nx\nb',
      expectedText: 'a\nx\nb\nc',
    });
  });

  it('returns noop for identity changes and null without leaves', () => {
    expect(planNotionTextChange(['a'], 'a')).toEqual({ kind: 'noop', expectedText: 'a' });
    expect(planNotionReplace([], 0, 0, 'a')).toBeNull();
  });
});
