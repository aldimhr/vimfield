# ADR-0004: Tiered adapter architecture with an overlay fallback

- Status: Accepted
- Date: 2026-12-17

## Context

"Every input on the web" spans native inputs, plain contenteditable, framework
editors, canvas editors, iframes and shadow DOM. A single handler cannot cover them:
framework editors reject raw DOM writes, canvas editors have no DOM text at all.
Shipping a claim of universal support that silently misbehaves is the main failure
mode of prior art.

## Decision

Classify surfaces into tiers and give each an explicit adapter:

- T1: `<input>` text-like, `<textarea>` → native adapter.
- T2: plain `contenteditable` / `role="textbox"` → Selection API adapter.
- T3: ProseMirror/TipTap, Lexical, Slate, Draft.js, CodeMirror 6, Monaco → one
  adapter per framework, only where the framework is detected.
- T4: everything else (Google Docs/Sheets, unrecognised custom editors) → no
  in-place editing; offer the `:e` scratch overlay.

Each adapter declares capabilities (`canReadText`, `canWriteText`,
`canSetSelection`, `supportsMultiline`, `visualLineMoves`, `richText`) and must fail
safe: if it cannot apply an edit faithfully, it reports failure rather than writing
DOM out of sync with the editor model.

## Consequences

- Honest UX: unsupported fields show "press `:e` to edit in Vim" instead of broken keys.
- Adapter code is isolated so a site update breaks one file, not the engine.
- Google Docs is explicitly out of scope for in-place support in v1.
