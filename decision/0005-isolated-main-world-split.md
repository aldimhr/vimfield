# ADR-0005: Split responsibilities between the isolated world and a MAIN-world bridge

- Status: Accepted
- Date: 2026-12-17

## Context

Chrome MV3 content scripts run in an isolated JS world: they share the DOM but not
page JS objects. Several required operations need page-world access: React's value
tracker on controlled inputs, editor instances (Monaco, CodeMirror, Slate, Lexical),
and preventing sites from cancelling `Esc` or stealing focus. MAIN-world code has no
`chrome.*` APIs, runs under the page CSP, and is visible to the page.

## Decision

- All privileged state, settings, key interpretation and DOM work live in the
  **isolated world** content script.
- A small **MAIN-world** script handles only page-world operations, invoked through a
  namespaced `CustomEvent` bridge (`vi-binding-ext:*` on `document`), with explicit
  request/response messages and strict validation of every payload.
- No general `window.postMessage` relay to the service worker. The service worker
  holds no editor logic.
- MAIN-world helpers capture pristine built-in references before page code can patch
  them, and never make policy decisions (the isolated side re-checks everything).

## Consequences

- React-controlled inputs and framework editors can be driven reliably.
- Two scripts to build and test; a documented message surface to keep small.
- A hostile page can see the bridge, so nothing sensitive crosses it.
