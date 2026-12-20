import { AsyncContentEditableAdapter, nextFrame } from './async-contenteditable.js';

/**
 * Slate adapter: Slate ignores `execCommand` and applies edits only through
 * cancelable `beforeinput` events dispatched in the page realm. Model updates
 * are synchronous; React's DOM render and Slate's DOM selection sync need a
 * frame, so operations run through the async queue and the base class polls
 * until the DOM matches the expected intermediate text after every task.
 */
export class SlateAdapter extends AsyncContentEditableAdapter {
  constructor(root: HTMLElement) {
    super(root, { supportsMultiline: true, richText: true, selectionDrift: true }, 'slate');
  }

  protected override settleTick(): Promise<void> {
    return nextFrame();
  }

  protected override async performDelete(from: number, to: number): Promise<void> {
    this.applyDomSelection(from, to);
    await nextFrame();
    this.dispatchBeforeInput('deleteContentBackward');
  }

  protected override async performInsertText(at: number, text: string): Promise<void> {
    this.applyDomSelection(at, at);
    await nextFrame();
    this.dispatchBeforeInput('insertText', text);
  }

  protected override async performNewline(at: number): Promise<void> {
    this.applyDomSelection(at, at);
    await nextFrame();
    this.dispatchBeforeInput('insertParagraph');
  }
}
