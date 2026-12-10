# Fixes log

## Protocol

- Address only requested feedback and record each cohesive fix here.
- Commit changes after each fixing turn.
- Automated test updates and execution may be deferred during rapid feedback.
- Perform rendered design review for user-visible changes.
- On request, harden the complete Deliverable with tests, reviews, and quality gates.
- Remove this temporary log before any eventual merge.

## Fixes

- Removed the cell input-type dropdown and its keyboard shortcut. Cell edits infer dates and local datetimes; double-quoted strings stay text. The native picker follows recognized temporal values.
- Kept the cell editor open when React Strict Mode temporarily detaches its input ref. Actual removal still preserves the draft.
