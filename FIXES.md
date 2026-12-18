# Fixes log

- Removed the cell input-type dropdown and its keyboard shortcut. Cell edits infer dates and local datetimes; double-quoted strings stay text. The native picker follows recognized temporal values.
- Kept the cell editor open when React Strict Mode temporarily detaches its input ref. Actual removal still preserves the draft.
- Clarified the rapid-feedback guidance in `AGENTS.md`: use the smallest check that confirms the fix, check nearby behavior only when it could be affected, and defer broader testing until hardening.
- Made the command palette show available actions at rest and include disabled matches when searching. The minimap is off on every load and toggles from the palette; Show all sheets replaces Reset workspace view and fits the initial view.
- Made grid context menus specific to their target and defaulted new sorts to one ascending rule for the clicked or active column.
- Added a live selectable formula result in the light cell editor and a clickable, highlighted date or datetime value in the editor.
- Removed the full cell editor’s separate date and time controls. Both editors open the picker by clicking the highlighted value.
- Kept the maximised sheet in front throughout entry and restore, then returned it to its saved stacking position.
- Kept moved rows and columns above displaced neighbours during the drop animation in either direction.
- Animated rows into their new order after the sorting dialog closes.
- Enabled sheet context menus in maximised view without enabling canvas gestures.
- Used the same foreground stacking for row and column move commands as for drag-and-drop.
- The row or column header’s Delete action removes the selected set in one undoable change when you right-click inside that selection. Outside it, Delete removes only the clicked row or column. Model sheets still require deleting one row or column at a time.
