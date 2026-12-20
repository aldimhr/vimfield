async function openScratchOnActiveTab(): Promise<void> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id || !tab.url || !/^https?:/i.test(tab.url)) return;
    await chrome.tabs.sendMessage(
      tab.id,
      { type: 'vib:open-scratch' },
      { frameId: 0 },
    );
  } catch {
    // Restricted page (chrome://, Web Store, PDF) or content script unavailable.
  }
}

export default defineBackground(() => {
  // Settings default via loadSettings/sanitizeSettings when storage is empty;
  // seeding onInstalled could race with the first settings write.
  chrome.commands.onCommand.addListener((command) => {
    if (command === 'open-scratch') void openScratchOnActiveTab();
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (
      message &&
      typeof message === 'object' &&
      (message as { type?: string }).type === 'vib:open-help'
    ) {
      try {
        void chrome.runtime.openOptionsPage();
        sendResponse({ ok: true });
      } catch {
        sendResponse({ ok: false });
      }
    }
    return false;
  });
});
