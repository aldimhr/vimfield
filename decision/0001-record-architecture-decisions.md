# ADR-0001: Record project decisions as ADRs

- Status: Accepted
- Date: 2026-12-17

## Context

The project makes several hard, load-bearing choices (engine model, scope of "all
inputs", world isolation, permissions). Future contributors need to know why, not
just what.

## Decision

Keep short Architecture Decision Records in `decision/`, numbered monotonically,
one file per decision, each with Status / Context / Decision / Consequences.
Supersede rather than rewrite accepted ADRs.

## Consequences

- Every significant technical choice points to an ADR from SPEC.md.
- Old reasoning stays inspectable when decisions change.
