import type { GridMenuTarget } from './workspaceContracts';

const NATIVE_EDITOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
const NATIVE_BOUNDARY = '[data-workspace-native-content], [role="menu"]';
const CONTROL = 'button, a';
const SHEET_FRAME = '[data-workspace-sheet-frame]';

export function isSheetMenuTarget(target: EventTarget | null): boolean {
  return !!eventTargetElement(target)?.closest('.sheet-context-menu');
}

function cssAttributeString(value: string): string {
  return Array.from(value, (character) => {
    const codePoint = character.codePointAt(0)!;
    return codePoint <= 0x1f || codePoint === 0x7f || character === '"' || character === '\\'
      ? `\\${codePoint.toString(16)} `
      : character;
  }).join('');
}

/** DOM ownership, not React ancestry: a body portal is not sheet/background content. */
export function eventTargetElement(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
}

export function isNativeEditorTarget(target: EventTarget | null): boolean {
  return !!eventTargetElement(target)?.closest(NATIVE_EDITOR);
}

export function isNativeContentTarget(target: EventTarget | null): boolean {
  return isNativeEditorTarget(target) || !!eventTargetElement(target)?.closest(NATIVE_BOUNDARY);
}

export function isNativeControlTarget(target: EventTarget | null): boolean {
  return isNativeContentTarget(target) || !!eventTargetElement(target)?.closest(CONTROL);
}

export function isSheetTarget(target: EventTarget | null): boolean {
  return !!eventTargetElement(target)?.closest(SHEET_FRAME);
}

export function isBackgroundTarget(target: EventTarget | null, surface: HTMLElement): boolean {
  const element = eventTargetElement(target);
  return !!element && surface.contains(element) && !isNativeControlTarget(element) && !isSheetTarget(element);
}

export function isSheetContextTarget(target: EventTarget | null, frame: HTMLElement): boolean {
  const element = eventTargetElement(target);
  // Sheet-owned non-editing controls (notably the overview button) keep the
  // sheet menu. Native editors and declared UI boundaries take priority.
  return !!element && frame.contains(element) && element.closest(SHEET_FRAME) === frame && !isNativeContentTarget(element);
}

export function isOwnedPortalTarget(target: EventTarget | null, surface: HTMLElement): boolean {
  const element = eventTargetElement(target);
  if (!element || surface.contains(element)) return false;
  const editor = element.closest<HTMLElement>('[data-workspace-sheet-editor]');
  const sheetId = editor?.dataset.workspaceSheetEditor;
  return sheetId !== undefined
    && surface.querySelector<HTMLElement>(`${SHEET_FRAME}[data-sheet-id="${cssAttributeString(sheetId)}"]`) !== null;
}


export function gridMenuTarget(target: EventTarget | null): GridMenuTarget | undefined {
  const element = eventTargetElement(target)?.closest<HTMLElement>('[data-cell-key], [data-axis-selection-mode]');
  const axisId = element?.dataset.axisId;
  if (axisId && element?.dataset.axisSelectionMode === 'rows') return { kind: 'row', axisId };
  if (axisId && element?.dataset.axisSelectionMode === 'columns') return { kind: 'column', axisId };
  const rowId = element?.closest<HTMLElement>('[data-motion-row]')?.dataset.motionRow;
  const columnId = element?.dataset.motionColumn;
  if (rowId && columnId) return { kind: 'cell', rowId, columnId, selected: element?.getAttribute('aria-selected') === 'true' };
  return undefined;
}
