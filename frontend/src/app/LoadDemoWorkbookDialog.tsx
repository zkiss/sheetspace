import type { DemoWorkbookKind } from '@application/core/demoWorkbookKind';
import { useRef, useState, type KeyboardEvent } from 'react';
import { matchesShortcut } from '@shared/keyboard/keymap';
import type { DemoWorkbookSubmission, TransitionFailure } from '@application/react/workbookControllerTypes';

const failureMessages: Record<TransitionFailure['reason'], string> = {
  'pending-axis-creation': 'Wait for row or column creation to finish, then try again.',
  'pending-sheet-creation': 'Wait for sheet creation to finish, then try again.',
  'pending-model-transition': 'Finish any pending record edits or workbook changes, then try again.',
  'blocked-persistence-prerequisite': 'Close this dialog and retry earlier failed saves first.',
  'persistence-failed': 'The demo could not be confirmed. Your previous workbook is still shown. Retry failed saves from the command palette if available.',
  'sorting-history-too-large': 'This workbook is too large to replace in one undoable step.',
};

export function LoadDemoWorkbookDialog({ kind, load, onLoaded, onCancel }: {
  kind: DemoWorkbookKind;
  load: (onLoaded: () => void) => DemoWorkbookSubmission;
  onLoaded: () => void;
  onCancel: () => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLElement>(null);

  async function apply() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    dialog.current?.focus();
    try {
      const { completion } = load(onLoaded);
      const result = await completion;
      if (!result.ok) setError(failureMessages[result.reason]);
    } catch {
      setError('Could not load the demo workbook.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (matchesShortcut(event, 'cancel')) {
      event.preventDefault();
      event.stopPropagation();
      if (!submitting.current) onCancel();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      if (!submitting.current) {
        (document.activeElement === cancel.current ? confirm : cancel).current?.focus();
      }
    }
  }

  return <div className="dialog-backdrop" role="presentation">
    <section aria-describedby="load-demo-description" aria-labelledby="load-demo-title" aria-modal="true" ref={dialog}
      className="sheet-dialog" onKeyDown={onKeyDown} role="dialog" tabIndex={-1}>
      <h2 id="load-demo-title">{kind === 'studio' ? 'Load studio demo workbook?' : 'Load UK Self Assessment demo workbook?'}</h2>
      <div id="load-demo-description">
        This replaces all current sheets and data models. Your existing custom functions are kept, but references to replaced sheets may break.
        {kind === 'studio' ? ' The studio example adds a budget status function that stays in the library.' : ' The 2026/27 tax template starts with zero in every personal amount and includes official tax parameters.'}
        {' Undo restores the previous sheets and models during this session.'}
      </div>
      {busy ? <p role="status">Loading demo workbook…</p> : null}
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="dialog-actions">
        <button autoFocus className="button-secondary" disabled={busy} ref={cancel} type="button" onClick={onCancel}>Cancel</button>
        <button className="button-primary" disabled={busy} ref={confirm} type="button" onClick={() => void apply()}>Load demo workbook</button>
      </div>
    </section>
  </div>;
}
