# ADR-0009: Scope — Chrome MV3 first, Firefox later, Google Docs out of v1 in-place

- Status: Accepted (Google Docs document in-place support superseded by ADR-0011)
- Date: 2026-12-17

## Context

Chrome is the primary browser for the target user and the only one with the full
`world: "MAIN"` + MV3 tooling assumptions we are testing. Firefox 128+ supports
main-world content scripts too, so parity should be a build target later, not a
fork. Google Docs canvas rendering makes in-place editing depend on undocumented
Google internals that break without notice; promising it in v1 would tie our
reputation to someone else's obfuscated code.

## Decision

- Ship **Chrome MV3** for 1.0. Add a **Firefox** build in Phase 6 and test the
  differences (`browser.*`, `world` support, `Ctrl+[` reserved).
- **Google Docs/Sheets**: no in-place support in v1. Offer the `:e` overlay and
  site exclusion. Re-evaluate later behind an opt-in experimental adapter.
- **Code-in-browser editors** (Monaco, CodeMirror 6) are in scope for Phase 4 as
  T3 adapters.
- No page-navigation features; coexistence with Vimium/Surfingkeys is a tested
  requirement (they must not both claim keys inside fields).

## Consequences

- Clear, honest marketing: "Vim in web inputs — native fields, contenteditable,
  and the major rich-text and code editors."
- Firefox and Google Docs work are deferred without blocking the core.
