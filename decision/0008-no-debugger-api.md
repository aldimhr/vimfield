# ADR-0008: Do not use `chrome.debugger` / CDP for trusted input

- Status: Accepted
- Date: 2026-12-17

## Context

Synthetic key events are `isTrusted:false` and do not trigger browser default
editing. The only extension path to trusted input is `chrome.debugger` +
`Input.dispatchKeyEvent` / `Input.insertText`. Chrome's DevRel has said browser
automation is an intended use of the API. But it shows a persistent "extension
started debugging this browser" banner, allows access to cookies/network/storage,
and draws heavy store scrutiny — unacceptable for a tool the user types into all
day. Prior art (wasavi, wasmavi, Input Vim, Surfingkeys, Lexical/ProseMirror
adapters) achieves editing without it.

## Decision

Keep `debugger` out of the manifest. Editing uses text-level write-back, native
editing primitives and per-framework adapters. Revisit only if a hard surface is
both high-demand and impossible otherwise, and only as an explicit opt-in permission.

## Consequences

- Clean permission footprint and no debugging banner.
- Some editors will require adapters instead of a generic "just send keys" path.
