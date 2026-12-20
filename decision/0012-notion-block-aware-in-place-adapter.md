# ADR-0012: Block-aware in-place Notion adapter

- Status: Accepted
- Date: 2026-12-19

## Context

Notion's editor is a block tree rendered as a controlled contenteditable:
every block has its own editable leaf under `[data-content-editable-root]`, a
page can be shown in `.notion-frame` or `.notion-peek-renderer`, focus usually
sits on the page root while the selection lives in a leaf, and React replaces
leaves after edits. Treating Notion as a plain Tier 2 contenteditable or as a
Tier 4 scratch-only host does not match its model; existing community
extensions (Vimtion / vim-notion) show a virtual-lines-over-blocks approach is
feasible but needs Notion-specific DOM primitives.

## Decision

- Add a dedicated `NotionAdapter` (`src/adapters/notion.ts`) implementing the
  existing `SurfaceAdapter` contract for Notion page surfaces on `notion.so`,
  `notion.site` and `notion.com` hosts:
  - Discover editable block leaves in the active `.notion-frame` /
    `.notion-peek-renderer` surface, excluding sidebar/dialog/comment/AI panels,
    deduping by `data-block-id`, and wrapping the leaves into a virtual
    multi-line buffer (a multiline leaf such as a code block keeps internal
    newlines).
  - Plan edits in `src/adapters/notion-model.ts` by aligning whole lines of the
    old and new text rather than trusting a character-level diff, so new lines
    become real sibling block creations, line deletions cut whole blocks and
    unchanged block identity/type is preserved.
  - Apply primitives through DOM Selection + `execCommand('insertText'/'delete')`
    after a short selection-settle wait, whole-block deletion via collapsed
    caret + native `execCommand('cut')` (with internal cut suppression so the OS
    clipboard is not overwritten), and block split via a synthetic Enter key
    event marked internal so it bypasses our own Vim key listener. Every edit is
    queued, serialized, and verified against the leaf DOM with rollback/re-render
    polling and retries.
  - Keep Insert mode native, reuse the shared `VimEngine`/`Session`/`Overlay` and
    register/dot-repeat/undo features, recover the logical cursor by
    `data-block-id` after leaf re-renders, and report diagnostics adapter
    `notion`. On global scratch (`Alt+Shift+E`) or `:e`, use clipboard scratch
    rather than rewriting a whole block tree.
  - Unknown Notion panels and read-only pages keep the scratch fallback hint;
    nested child blocks are outdented before cutting a parent when possible, and
    failure simply leaves the next key to resync from the live block model.
  - No new permissions (`storage`, `clipboardWrite`, `<all_urls>` unchanged), no
    network, no debugger; version remains 1.0.0.
- Tests use pure planner unit tests (`notion-model.test.ts`) and a routed
  `notion.so` fixture (`e2e/fixtures/fake-notion.html`,
  `e2e/phase9-notion.spec.ts`) modelling per-block leaves, async model/render
  commits, synthetic Enter block splitting, collapsed-caret cut deletion and
  leaf re-renders.

## Consequences

- Notion paragraphs/headings/lists/title blocks get direct in-place Vim
  motions, operators, text objects, visual modes, counts, insert entries and
  undo/redo while preserving Notion's native block editing for Insert mode.
- Depends on undocumented Notion DOM/event behavior and can break on Notion
  updates; diagnostics + scratch fallback remain. Known limits: cross-block
  edits that touch a multiline code leaf, rich mentions/formatting are not
  preserved by plain-text yanks, Notion's native undo stack is not delegated to
  for Vim commands (engine snapshots drive our reverse edits), and real
  logged-in Notion manual QA is still required.
