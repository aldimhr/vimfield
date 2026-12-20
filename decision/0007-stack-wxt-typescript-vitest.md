# ADR-0007: Stack — TypeScript, WXT, Vitest, Playwright

- Status: Accepted
- Date: 2026-12-17

## Context

The project needs a multi-entry MV3 build (content scripts in two worlds, popup,
options, service worker), type safety across engine/adapters/messages, fast unit
tests for the pure engine, and real-browser tests for adapter write-back. Chrome is
first; Firefox parity is a later milestone.

## Decision

- **Language:** TypeScript, strict.
- **Extension tooling:** [WXT](https://wxt.dev) (Vite-based). It handles MV3
  manifests, multiple entrypoints/worlds, Chrome + Firefox targets, and dev reload.
  Fallback if it causes friction: plain Vite/esbuild with hand-written manifests.
- **Package manager:** pnpm (or npm if simpler for the environment).
- **Unit tests:** Vitest for `src/engine` and pure text utilities; no DOM needed.
- **Browser tests:** Playwright with a persistent Chromium context loading the
  unpacked extension against a local lab page (`lab/index.html`).
- **Lint/format:** ESLint + Prettier (or Biome if it proves sufficient).
- **UI:** no framework for popup/options initially; plain TS + small DOM helpers
  keeps the bundle tiny. Revisit if options grow.

## Consequences

- WXT is an extra dependency but removes most manifest/build boilerplate and makes
  Firefox a build target rather than a rewrite.
- Engine tests run in milliseconds; adapter behaviour is gated on real Chromium.
