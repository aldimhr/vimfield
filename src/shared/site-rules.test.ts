import { describe, expect, it } from 'vitest';
import {
  getHostRule,
  isGoogleDocsDocument,
  isNotionHost,
  SCRATCH_SHORTCUT_LABEL,
  scratchFallbackHint,
} from './site-rules.js';

describe('getHostRule', () => {
  it('flags chat hosts and their subdomains', () => {
    expect(getHostRule('https://chatgpt.com/c/123')).toMatchObject({
      hostname: 'chatgpt.com',
      chat: true,
      unsupportedEditorReason: null,
    });
    expect(getHostRule('https://chat.openai.com/')).toMatchObject({ chat: true });
    expect(getHostRule('https://gemini.google.com/app')).toMatchObject({ chat: true });
    expect(getHostRule('https://claude.ai/chat/abc')).toMatchObject({ chat: true });
    expect(getHostRule('https://chat.mistral.ai/chat')).toMatchObject({ chat: true });
    expect(getHostRule('https://sub.chatgpt.com/')).toMatchObject({ chat: true });
  });

  it('flags messaging hosts where Enter sends', () => {
    expect(getHostRule('https://discord.com/channels/@me')).toMatchObject({ chat: true });
    expect(getHostRule('https://app.slack.com/client/T1/C1')).toMatchObject({ chat: true });
    expect(getHostRule('https://web.whatsapp.com/')).toMatchObject({ chat: true });
    expect(getHostRule('https://web.telegram.org/a/')).toMatchObject({ chat: true });
    expect(getHostRule('https://teams.microsoft.com/l/chat')).toMatchObject({ chat: true });
    expect(getHostRule('https://www.linkedin.com/messaging/')).toMatchObject({ chat: true });
  });

  it('flags known custom block/canvas editors as unsupported for contenteditable', () => {
    // Notion now has an in-place block driver; read-only/unknown panels still
    // fall back to the scratch hint in main.ts.
    expect(getHostRule('https://www.notion.so/workspace/page')).toBeNull();
    expect(getHostRule('https://www.notion.site/workspace/page')).toBeNull();
    expect(getHostRule('https://app.notion.com/p/page')).toBeNull();
    expect(getHostRule('https://sheets.google.com/spreadsheets/d/1/edit')).toMatchObject({
      unsupportedEditorReason: expect.stringContaining('Google Docs'),
    });
    expect(getHostRule('https://sheets.google.com/spreadsheets/d/1/edit')?.unsupportedEditorReason).toContain(
      SCRATCH_SHORTCUT_LABEL,
    );
    expect(getHostRule('https://sheets.google.com/spreadsheets/d/1/edit')?.unsupportedEditorReason).toContain(
      'paste back with Ctrl+V',
    );
    // Google Docs documents now have the in-place canvas driver, so they are
    // not marked as an unsupported host; the driver falls back to scratch if
    // the hidden editing iframe cannot be driven.
    expect(getHostRule('https://docs.google.com/document/d/1/edit')).toBeNull();
  });

  it('flags Word Online hosts and points at the scratch buffer', () => {
    for (const url of [
      'https://word.cloud.microsoft/',
      'https://word.office.com/',
      'https://word-edit.officeapps.live.com/we/wordeditorframe.aspx',
      'https://word.officeapps.live.com/we/wordeditorframe.aspx',
    ]) {
      const rule = getHostRule(url);
      expect(rule, url).not.toBeNull();
      expect(rule?.unsupportedEditorReason, url).toContain('Word Online');
      expect(rule?.unsupportedEditorReason, url).toContain(SCRATCH_SHORTCUT_LABEL);
    }
  });

  it('builds the standard scratch fallback hint', () => {
    const hint = scratchFallbackHint('Thing is not supported in place');
    expect(hint).toContain('Thing is not supported in place');
    expect(hint).toContain(SCRATCH_SHORTCUT_LABEL);
    expect(hint).toContain('Open Vim scratch');
    expect(hint).toContain('Ctrl+V');
  });

  it('identifies Notion hosts and subdomains', () => {
    expect(isNotionHost('https://www.notion.so/workspace/page')).toBe(true);
    expect(isNotionHost('https://notion.site/page')).toBe(true);
    expect(isNotionHost('https://app.notion.com/p/page')).toBe(true);
    expect(isNotionHost('https://sub.notion.com/p/page')).toBe(true);
    expect(isNotionHost('https://notion.com/')).toBe(true);
    expect(isNotionHost('https://notion.example.com/')).toBe(false);
    expect(isNotionHost('https://docs.google.com/document/d/1/edit')).toBe(false);
    expect(isNotionHost('not a url')).toBe(false);
  });

  it('identifies Google Docs document URLs only', () => {
    expect(isGoogleDocsDocument('https://docs.google.com/document/d/abc/edit')).toBe(true);
    expect(isGoogleDocsDocument('https://docs.google.com/document/u/0/')).toBe(true);
    expect(isGoogleDocsDocument('https://docs.google.com/document/create')).toBe(true);
    expect(isGoogleDocsDocument('https://sheets.google.com/spreadsheets/d/1/edit')).toBe(false);
    expect(isGoogleDocsDocument('https://docs.google.com/spreadsheets/d/1/edit')).toBe(false);
    expect(isGoogleDocsDocument('https://docs.google.com/presentation/d/1/edit')).toBe(false);
    expect(isGoogleDocsDocument('https://docs.google.com/')).toBe(false);
    expect(isGoogleDocsDocument('not a url')).toBe(false);
  });

  it('returns null for ordinary sites, non-chat Google properties and invalid URLs', () => {
    expect(getHostRule('https://github.com/owner/repo')).toBeNull();
    expect(getHostRule('https://mail.google.com/mail/u/0/')).toBeNull();
    expect(getHostRule('https://outlook.office.com/mail/')).toBeNull();
    expect(getHostRule('https://example.sharepoint.com/')).toBeNull();
    expect(getHostRule('https://example.com/')).toBeNull();
    expect(getHostRule('not a url')).toBeNull();
  });
});
