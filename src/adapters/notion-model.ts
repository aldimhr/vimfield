/**
 * Pure virtual-document model for Notion blocks.
 *
 * Notion renders every block (paragraph, heading, list item, code block, page
 * title, ...) as its own editable leaf. The Vim engine works on one text
 * string, so the adapter joins leaf texts with newlines (a code block leaf can
 * itself contain newlines) and maps edits back to leaf operations.
 *
 * Edits are planned by aligning whole lines of the old and new text rather
 * than trusting a character-level diff: the engine's minimal diff can land a
 * newline inside an unrelated repeated character, while Notion needs new lines
 * to become real sibling blocks.
 */

export interface NotionModelLeaf {
  text: string;
  /** Global UTF-16 offset of the first character of this leaf. */
  start: number;
  /** Global offset just after the last character of this leaf (before separator). */
  end: number;
}

export interface NotionModel {
  leaves: NotionModelLeaf[];
  text: string;
}

export interface NotionLocation {
  leafIndex: number;
  /** UTF-16 offset within the leaf's own text. */
  localOffset: number;
  globalOffset: number;
}

export type NotionEditPlan =
  | { kind: 'noop'; expectedText: string }
  | {
      kind: 'edit-leaf';
      leafIndex: number;
      localFrom: number;
      localTo: number;
      text: string;
      baseLeafText: string;
      expectedLeafText: string;
      expectedText: string;
    }
  | {
      kind: 'insert-lines';
      where: 'before' | 'after';
      anchorLeaf: number;
      lines: string[];
      expectedText: string;
    }
  | {
      kind: 'rewrite-range';
      startLeaf: number;
      endLeaf: number;
      desiredLeafTexts: string[];
      /** True when the range contained a multiline leaf and was collapsed. */
      collapseToOne: boolean;
      expectedText: string;
    };

interface LineOwner {
  leafIndex: number;
  lineStart: number;
  /** Exclusive. */
  lineEnd: number;
}

export function buildNotionModel(leafTexts: readonly string[]): NotionModel {
  const leaves: NotionModelLeaf[] = [];
  let text = '';
  for (let index = 0; index < leafTexts.length; index += 1) {
    if (index > 0) text += '\n';
    const leafText = leafTexts[index] ?? '';
    const start = text.length;
    text += leafText;
    leaves.push({ text: leafText, start, end: text.length });
  }
  return { leaves, text };
}

export function offsetToLocation(model: NotionModel, offset: number): NotionLocation | null {
  if (model.leaves.length === 0) return null;
  const clamped = Math.max(0, Math.min(Math.trunc(offset), model.text.length));
  for (let index = 0; index < model.leaves.length; index += 1) {
    const leaf = model.leaves[index]!;
    if (clamped <= leaf.end) {
      return {
        leafIndex: index,
        localOffset: Math.max(0, clamped - leaf.start),
        globalOffset: clamped,
      };
    }
  }
  const lastIndex = model.leaves.length - 1;
  const last = model.leaves[lastIndex]!;
  return {
    leafIndex: lastIndex,
    localOffset: last.text.length,
    globalOffset: last.end,
  };
}

function lineOwners(leaves: readonly NotionModelLeaf[]): LineOwner[] {
  const owners: LineOwner[] = [];
  let lineCursor = 0;
  for (let index = 0; index < leaves.length; index += 1) {
    const count = leaves[index]!.text.split('\n').length;
    owners.push({ leafIndex: index, lineStart: lineCursor, lineEnd: lineCursor + count });
    lineCursor += count;
  }
  return owners;
}

function ownerForLine(owners: readonly LineOwner[], line: number): LineOwner | null {
  for (const owner of owners) {
    if (line >= owner.lineStart && line < owner.lineEnd) return owner;
  }
  return null;
}

