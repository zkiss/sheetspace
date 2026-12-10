# Fixes log

- Removed the cell input-type dropdown and its keyboard shortcut. Cell edits infer dates and local datetimes; double-quoted strings stay text. The native picker follows recognized temporal values.
- Kept the cell editor open when React Strict Mode temporarily detaches its input ref. Actual removal still preserves the draft.
- Clarified the rapid-feedback guidance in `AGENTS.md`: use the smallest check that confirms the fix, check nearby behavior only when it could be affected, and defer broader testing until hardening.
