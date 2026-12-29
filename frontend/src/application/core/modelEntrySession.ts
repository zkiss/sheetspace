import type { DataModel, SheetDocument, Workbook } from '@workbook/core/model';
import type { LocalRecordDelta } from './localRecordReplay';
import { changeEntryField, createModelEntryDraft, dismissEntryFeedback, leaveEntryField, prepareEntryValue, validateEntryDraft, type ModelEntryDraft } from './modelEntryDraft';

export type EntrySubmission = { rowId: string; values: Readonly<Record<string, string>> };
export type EntryConfirmation = { rowId: string; sheet?: SheetDocument; delta?: LocalRecordDelta };
export type EntrySessionState = { draft: ModelEntryDraft; pending: boolean; failure?: string; stale?: boolean };
type Session = EntrySessionState & { signature: string };

/** Session-only entry state; callers own persistence serialization and reconciliation. */
export class ModelEntrySessions {
  private readonly sessions = new Map<string, Session>();

  private signature(model: DataModel) {
    return JSON.stringify(model.columns.map(({ id, kind, type }) => [id, kind, type]).sort((a, b) => a[0]!.localeCompare(b[0]!)));
  }

  get(sheetId: string, model: DataModel): EntrySessionState {
    const signature = this.signature(model);
    let session = this.sessions.get(sheetId);
    if (session && (session.draft.modelId !== model.id || session.signature !== signature)) {
      if (session.pending || Object.values(session.draft.fields).some((field) => field.raw !== '')) {
        session.stale = true;
        session.failure = 'The model changed while this draft was unfinished.';
        return session;
      }
      session = undefined;
    }
    if (!session) {
      session = { draft: createModelEntryDraft(model), signature, pending: false };
      this.sessions.set(sheetId, session);
    }
    delete session.stale;
    return session;
  }

  remove(sheetId: string) { this.sessions.delete(sheetId); }

  hasUnfinished(sheetId: string) {
    const session = this.sessions.get(sheetId);
    return Boolean(session && (session.pending || Object.values(session.draft.fields).some((field) => field.raw !== '')));
  }

  protectsTransition(before: Workbook, after: Workbook, sheetId: string) {
    if (!this.hasUnfinished(sheetId)) return false;
    const previous = before.documents[sheetId];
    const next = after.documents[sheetId];
    if (!previous || !next || previous.modelId !== next.modelId) return true;
    if (JSON.stringify(previous.modelColumnBindings) !== JSON.stringify(next.modelColumnBindings)) return true;
    const oldModel = previous.modelId && before.dataModels?.[previous.modelId];
    const newModel = next.modelId && after.dataModels?.[next.modelId];
    return !oldModel || !newModel || this.signature(oldModel) !== this.signature(newModel);
  }

  change(sheetId: string, model: DataModel, propertyId: string, raw: string, workbook: Workbook) {
    const session = this.get(sheetId, model) as Session;
    if (!session.pending && !session.stale) session.draft = changeEntryField(session.draft, model, propertyId, raw, workbook, sheetId);
    return session;
  }

  leave(sheetId: string, model: DataModel, propertyId: string, workbook: Workbook) {
    const session = this.get(sheetId, model) as Session;
    if (!session.stale) session.draft = leaveEntryField(session.draft, model, propertyId, workbook, sheetId);
    return session;
  }

  dismiss(sheetId: string, model: DataModel, propertyId: string) {
    const session = this.get(sheetId, model) as Session;
    session.draft = dismissEntryFeedback(session.draft, propertyId);
    return session;
  }

  async submit(sheetId: string, model: DataModel, workbook: Workbook, createId: () => string,
    admit: (submission: EntrySubmission) => Promise<EntryConfirmation>,
  ): Promise<{ firstInvalid?: string; result?: EntryConfirmation }> {
    const session = this.get(sheetId, model) as Session;
    if (session.pending || session.stale) return {};
    const validation = validateEntryDraft(session.draft, model, workbook, sheetId);
    session.draft = validation.draft;
    if (validation.firstInvalid) return { firstInvalid: validation.firstInvalid };
    const submission = {
      rowId: createId(),
      values: Object.fromEntries(model.columns.filter((column) => column.kind === 'manual').map((column) => [column.id, prepareEntryValue(session.draft.fields[column.id]!.raw, column.type, workbook, sheetId)!])),
    };
    session.pending = true;
    delete session.failure;
    try {
      const result = await admit(submission);
      if (this.sessions.get(sheetId) === session) this.sessions.set(sheetId, { draft: createModelEntryDraft(model), signature: session.signature, pending: false });
      return { result };
    } catch (error) {
      session.failure = error instanceof Error ? error.message : 'Could not save record. Check the workbook before submitting again.';
      return {};
    } finally {
      session.pending = false;
    }
  }
}
