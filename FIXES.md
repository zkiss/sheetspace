# Fixes log

- Removed the cell input-type dropdown and its keyboard shortcut. Cell edits infer dates and local datetimes; double-quoted strings stay text. The native picker follows recognized temporal values.
- Kept the cell editor open when React Strict Mode temporarily detaches its input ref. Actual removal still preserves the draft.
- Clarified the rapid-feedback guidance in `AGENTS.md`: verify the reported behavior and defer broader testing and assurance until hardening.
