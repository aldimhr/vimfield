# ADR-0011: In-place Google Docs canvas driver via hidden event-target iframe

- Status: Accepted
- Date: 2026-12-19

## Context

ADR-0009 kept Google Docs out of in-place v1 support because Docs canvas
rendering exposes no DOM text model. ADR-0010 added a universal scratch
fallback, but copy-out/paste-back is two extra steps users do not want for
documents they edit all day. Research found that Docs routes all typing through
a hidden `iframe.docs-texteventtarget-iframe` containing a contenteditable/
`role=textbox` target and accepts synthetic keyboard/clipboard events created
in that iframe's realm; existing community extensions demonstrate reading
selection via synthetic copy events (without OS clipboard) and inserting via
synthetic paste events.

## Decision

- Add an **in-place Google Docs document driver** for
  `docs.google.com/document*` using a clean-room implementation:
  - MAIN-world bridge methods `docs:key/copy/paste/focus/blur/probe` operate on
    the hidden event-target iframe; synthetic `KeyboardEvent`s use the iframe's
    own window constructor; synthetic `ClipboardEvent('copy'/'paste')` carry a
    `DataTransfer` so selection text/HTML is read and inserted without system
    clipboard access (plain `execCommand('insertText')` fallback if paste event
    is not handled).
  - The content script attaches a capture keydown listener on the hidden
    iframe's window, ignores synthetic events (`isTrusted=false`), queues
    commands in an async Vim controller, keeps Insert mode native (IME/typing
    pass through; Esc returns to Normal), preserves Docs Cmd shortcuts, and uses
    Docs' Find box for `/ ?`, Docs undo/redo, and a dedicated bottom-left overlay.
  - Supported surface is deliberately scoped: Docs documents only; Sheets/Slides
    and Word Online remain T4 with the universal scratch fallback. If the hidden
    iframe/protocol is unavailable or breaks, the driver suspends and the
    existing scratch shortcut/popup fallback still works.
  - No new permissions (`storage`, `clipboardWrite`, `<all_urls>` unchanged);
    no network, no debugger.
- Tests use an in-memory fake Docs driver for the async Vim layer and a routed
  `docs.google.com` fixture that implements the synthetic key/copy/paste
  protocol so the real bridge/controller/overlay are exercised in Chromium.

## Consequences

- Google Docs documents get direct in-place Vim motions/operators/text
  objects/visual/counts/dot-repeat with Docs formatting/undo, while Sheets/
  Slides/Word Online keep the safe scratch fallback.
- Relies on undocumented Docs event behavior: Google can change it; feature
  detection + suspend + fallback + diagnostics mitigate. Known limits: line-local
  word motions, native-approximate visual word motions, operator-only text
  objects, Docs native undo grouping, no special table/comment/header handling.
- Real logged-in Docs manual QA is still required before store submission.
