# Decision log

Architecture Decision Records for vi-binding-ext. Format: see ADR-0001.

| ADR | Decision | Status |
|---|---|---|
| [0001](./0001-record-architecture-decisions.md) | Record decisions as ADRs in `decision/` | Accepted |
| [0002](./0002-hybrid-text-model-engine.md) | Own text model + native write-back; WASM mode optional later; no debugger | Accepted |
| [0003](./0003-build-own-engine-typescript.md) | Build from scratch in TypeScript; do not fork Input Vim | Accepted |
| [0004](./0004-tiered-adapters-with-overlay-fallback.md) | Tiered adapters T1–T4 with `:e` overlay fallback | Accepted |
| [0005](./0005-isolated-main-world-split.md) | Isolated world owns logic; narrow MAIN-world bridge | Accepted |
| [0006](./0006-native-insert-mode-and-key-policy.md) | Native Insert mode; capture-phase Normal mode; layered Escape | Accepted |
| [0007](./0007-stack-wxt-typescript-vitest.md) | TypeScript + WXT + Vitest + Playwright | Accepted |
| [0008](./0008-no-debugger-api.md) | No `chrome.debugger` / CDP trusted input | Accepted |
| [0009](./0009-scope-chrome-first-google-docs-out.md) | Chrome MV3 first; Firefox Phase 6; Google Docs out of v1 in-place | Accepted (Docs in-place superseded by 0011) |
| [0010](./0010-universal-scratch-fallback.md) | Universal scratch editor + copy/paste-back fallback for Docs/Word Online/canvas editors | Accepted |
| [0011](./0011-google-docs-in-place-canvas-driver.md) | In-place Google Docs canvas driver via hidden event-target iframe synthetic events | Accepted |
| [0012](./0012-notion-block-aware-in-place-adapter.md) | Block-aware in-place Notion adapter over virtual lines, controlled leaves and native cut/split primitives | Accepted |
