/**
 * Per-site behaviour rules.
 *
 * - Chat composers treat Enter as "send", so Normal/Visual-mode Enter must not
 *   pass through there (`o`/`O` insert newlines at text level and never
 *   synthesize an Enter key; Insert-mode Enter still sends natively).
 * - Known custom block/canvas editors that we cannot drive safely in place are
 *   left native with a hint pointing at the universal Vim scratch buffer
 *   (shortcut or popup; copy out and paste back). Plain inputs/textareas on
 *   those hosts still work normally. Notion pages have a dedicated block
 *   adapter in main.ts; unknown/read-only Notion panels still show the hint.
 */

export const SCRATCH_SHORTCUT_LABEL = 'Alt+Shift+E';

/** Standard hint for editors that cannot be driven in place. */
export function scratchFallbackHint(subject: string): string {
  return `${subject} — press ${SCRATCH_SHORTCUT_LABEL} (or use the popup's Open Vim scratch) to edit in the scratch buffer, then paste back with Ctrl+V.`;
}

const CHAT_HOSTS = [
  'chatgpt.com',
  'chat.openai.com',
  'gemini.google.com',
  'aistudio.google.com',
  'claude.ai',
  'chat.deepseek.com',
  'grok.com',
  'poe.com',
  'perplexity.ai',
  'copilot.microsoft.com',
  'chat.mistral.ai',
  'chat.qwen.ai',
  'coral.cohere.com',
  // Messaging composers where Enter sends the message.
  'discord.com',
  'discordapp.com',
  'slack.com',
  'whatsapp.com',
  'telegram.org',
  'teams.microsoft.com',
  'teams.live.com',
  'messenger.com',
  'linkedin.com',
  'instagram.com',
];

const CHAT_SELECTORS = [
  '#prompt-textarea',
  '[data-testid="prompt-textarea"]',
  '[data-testid="chat-input"]',
  // Slack / Quill-based message composers.
  '[data-qa="message_input"]',
  '.ql-editor[contenteditable="true"]',
];

const UNSUPPORTED_EDITOR_HOSTS: Array<{ hosts: string[]; reason: string }> = [
  {
    hosts: ['docs.google.com', 'sheets.google.com', 'slides.google.com'],
    reason: scratchFallbackHint('Google Docs/Sheets canvas editors are not supported in place'),
  },
  {
    hosts: [
      'word.cloud.microsoft',
      'word.office.com',
      'word-edit.officeapps.live.com',
      'word.officeapps.live.com',
    ],
    reason: scratchFallbackHint('Word Online is not supported in place'),
  },
];

const NOTION_HOSTS = ['notion.so', 'notion.site', 'notion.com'];

/** True on Notion app hosts where the in-place block driver can run. */
export function isNotionHost(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return NOTION_HOSTS.some((candidate) => hostMatches(host, candidate));
  } catch {
    return false;
  }
}

/** True on Google Docs document URLs where the in-place canvas driver can run. */
export function isGoogleDocsDocument(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() !== 'docs.google.com') return false;
    return parsed.pathname === '/document' || parsed.pathname.startsWith('/document/');
  } catch {
    return false;
  }
}

export interface SiteRule {
  /** Swallow Enter in Normal/Visual mode instead of letting the site send. */
  blockNormalEnter?: boolean;
  /** Contenteditable/framework fields on this host stay native; show this hint. */
  unsupportedReason?: string;
}

export interface HostRule {
  hostname: string;
  chat: boolean;
  unsupportedEditorReason: string | null;
}

function hostMatches(host: string, candidate: string): boolean {
  return host === candidate || host.endsWith(`.${candidate}`);
}

/** Pure host lookup (unit-testable without a DOM). */
export function getHostRule(url: string): HostRule | null {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  const chat = CHAT_HOSTS.some((candidate) => hostMatches(host, candidate));
  const docsDocument = isGoogleDocsDocument(url);
  const unsupported = docsDocument
    ? undefined
    : UNSUPPORTED_EDITOR_HOSTS.find((entry) =>
        entry.hosts.some((candidate) => hostMatches(host, candidate)),
      );
  if (!chat && !unsupported) return null;
  return {
    hostname: host,
    chat,
    unsupportedEditorReason: unsupported ? unsupported.reason : null,
  };
}

export function getSiteRule(url: string, element: Element): SiteRule | null {
  const hostRule = getHostRule(url);
  let selectorChat = false;
  try {
    selectorChat = CHAT_SELECTORS.some((selector) => element.matches(selector));
  } catch {
    selectorChat = false;
  }

  const rule: SiteRule = {};
  if (hostRule?.chat || selectorChat) rule.blockNormalEnter = true;

  const isTextControl =
    element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
  if (hostRule?.unsupportedEditorReason && !isTextControl) {
    rule.unsupportedReason = hostRule.unsupportedEditorReason;
  }

  return rule.blockNormalEnter || rule.unsupportedReason ? rule : null;
}
