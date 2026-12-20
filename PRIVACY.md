# Privacy Policy — vi-binding-ext

Last updated: 2026-12-18

vi-binding-ext is a Chrome extension that adds Vim modal editing to text fields
on web pages.

## What we collect

**Nothing.** The extension has no analytics, no telemetry, no accounts and makes
no network requests. We do not collect, transmit or sell any personal data,
browsing history, or page content.

## What is stored locally

- **Settings** (`chrome.storage.sync`): enabled flag, start mode, allowed-site
  whitelist patterns (Vim stays off everywhere until sites are added), clipboard-copy
  preference, reflow width and Insert-mode helper preferences (expand Tab, tab
  width, auto-indent, auto-close brackets). Chrome may sync this small settings
  object between the user's signed-in Chrome profiles as part of `storage.sync`.
- **Clipboard (optional, off by default):** when "Copy yanks to clipboard" is
  enabled, text you yank or delete with Vim commands is written to the system
  clipboard. Nothing is read from the clipboard by the extension.
- **Diagnostics (on demand only):** pressing "Copy diagnostics" in the toolbar
  popup reads a small local summary from the active tab (adapter name, field
  type, capabilities, current mode, URL and frame role) and copies it to the
  clipboard for bug reports. It never includes typed text or document content,
  and nothing is sent anywhere automatically.

## Permissions rationale

- **`storage`** — save settings.
- **`clipboardWrite`** — optional "Copy yanks to clipboard"; used when the user
  explicitly presses "Copy diagnostics" or writes the global Vim scratch editor
  (`:w` / `:wq` copies the scratch text to the clipboard for pasting back into
  the page). No clipboard read permission is requested; loading existing
  clipboard content into scratch is not automatic.
- **Host access to all sites (`<all_urls>`)** — required so the content script
  can load on regular pages to check the user's site whitelist and provide the
  manual global scratch shortcut. The in-place Vim layer attaches only on sites
  the user explicitly allows; scripts run locally in the page and no page data
  leaves the browser.

## In-place Google Docs editing

On Google Docs documents, the extension drives the document editor through
Google Docs' own hidden editing iframe using synthetic keyboard events and
synthetic copy/paste events (reading/inserting text locally in the page). This
does not use the system clipboard for copying the document selection and sends
no data anywhere. It is an undocumented browser-side integration and may stop
working if Google changes Docs; the extension falls back to the global scratch
buffer in that case.

## In-place Notion editing

On Notion pages, the extension edits directly in the page's block editor by
reading and updating editable block text locally through DOM selection/input
events, native cut/copy event paths for whole blocks, and synthetic Enter/Tab
events for block splits/outdents. Nothing is sent over the network; the system
clipboard is used only for the clipboard-copy setting or explicit scratch
commands. This relies on Notion's browser-side editor structure and may stop
working if Notion changes it; unknown/read-only Notion surfaces fall back to the
scratch hint.

## Scratch buffer

The `:e` scratch buffer runs locally in the page's UI and writes back only to
the field it was opened from, when the user asks (`:w` / `:wq`).

The **global Vim scratch editor** (opened with `Alt+Shift+E` / the popup on
pages such as Google Docs or Word Online) runs locally in the page overlay. It
prefills the current page selection if the browser exposes it (otherwise starts
empty) and sends nothing anywhere. `:w` / `:wq` copy the scratch text to the OS
clipboard so the user can paste it back; `:q!` discards. No page document text
is read beyond the selection, and the extension does not modify the page's
editor directly.

## Third parties

No third-party services, SDKs or trackers are used.

## Changes

Any future change to data handling will be reflected in this document and in
the extension's repository before release.

## Contact

Please open an issue on the project's repository for privacy questions.
