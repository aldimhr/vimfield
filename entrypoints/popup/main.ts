import {
  loadSettings,
  matchesSite,
  saveSettings,
  sitePatternForUrl,
  type Settings,
} from '../../src/shared/settings.js';

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing popup element: #${id}`);
  return element as T;
}

const enabledInput = byId<HTMLInputElement>('enabled');
const startModeSelect = byId<HTMLSelectElement>('start-mode');
const clipboardSyncInput = byId<HTMLInputElement>('clipboard-sync');
const siteHostLabel = byId<HTMLSpanElement>('site-host');
const toggleSiteButton = byId<HTMLButtonElement>('toggle-site');
const siteNote = byId<HTMLParagraphElement>('site-note');
const allowedList = byId<HTMLUListElement>('allowed-list');
const addForm = byId<HTMLFormElement>('add-form');
const addInput = byId<HTMLInputElement>('add-input');
const openOptionsButton = byId<HTMLButtonElement>('open-options');
const copyDiagnosticsButton = byId<HTMLButtonElement>('copy-diagnostics');
const diagStatus = byId<HTMLParagraphElement>('diag-status');
const diagOutput = byId<HTMLPreElement>('diag-output');
const openScratchButton = byId<HTMLButtonElement>('open-scratch');
const scratchStatus = byId<HTMLParagraphElement>('scratch-status');

let settings: Settings = {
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
let activeUrl: string | null = null;

async function persist(): Promise<void> {
  try {
    await saveSettings(settings);
  } catch {
    // Keep the UI usable even if storage rejects.
  }
}

function renderGeneral(): void {
  enabledInput.checked = settings.enabled;
  startModeSelect.value = settings.startMode;
  startModeSelect.disabled = !settings.enabled;
  clipboardSyncInput.checked = settings.clipboardSync;
  clipboardSyncInput.disabled = !settings.enabled;
}

function renderAllowed(): void {
  allowedList.replaceChildren();
  if (settings.allowedSites.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = 'No allowed sites — Vim is off everywhere';
    allowedList.append(empty);
    return;
  }
  for (const pattern of settings.allowedSites) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = pattern;
    label.title = pattern;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `Remove ${pattern}`);
    remove.addEventListener('click', () => {
      settings = {
        ...settings,
        allowedSites: settings.allowedSites.filter((value) => value !== pattern),
      };
      void persist();
      render();
    });
    item.append(label, remove);
    allowedList.append(item);
  }
}

function renderSite(): void {
  const isWebPage = Boolean(activeUrl && /^https?:/i.test(activeUrl));
  if (!isWebPage || !activeUrl) {
    siteHostLabel.textContent = 'Not available';
    toggleSiteButton.disabled = true;
    toggleSiteButton.textContent = 'Enable on this site';
    siteNote.textContent = 'Only regular web pages can be added to the whitelist.';
    return;
  }

  let host = '';
  try {
    host = new URL(activeUrl).hostname.toLowerCase();
  } catch {
    host = '';
  }
  siteHostLabel.textContent = host || 'Unknown';
  siteHostLabel.title = activeUrl;

  const allowed = matchesSite(activeUrl, settings.allowedSites);
  toggleSiteButton.disabled = false;
  toggleSiteButton.textContent = allowed ? 'Disable on this site' : 'Enable on this site';
  siteNote.textContent = allowed ? 'Vim is enabled on this site.' : 'Vim is off on this site.';
}

function renderScratch(): void {
  const isWebPage = Boolean(activeUrl && /^https?:/i.test(activeUrl));
  openScratchButton.disabled = !settings.enabled || !isWebPage;
  if (!isWebPage && activeUrl) {
    scratchStatus.textContent = "Scratch editor isn't available on this page.";
  } else if (!settings.enabled) {
    scratchStatus.textContent = 'Extension is disabled.';
  } else {
    scratchStatus.textContent = '';
  }
}

function render(): void {
  renderGeneral();
  renderAllowed();
  renderSite();
  renderScratch();
}

enabledInput.addEventListener('change', () => {
  settings = { ...settings, enabled: enabledInput.checked };
  void persist();
  renderGeneral();
});

startModeSelect.addEventListener('change', () => {
  settings = {
    ...settings,
    startMode: startModeSelect.value === 'insert' ? 'insert' : 'normal',
  };
  void persist();
});

clipboardSyncInput.addEventListener('change', () => {
  settings = { ...settings, clipboardSync: clipboardSyncInput.checked };
  void persist();
});

openOptionsButton.addEventListener('click', () => {
  try {
    void chrome.runtime.openOptionsPage();
  } catch {
    // options page unavailable
  }
});

openScratchButton.addEventListener('click', () => {
  void (async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !tab.url || !/^https?:/i.test(tab.url)) {
        throw new Error('Unsupported page');
      }
      const response = (await chrome.tabs.sendMessage(
        tab.id,
        { type: 'vib:open-scratch' },
        { frameId: 0 },
      )) as { ok?: boolean; reason?: string } | undefined;
      if (!response?.ok) throw new Error(response?.reason ?? 'No response');
      window.close();
    } catch {
      scratchStatus.textContent = "Scratch editor isn't available on this page.";
    }
  })();
});

copyDiagnosticsButton.addEventListener('click', () => {
  void (async () => {
    diagStatus.textContent = 'Collecting diagnostics…';
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('No active tab');
      const response = (await chrome.tabs.sendMessage(tab.id, { type: 'vib:diagnostics' })) as
        | { ok?: boolean }
        | undefined;
      if (!response?.ok) throw new Error('No response');
      const text = JSON.stringify(response, null, 2);
      diagOutput.textContent = text;
      diagOutput.hidden = false;
      try {
        await navigator.clipboard.writeText(text);
        diagStatus.textContent = 'Diagnostics copied to clipboard.';
      } catch {
        diagStatus.textContent = 'Diagnostics captured — copy the text below.';
      }
    } catch {
      diagOutput.hidden = true;
      diagStatus.textContent =
        'No field diagnostics on this page (restricted URL or extension page).';
    }
  })();
});

toggleSiteButton.addEventListener('click', () => {
  const url = activeUrl;
  if (!url || !/^https?:/i.test(url)) return;
  const pattern = sitePatternForUrl(url);
  if (!pattern) return;

  if (matchesSite(url, settings.allowedSites)) {
    settings = {
      ...settings,
      allowedSites: settings.allowedSites.filter((value) => !matchesSite(url, [value])),
    };
  } else if (!settings.allowedSites.includes(pattern)) {
    settings = { ...settings, allowedSites: [...settings.allowedSites, pattern] };
  }
  void persist();
  render();
});

addForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const pattern = addInput.value.trim();
  if (!pattern) return;
  if (!settings.allowedSites.includes(pattern)) {
    settings = { ...settings, allowedSites: [...settings.allowedSites, pattern] };
    void persist();
  }
  addInput.value = '';
  render();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'sync' || !changes.settings) return;
  void loadSettings().then((next) => {
    settings = next;
    render();
  });
});

async function init(): Promise<void> {
  settings = await loadSettings();
  render();
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeUrl = tab?.url ?? null;
  } catch {
    activeUrl = null;
  }
  renderSite();
  renderScratch();
}

void init();
