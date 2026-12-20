export interface Settings {
  enabled: boolean;
  startMode: 'normal' | 'insert';
  /**
   * Site whitelist: bare hostnames (e.g. `github.com`) or URL glob patterns
   * (e.g. `*://github.com/*`). Vim runs in place only where this matches.
   */
  allowedSites: string[];
  /** Copy yanked/deleted text to the OS clipboard (write-only; paste uses the internal register). */
  clipboardSync: boolean;
  /** Default text width for `gq` reflow and `:set tw=`. */
  textWidth: number;
  /** Insert-mode helper: Tab inserts spaces to the next tab stop. */
  expandTab: boolean;
  /** Tab stop width for expandTab (1–8, default 2). */
  tabWidth: number;
  /** Insert-mode helper: Enter keeps the current line's leading whitespace. */
  autoIndent: boolean;
  /** Insert-mode helper: typing an opener inserts the closing pair. */
  autoCloseBrackets: boolean;
}

export const SETTINGS_KEY = 'settings';

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  startMode: 'normal',
  allowedSites: [],
  clipboardSync: false,
  textWidth: 80,
  expandTab: false,
  tabWidth: 2,
  autoIndent: false,
  autoCloseBrackets: false,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function sanitizeSettings(raw: unknown): Settings {
  if (!isRecord(raw)) return { ...DEFAULT_SETTINGS, allowedSites: [] };
  const allowed = Array.isArray(raw.allowedSites)
    ? raw.allowedSites.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean)
    : [];
  const parsedWidth =
    typeof raw.textWidth === 'number' && Number.isFinite(raw.textWidth)
      ? Math.trunc(raw.textWidth)
      : DEFAULT_SETTINGS.textWidth;
  const parsedTabWidth =
    typeof raw.tabWidth === 'number' && Number.isFinite(raw.tabWidth)
      ? Math.trunc(raw.tabWidth)
      : DEFAULT_SETTINGS.tabWidth;
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_SETTINGS.enabled,
    startMode: raw.startMode === 'insert' ? 'insert' : 'normal',
    allowedSites: [...new Set(allowed)],
    clipboardSync: typeof raw.clipboardSync === 'boolean' ? raw.clipboardSync : false,
    textWidth: Math.max(10, Math.min(500, parsedWidth)),
    expandTab: typeof raw.expandTab === 'boolean' ? raw.expandTab : false,
    tabWidth: Math.max(1, Math.min(8, parsedTabWidth)),
    autoIndent: typeof raw.autoIndent === 'boolean' ? raw.autoIndent : false,
    autoCloseBrackets:
      typeof raw.autoCloseBrackets === 'boolean' ? raw.autoCloseBrackets : false,
  };
}

export async function loadSettings(): Promise<Settings> {
  try {
    const stored = await chrome.storage.sync.get(SETTINGS_KEY);
    return sanitizeSettings(stored[SETTINGS_KEY]);
  } catch {
    return { ...DEFAULT_SETTINGS, allowedSites: [] };
  }
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.sync.set({ [SETTINGS_KEY]: sanitizeSettings(settings) });
}

export function onSettingsChange(callback: (settings: Settings) => void): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (areaName !== 'sync') return;
    const change = changes[SETTINGS_KEY];
    if (!change) return;
    callback(sanitizeSettings(change.newValue));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

function globToRegExp(glob: string): RegExp {
  const source = escapeRegExp(glob).replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${source}$`);
}

/** True when `url` matches any whitelist pattern. */
export function matchesSite(url: string, patterns: readonly string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const lowerUrl = url.toLowerCase();

  for (const rawPattern of patterns) {
    const pattern = rawPattern.trim().toLowerCase();
    if (!pattern) continue;

    if (pattern.includes('://')) {
      if (globToRegExp(pattern).test(lowerUrl)) return true;
      continue;
    }

    const hostPattern = pattern.replace(/\/.*$/, '');
    if (hostPattern.startsWith('*.')) {
      const base = hostPattern.slice(2);
      if (host === base || host.endsWith(`.${base}`)) return true;
    } else if (host === hostPattern || host.endsWith(`.${hostPattern}`)) {
      return true;
    }
  }
  return false;
}

/** Pattern to add when the user clicks "Enable on this site". */
export function sitePatternForUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (!parsed.hostname) return null;
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}
