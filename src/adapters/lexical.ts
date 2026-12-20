import { AsyncContentEditableAdapter } from './async-contenteditable.js';

/**
 * Lexical adapter: Lexical's reconciler updates asynchronously after a
 * microtask. Text replacements use execCommand (Lexical reconciles the DOM
 * change via its input handler, so the DOM changes synchronously); structural
 * deletes and newlines go through cancelable `beforeinput` events, which
 * Lexical accepts. Queue flushes within microtasks, so native Insert typing is
 * only briefly buffered (if at all).
 */
export class LexicalAdapter extends AsyncContentEditableAdapter {
  constructor(root: HTMLElement) {
    super(root, { supportsMultiline: true, richText: true, selectionDrift: true }, 'lexical');
  }

  protected override async settleTick(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
  }

  protected override async performDelete(from: number, to: number): Promise<void> {
    this.applyDomSelection(from, to);
    this.dispatchBeforeInput('deleteContentBackward');
  }

  protected override async performInsertText(at: number, text: string): Promise<void> {
    this.applyDomSelection(at, at);
    const root = this.element;
    if (!root.isConnected) return;
    let ok = false;
    try {
      ok = document.execCommand('insertText', false, text);
    } catch {
      ok = false;
    }
    if (!ok) {
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0);
        range.deleteContents();
        const node = document.createTextNode(text);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
  }

  protected override async performNewline(at: number): Promise<void> {
    this.applyDomSelection(at, at);
    this.dispatchBeforeInput('insertParagraph');
  }
}
