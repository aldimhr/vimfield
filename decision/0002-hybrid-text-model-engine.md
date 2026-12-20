# ADR-0002: Hybrid engine — own text model as core, write-back through native primitives

- Status: Accepted
- Date: 2026-12-17

## Context

Four approaches to putting Vim on a web field were evaluated (DOCS.md §2–3):

- A. Translate keys into arrow/Home/End/Delete/`execCommand` events.
- B. Keep an own text buffer, compute the Vim edit, write the result back through the
  browser's editing primitives or an editor adapter.
- C. Run real Vim compiled to WebAssembly in an overlay and write back on `:w`.
- D. Drive trusted input with `chrome.debugger` + CDP.

A alone cannot express word motions, text objects, `dd`, `ci"`, search. B gives full
fidelity on T1/T2 but needs per-framework adapters on T3. C gives true Vim but is
heavy (multi-MB assets, Emscripten toolchain, overlay UX). D requires a scary
permission and a persistent debugging banner.

## Decision

Core is **B**: a pure Vim engine operating on a `TextBuffer` + `Selection` model,
with adapters that write back using **A** as the low-level mechanism (native
setter + `input` event for form controls, `execCommand('insertText')`/`beforeinput`
for contenteditable, editor APIs for frameworks). Keep **C** as an optional
post-v1 mode behind the same adapter interface; **do not** use D.

## Consequences

- Works on T1/T2/T3 at in-place fidelity; T4 falls back to the overlay editor.
- We own cursor/selection translation and undo bookkeeping per adapter.
- A possible future wasmavi-style "real Vim" mode becomes an additional backend,
  not a rewrite.
