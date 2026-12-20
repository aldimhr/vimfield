import {
  loadSettings,
  sanitizeSettings,
  saveSettings,
  type Settings,
} from '../../src/shared/settings.js';
import { KEY_REFERENCE } from '../../src/shared/key-reference.js';

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing options element: #${id}`);
  return element as T;
}

const enabledInput = byId<HTMLInputElement>('enabled');
const startModeSelect = byId<HTMLSelectElement>('start-mode');
const clipboardSyncInput = byId<HTMLInputElement>('clipboard-sync');
const textWidthInput = byId<HTMLInputElement>('text-width');
const expandTabInput = byId<HTMLInputElement>('expand-tab');
const tabWidthInput = byId<HTMLInputElement>('tab-width');
const autoIndentInput = byId<HTMLInputElement>('auto-indent');
const autoCloseBracketsInput = byId<HTMLInputElement>('auto-close-brackets');
const allowedList = byId<HTMLUListElement>('allowed-list');
const addForm = byId<HTMLFormElement>('add-form');
const addInput = byId<HTMLInputElement>('add-input');
const keyGroups = byId<HTMLDivElement>('key-groups');
const versionLabel = byId<HTMLSpanElement>('version');

let settings: Settings = sanitizeSettings(undefined);

async function persist(): Promise<void> {
  try {
    await saveSettings(settings);
  } catch {
    // keep UI usable even when storage rejects
  }
}

function renderGeneral(): void {
  enabledInput.checked = settings.enabled;
  startModeSelect.value = settings.startMode;
  startModeSelect.disabled = !settings.enabled;
  clipboardSyncInput.checked = settings.clipboardSync;
  clipboardSyncInput.disabled = !settings.enabled;
  textWidthInput.value = String(settings.textWidth);
  textWidthInput.disabled = !settings.enabled;
  expandTabInput.checked = settings.expandTab;
  expandTabInput.disabled = !settings.enabled;
  tabWidthInput.value = String(settings.tabWidth);
  tabWidthInput.disabled = !settings.enabled;
  autoIndentInput.checked = settings.autoIndent;
  autoIndentInput.disabled = !settings.enabled;
  autoCloseBracketsInput.checked = settings.autoCloseBrackets;
  autoCloseBracketsInput.disabled = !settings.enabled;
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

function renderKeyReference(): void {
  keyGroups.replaceChildren();
  for (const group of KEY_REFERENCE) {
    const section = document.createElement('div');
    section.className = 'key-group';
    const heading = document.createElement('h3');
    heading.textContent = group.title;
    section.append(heading);
    if (group.caption) {
      const caption = document.createElement('p');
      caption.className = 'caption';
      caption.textContent = group.caption;
      section.append(caption);
    }
    const table = document.createElement('table');
    table.className = 'key-table';
    const body = document.createElement('tbody');
    for (const [keys, description] of group.items) {
      const row = document.createElement('tr');
      const keyCell = document.createElement('td');
      keyCell.textContent = keys;
      const descriptionCell = document.createElement('td');
      descriptionCell.textContent = description;
      row.append(keyCell, descriptionCell);
      body.append(row);
    }
    table.append(body);
    section.append(table);
    keyGroups.append(section);
  }
}

function render(): void {
  renderGeneral();
  renderAllowed();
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

const commitTextWidth = (): void => {
  const parsed = Number.parseInt(textWidthInput.value, 10);
  settings = sanitizeSettings({
    ...settings,
    textWidth: Number.isFinite(parsed) ? parsed : settings.textWidth,
  });
  textWidthInput.value = String(settings.textWidth);
  void persist();
};

textWidthInput.addEventListener('change', commitTextWidth);
textWidthInput.addEventListener('blur', commitTextWidth);

expandTabInput.addEventListener('change', () => {
  settings = { ...settings, expandTab: expandTabInput.checked };
  void persist();
});

autoIndentInput.addEventListener('change', () => {
  settings = { ...settings, autoIndent: autoIndentInput.checked };
  void persist();
});

autoCloseBracketsInput.addEventListener('change', () => {
  settings = { ...settings, autoCloseBrackets: autoCloseBracketsInput.checked };
  void persist();
});

const commitTabWidth = (): void => {
  const parsed = Number.parseInt(tabWidthInput.value, 10);
  settings = sanitizeSettings({
    ...settings,
    tabWidth: Number.isFinite(parsed) ? parsed : settings.tabWidth,
  });
  tabWidthInput.value = String(settings.tabWidth);
  void persist();
};

tabWidthInput.addEventListener('change', commitTabWidth);
tabWidthInput.addEventListener('blur', commitTabWidth);

addForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const pattern = addInput.value.trim();
  if (!pattern) return;
  if (!settings.allowedSites.includes(pattern)) {
    settings = {
      ...settings,
      allowedSites: [...settings.allowedSites, pattern],
    };
  }
  addInput.value = '';
  void persist();
  renderAllowed();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'sync' || !changes.settings) return;
  void loadSettings().then((next) => {
    settings = next;
    render();
  });
});

async function init(): Promise<void> {
  try {
    versionLabel.textContent = chrome.runtime.getManifest().version;
  } catch {
    // keep static fallback
  }
  settings = await loadSettings();
  render();
  renderKeyReference();
}

void init();
