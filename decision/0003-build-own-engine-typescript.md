# ADR-0003: Build the engine from scratch in TypeScript; do not fork Input Vim

- Status: Accepted
- Date: 2026-12-17

## Context

Input Vim (MIT) is the closest existing implementation and already has a working
module layout. Forking would shorten the path to a demo. However:

- It is unmaintained and plain JS with no type contracts between engine and handlers.
- Its motion resolution is duplicated between input and contenteditable handlers.
- Its contenteditable handler and wrapped-line handling are the known weak parts.
- Its architecture does not separate pure text logic from surface adapters, which is
  what the tiered adapter plan needs.

## Decision

Build a fresh TypeScript project. Take ideas and module boundaries from Input Vim
and wasavi, but structure it as:

- `src/engine` — pure, zero-DOM package (state machine, motions, operators, text
  objects, undo tree, buffer).
- `src/adapters` — surface implementations against a single adapter contract.
- `src/content`, `src/main-world`, `src/popup`, etc.

Keep everything MIT-compatible and open source.

## Consequences

- Slower to first demo than a fork; faster and safer for the multi-surface goal.
- Engine can be unit-tested in Node and even reused for the overlay editor and
  future WASM mode.
- No inherited technical debt or missing-maintenance risk.
