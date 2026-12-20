import { countGraphemes } from '../../engine/graphemes.js';
import type { DocsCopyResult } from '../../shared/docs-protocol.js';
import type { DocsDriver, DocsKeyName, DocsMods } from './docs-driver.js';

export interface DocsSelection extends DocsCopyResult {
  selected: boolean;
}

export interface DocsLineInfo {
  before: string;
  after: string;
  line: string;
  /** Grapheme column of the caret within the line. */
  col: number;
}

/**
 * Editing primitives for the Google Docs canvas editor. Everything goes through
 * the DocsDriver's synthetic keys/copy/paste; no DOM text model exists on Docs.
 */
export class DocsEditor {
  constructor(private readonly driver: DocsDriver) {}

  get isMac(): boolean {
    return this.driver.isMac;
  }

  get cmdMod(): DocsMods {
    return this.driver.isMac ? { meta: true } : { ctrl: true };
  }

  get wordMod(): DocsMods {
    return this.driver.isMac ? { alt: true } : { ctrl: true };
  }

  get paraMod(): DocsMods {
    return this.driver.isMac ? { alt: true } : { ctrl: true };
  }

  press(name: DocsKeyName | string, mods: DocsMods = {}, select = false): void {
    this.driver.key(name, select ? { ...mods, shift: true } : mods);
  }

  async settle(): Promise<void> {
    await this.driver.settle();
  }

  async read(): Promise<DocsSelection> {
    await this.settle();
    const data = this.driver.copy();
    return {
      ...data,
      selected: data.text.length > 0 || data.html.length > 0,
    };
  }

  /** Move the caret left/right by graphemes, optionally extending selection. */
  async move(delta: number, select = false): Promise<void> {
    const name: DocsKeyName = delta < 0 ? 'left' : 'right';
    const count = Math.abs(delta);
    for (let index = 0; index < count; index += 1) {
      this.press(name, {}, select);
      if (index % 200 === 199) await this.settle();
    }
  }

  async left(count = 1, select = false): Promise<void> {
    for (let index = 0; index < count; index += 1) {
      this.press('left', {}, select);
      if (index % 200 === 199) await this.settle();
    }
  }

  async right(count = 1, select = false): Promise<void> {
    for (let index = 0; index < count; index += 1) {
      this.press('right', {}, select);
      if (index % 200 === 199) await this.settle();
    }
  }

  async up(count = 1, select = false): Promise<void> {
    for (let index = 0; index < count; index += 1) {
      this.press('up', {}, select);
      if (index % 20 === 19) await this.settle();
    }
  }

  async down(count = 1, select = false): Promise<void> {
    for (let index = 0; index < count; index += 1) {
      this.press('down', {}, select);
      if (index % 20 === 19) await this.settle();
    }
  }

  async paragraphUp(count = 1, select = false): Promise<void> {
    for (let index = 0; index < count; index += 1) {
      this.press('up', this.paraMod, select);
    }
  }

  async paragraphDown(count = 1, select = false): Promise<void> {
    for (let index = 0; index < count; index += 1) {
      this.press('down', this.paraMod, select);
    }
  }

  async pageUp(count = 1): Promise<void> {
    for (let index = 0; index < count; index += 1) this.press('pageup');
  }

  async pageDown(count = 1): Promise<void> {
    for (let index = 0; index < count; index += 1) this.press('pagedown');
  }

  async lineStart(select = false): Promise<void> {
    if (this.isMac) this.press('left', { meta: true }, select);
    else this.press('home', {}, select);
  }

  async lineEnd(select = false): Promise<void> {
    if (this.isMac) this.press('right', { meta: true }, select);
    else this.press('end', {}, select);
  }

  async docStart(select = false): Promise<void> {
    if (this.isMac) this.press('up', { meta: true }, select);
    else this.press('home', { ctrl: true }, select);
  }

  async docEnd(select = false): Promise<void> {
    if (this.isMac) this.press('down', { meta: true }, select);
    else this.press('end', { ctrl: true }, select);
  }

  async wordLeft(select = false): Promise<void> {
    this.press('left', this.wordMod, select);
  }

  async wordRight(select = false): Promise<void> {
    this.press('right', this.wordMod, select);
  }

  /** Text from the caret to the end of the current paragraph (excluding newline). */
  async textAfter(): Promise<string> {
    this.press('down', this.paraMod, true);
    const result = await this.read();
    if (result.selected) this.press('left');
    const index = result.text.indexOf('\n');
    return index < 0 ? result.text : result.text.slice(0, index);
  }

  /** Text from the start of the current paragraph to the caret. */
  async textBefore(): Promise<string> {
    this.press('up', this.paraMod, true);
    const result = await this.read();
    if (result.selected) this.press('right');
    if (result.text.endsWith('\n')) return '';
    const trimmed = result.text.replace(/\n$/, '');
    const index = trimmed.lastIndexOf('\n');
    return index < 0 ? trimmed : trimmed.slice(index + 1);
  }

  async lineInfo(): Promise<DocsLineInfo> {
    const before = await this.textBefore();
    const after = await this.textAfter();
    return {
      before,
      after,
      line: before + after,
      col: countGraphemes(before),
    };
  }

  /**
   * Paragraph text(s) starting at the current caret (intended to be called at
   * a paragraph start); returns up to `count` paragraph strings.
   */
  async paragraphsFromHere(count: number): Promise<string[]> {
    for (let index = 0; index < count; index += 1) {
      this.press('down', this.paraMod, true);
    }
    const result = await this.read();
    if (result.selected) this.press('left');
    return result.text.split('\n').slice(0, count);
  }

  async peekRight(): Promise<string | null> {
    this.press('right', {}, true);
    const result = await this.read();
    if (!result.selected) return null;
    this.press('left');
    return result.text.length > 0 ? result.text : '\n';
  }

  async peekLeft(): Promise<string | null> {
    this.press('left', {}, true);
    const result = await this.read();
    if (!result.selected) return null;
    this.press('right');
    return result.text.length > 0 ? result.text : '\n';
  }

  async insertText(text: string): Promise<void> {
    if (text.length === 0) return;
    this.driver.paste({ text });
    await this.settle();
  }

  async paste(data: { text: string; html?: string }): Promise<void> {
    this.driver.paste(data);
    await this.settle();
  }

  backspace(): void {
    this.press('backspace');
  }

  deleteForward(): void {
    this.press('delete');
  }

  enter(): void {
    this.press('enter');
  }

  tab(): void {
    this.press('tab');
  }

  async undo(): Promise<void> {
    this.press('z', this.cmdMod);
    await this.settle();
  }

  async redo(): Promise<void> {
    if (this.isMac) this.press('z', { meta: true, shift: true });
    else this.press('y', { ctrl: true });
    await this.settle();
  }

  find(): void {
    this.press('f', this.cmdMod);
  }

  findNext(): void {
    this.press('g', this.cmdMod);
  }

  findPrev(): void {
    this.press('g', { ...this.cmdMod, shift: true });
  }

  focus(): void {
    this.driver.focus();
  }

  blur(): void {
    this.driver.blur();
  }

  collapseStart(): void {
    this.press('left');
  }

  collapseEnd(): void {
    this.press('right');
  }
}
