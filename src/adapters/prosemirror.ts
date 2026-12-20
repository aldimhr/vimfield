import { AsyncContentEditableAdapter } from './async-contenteditable.js';
import { bridgeRequest } from './bridge.js';

const PROSEMIRROR_CURSOR_SETTLE_MS = 25;

function normalizePmText(value: string): string {
  return value.replace(/\u00a0/g, ' ');
}

/**
 * ProseMirror / TipTap adapter. DOM edits via execCommand are reconciled by
 * ProseMirror's DOMObserver, which flushes on a ~20 ms timer. Editing again
 * before that flush makes ProseMirror reconcile overlapping DOM changes and
 * corrupt paragraphs (e.g. undo merging both lines), so edits are serialised
 * through the async queue. After each edit we poll the page-world view's own
 * document text (via `pmViewDesc.node.textContent` over the bridge) until the
 * editor state has caught up. Native Insert typing is buffered by the Session
 * while the queue is busy.
 */
export class ProseMirrorAdapter extends AsyncContentEditableAdapter {
  constructor(root: HTMLElement) {
    super(root, { supportsMultiline: true, richText: true, selectionDrift: true }, 'prosemirror');
  }

  private pmText(): string | null {
    const result = bridgeRequest<string | null>(this.element, 'pm:text');
    return typeof result === 'string' ? result : null;
  }

  protected override settleTick(): Promise<void> {
    return new Promise((resolve) => {
      setTimeout(resolve, PROSEMIRROR_CURSOR_SETTLE_MS);
    });
  }

  protected override async afterEdit(expectedText: string): Promise<void> {
    const wanted = normalizePmText(expectedText);
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const current = this.pmText();
      if (current !== null && normalizePmText(current) === wanted) return;
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    }
  }

  protected override selectionNeedsSettle(): boolean {
    return true;
  }

  protected override splitNewlineInserts(): boolean {
    // Chrome's execCommand insertText turns "\n" into paragraphs in one go;
    // ProseMirror reconciles that DOM into its document model.
    return false;
  }

  /**
   * ProseMirror's DOMObserver mis-parses a delete that starts inside one
   * paragraph and ends inside another (it re-inserts the removed paragraph's
   * text). Instead: delete each affected line's text within its own block
   * (right to left), then remove the now-empty paragraph boundaries one at a
   * time. Each primitive step is a same-block edit ProseMirror handles cleanly.
   */
  protected override deleteSteps(
    baseText: string,
    from: number,
    to: number,
  ): Array<{ from: number; to: number; expectedAfter: string }> {
    const removed = baseText.slice(from, to);
    if (!removed.includes('\n')) {
      return [{ from, to, expectedAfter: baseText.slice(0, from) + baseText.slice(to) }];
    }

    const parts = removed.split('\n');
    const textDeletes: Array<{ from: number; to: number }> = [];
    let cursor = from;
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]!;
      if (part.length > 0) textDeletes.push({ from: cursor, to: cursor + part.length });
      cursor += part.length;
      if (i < parts.length - 1) cursor += 1;
    }

    const steps: Array<{ from: number; to: number; expectedAfter: string }> = [];
    let working = baseText;
    // Remove text within each block, right to left (offsets stay valid).
    for (let i = textDeletes.length - 1; i >= 0; i -= 1) {
      const deletion = textDeletes[i]!;
      working = working.slice(0, deletion.from) + working.slice(deletion.to);
      steps.push({ from: deletion.from, to: deletion.to, expectedAfter: working });
    }
    // Remove the line breaks one at a time at `from` (they are now contiguous).
    const boundaryCount = parts.length - 1;
    for (let i = 0; i < boundaryCount; i += 1) {
      working = working.slice(0, from) + working.slice(from + 1);
      steps.push({ from, to: from + 1, expectedAfter: working });
    }
    return steps;
  }

  protected override async performDelete(from: number, to: number): Promise<void> {
    this.applyDomSelection(from, to);
    if (from === to) return;
    try {
      if (!document.execCommand('delete', false)) this.deleteRangeDirect(from, to);
    } catch {
      this.deleteRangeDirect(from, to);
    }
  }

  protected override async performInsertText(at: number, text: string): Promise<void> {
    this.applyDomSelection(at, at);
    try {
      if (!document.execCommand('insertText', false, text)) this.insertTextDirect(at, text);
    } catch {
      this.insertTextDirect(at, text);
    }
  }

  protected override async performNewline(at: number): Promise<void> {
    await this.performInsertText(at, '\n');
  }

  private deleteRangeDirect(from: number, to: number): void {
    const selection = window.getSelection();
    const range = this.buildDomRange(from, to);
    if (!selection || !range) return;
    range.deleteContents();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  private insertTextDirect(at: number, text: string): void {
    const selection = window.getSelection();
    const range = this.buildDomRange(at, at);
    if (!selection || !range) return;
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }
}