function planLeafTextChange(
  leafIndex: number,
  baseLeafText: string,
  desiredLeafText: string,
  expectedText: string,
): NotionEditPlan {
  if (baseLeafText === desiredLeafText) {
    return { kind: 'noop', expectedText };
  }
  const minLength = Math.min(baseLeafText.length, desiredLeafText.length);
  let prefix = 0;
  while (
    prefix < minLength &&
    baseLeafText[prefix] === desiredLeafText[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < baseLeafText.length - prefix &&
    suffix < desiredLeafText.length - prefix &&
    baseLeafText[baseLeafText.length - 1 - suffix] ===
      desiredLeafText[desiredLeafText.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return {
    kind: 'edit-leaf',
    leafIndex,
    localFrom: prefix,
    localTo: baseLeafText.length - suffix,
    text: desiredLeafText.slice(prefix, desiredLeafText.length - suffix),
    baseLeafText,
    expectedLeafText: desiredLeafText,
    expectedText,
  };
}

/**
 * Plan the block-level operations that turn the current leaf texts into
 * `expectedText`. `expectedText` normally comes from the Vim engine's
 * `replace` command result (base text with one contiguous replacement).
 */
export function planNotionTextChange(
  leafTexts: readonly string[],
  expectedText: string,
): NotionEditPlan | null {
  const model = buildNotionModel(leafTexts);
  if (model.leaves.length === 0) return null;
  if (model.text === expectedText) return { kind: 'noop', expectedText };

  const oldLines = model.text.split('\n');
  const newLines = expectedText.split('\n');
  const minLines = Math.min(oldLines.length, newLines.length);

  let prefix = 0;
  while (prefix < minLines && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] ===
      newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const oldMiddle = oldLines.slice(prefix, oldLines.length - suffix);
  const newMiddle = newLines.slice(prefix, newLines.length - suffix);
  const owners = lineOwners(model.leaves);

  // Pure insertion of new lines at an old line boundary.
  if (oldMiddle.length === 0) {
    if (prefix === oldLines.length) {
      const lastOwner = owners[owners.length - 1]!;
      const leaf = model.leaves[lastOwner.leafIndex]!;
      const leafLines = leaf.text.split('\n');
      if (leafLines.length > 1) {
        const desired = [...leafLines, ...newMiddle].join('\n');
        return planLeafTextChange(
          lastOwner.leafIndex,
          leaf.text,
          desired,
          expectedText,
        );
      }
      return {
        kind: 'insert-lines',
        where: 'after',
        anchorLeaf: lastOwner.leafIndex,
        lines: newMiddle,
        expectedText,
      };
    }

    const owner = ownerForLine(owners, prefix);
    if (!owner) return null;
    const leaf = model.leaves[owner.leafIndex]!;
    const localLine = prefix - owner.lineStart;
    const leafLines = leaf.text.split('\n');
    if (localLine > 0) {
      const desiredLines = [
        ...leafLines.slice(0, localLine),
        ...newMiddle,
        ...leafLines.slice(localLine),
      ];
      return planLeafTextChange(
        owner.leafIndex,
        leaf.text,
        desiredLines.join('\n'),
        expectedText,
      );
    }
    return {
      kind: 'insert-lines',
      where: 'before',
      anchorLeaf: owner.leafIndex,
      lines: newMiddle,
      expectedText,
    };
  }

  const firstOwner = ownerForLine(owners, prefix);
  const lastOwner = ownerForLine(owners, prefix + oldMiddle.length - 1);
  if (!firstOwner || !lastOwner) return null;

  // All changed old lines live in one leaf (single block or a code block).
  if (firstOwner.leafIndex === lastOwner.leafIndex) {
    const leaf = model.leaves[firstOwner.leafIndex]!;
    const leafLines = leaf.text.split('\n');
    const localStart = prefix - firstOwner.lineStart;
    const localEnd = localStart + oldMiddle.length;
    if (leafLines.length === 1) {
      if (newMiddle.length === 1) {
        return planLeafTextChange(
          firstOwner.leafIndex,
          leaf.text,
          newMiddle[0]!,
          expectedText,
        );
      }
      return {
        kind: 'rewrite-range',
        startLeaf: firstOwner.leafIndex,
        endLeaf: firstOwner.leafIndex,
        desiredLeafTexts: newMiddle,
        collapseToOne: false,
        expectedText,
      };
    }
    if (localStart === 0 && localEnd === leafLines.length && newMiddle.length === 0) {
      return {
        kind: 'rewrite-range',
        startLeaf: firstOwner.leafIndex,
        endLeaf: firstOwner.leafIndex,
        desiredLeafTexts: [],
        collapseToOne: false,
        expectedText,
      };
    }
    const desiredLines = [
      ...leafLines.slice(0, localStart),
      ...newMiddle,
      ...leafLines.slice(localEnd),
    ];
    return planLeafTextChange(
      firstOwner.leafIndex,
      leaf.text,
      desiredLines.join('\n'),
      expectedText,
    );
  }

  const affectedOwners = owners.slice(firstOwner.leafIndex, lastOwner.leafIndex + 1);
  const allSingleLine = affectedOwners.every(
    (owner) => owner.lineEnd - owner.lineStart === 1,
  );
  if (allSingleLine) {
    return {
      kind: 'rewrite-range',
      startLeaf: firstOwner.leafIndex,
      endLeaf: lastOwner.leafIndex,
      desiredLeafTexts: newMiddle,
      collapseToOne: false,
      expectedText,
    };
  }

  const firstLines = model.leaves[firstOwner.leafIndex]!.text.split('\n');
  const lastLines = model.leaves[lastOwner.leafIndex]!.text.split('\n');
  const firstPrefixCount = prefix - firstOwner.lineStart;
  const changedEndLine = prefix + oldMiddle.length;
  const lastSuffixCount = lastOwner.lineEnd - changedEndLine;
  const desiredLines = [
    ...firstLines.slice(0, firstPrefixCount),
    ...newMiddle,
    ...lastLines.slice(lastLines.length - lastSuffixCount),
  ];
  return {
    kind: 'rewrite-range',
    startLeaf: firstOwner.leafIndex,
    endLeaf: lastOwner.leafIndex,
    desiredLeafTexts: [desiredLines.join('\n')],
    collapseToOne: true,
    expectedText,
  };
}

/** Convenience wrapper for callers that start from a character replacement. */
export function planNotionReplace(
  leafTexts: readonly string[],
  from: number,
  to: number,
  text: string,
): NotionEditPlan | null {
  const model = buildNotionModel(leafTexts);
  if (model.leaves.length === 0) return null;
  const start = Math.max(0, Math.min(Math.trunc(from), model.text.length));
  const end = Math.max(start, Math.min(Math.trunc(to), model.text.length));
  const expectedText = model.text.slice(0, start) + text + model.text.slice(end);
  return planNotionTextChange(leafTexts, expectedText);
}
