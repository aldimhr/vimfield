# ADR-0006: Native Insert mode, capture-phase Normal mode, layered Escape

- Status: Accepted
- Date: 2026-12-17

## Context

Insert-mode typing must keep browser features: IME composition, autocorrect,
spellcheck, native undo, autocomplete, password managers, site input handlers.
Intercepting everything and synthesizing text breaks all of that. Conversely,
Normal mode must see keys before the site's shortcuts (chat send, search hotkeys)
and must not leak `j`/`k`/`d` into the page.

## Decision

- **Insert mode:** pass keys through untouched. Intercept only `Esc` (exit to
  Normal) and opt-in helpers (Tab width, Enter indent, bracket matching).
- **Normal / Visual modes:** listen on `document` in the **capture** phase for
  `keydown`; claim bound keys with `preventDefault()` + `stopImmediatePropagation()`.
  Ignore events when `isComposing` or `keyCode === 229`. Use `event.code` for
  positional keys and `event.key` for literal characters.
- **Escape layers:** close cmdline/search → cancel pending operator/count → leave
  Visual/Insert → no-op in Normal. Never blur the field.
- **Leaving a field:** `:q` / `:q!` / `:wq` restores native editing until refocus.
- **Alternate exit keys:** `Ctrl+[` and a configurable key for sites/OSes where
  `Esc` is consumed.
- **Focus steal:** if `Esc` causes the field to blur on sites with native
  autocomplete, detect and refocus.
- **IME guard:** in normal/visual modes, prevent keys from reaching an active IME
  (non-editable normal-mode surface where required by the adapter); never mutate
  the DOM during a composition.
- **Tab / Enter in Normal mode** pass through to the browser (field navigation, submit).

## Consequences

- Insert mode behaves exactly like the site expects.
- Normal mode is fully isolated from page shortcuts, at the cost of a capture-phase
  listener per frame and occasional need for per-site rules.
- Users who press `Esc` expecting to dismiss a site dialog while in Normal mode
  won't — that is the deliberate `:q` trade-off.
