import { buildStudioDemoWorkbook } from '@application/core/studioDemo';
import type { ContentHistory } from '@application/core/contentHistory';
import type { Workbook } from '@workbook/core/model';
import type { LifecycleReceipt } from '@infrastructure/persistence/workbookApi';
import type { DemoWorkbookSubmission } from './workbookControllerTypes';

export function loadDemoWorkbook({ source, history, requireAuthority, submit, publishHistory, onLoaded }: {
  source: Workbook;
  history: ContentHistory;
  requireAuthority: boolean;
  submit: (candidate: Workbook, success: (before: Workbook, after: Workbook, receipt?: LifecycleReceipt) => void) => DemoWorkbookSubmission;
  publishHistory: () => void;
  onLoaded: () => void;
}): DemoWorkbookSubmission {
  const demo = buildStudioDemoWorkbook();
  const target = { ...demo, functions: source.functions };
  if (!history.canRecordSemantic(source, target, requireAuthority)) {
    const result = { ok: false, reason: 'sorting-history-too-large' } as const;
    return { completion: Promise.resolve(result) };
  }
  return submit(target, (before, after, receipt) => {
    history.recordSemantic(before, after, receipt?.transitionId);
    publishHistory();
    onLoaded();
  });
}
