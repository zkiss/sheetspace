import { matchesShortcut, shortcutLabel } from '@shared/keyboard/keymap';
import { referenceIdentityColor, type FormulaReferenceIdentity } from '@workbook/core/referenceIdentity';
import { useCallback, useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type Ref, type RefObject, type MouseEvent } from 'react';
import { applyFormulaCompletion, analyzeFormulaEditor, formatFormula, formulaCompletions, formulaReferenceHover, indentFormulaSelection, outdentFormulaSelection, type FormulaEditorSelection } from '@application/core/formulaEditorLogic';
import type { FormulaScalarValue } from '@calculation/formulaValue';
import type { FormulaReferenceResolver } from '@workbook/formula/reference';
import { RawFormulaInput } from '@workbook/formula/RawFormulaInput';
import { formulaEditorCaret } from './formulaEditorCaret';
import { FormulaEditorPopover } from './FormulaEditorPopover';
import './FormulaEditorPanel.css';
import type { FormulaInspectionReference } from '@workbook/formula/formulaInspectionContracts';
import { referenceTextTokens } from '@application/core/referenceTextTokens';
import { classifyTemporalInput } from '@workbook/core/temporal';
import { temporalPickerChange, temporalPickerProjection } from '@application/core/temporalPicker';
import { formulaCallContext } from '@application/core/formulaCallContext';
import { lookupFunctionHelp, type FunctionHelp, type HelpParameter } from '@calculation/formulaHelp';
import type { CustomFunction } from '@workbook/core/model';

/** The single rich formula surface used by workspace and model editing. */
export function FormulaEditorPanel({ ariaLabel, autoFocus = false, disabled = false, readOnly = false, readOnlyText = false, initialView, modelOnly = false, raw, referenceValues, resolver, sheetNames, propertyNames = [], customFunctions, parameters, onApply, onCancel, onEscape, onFocusLeave, onRawChange, onViewChange, cellMode, onToggleMode, onCommitAndNavigate, inputRef, panelRef, sheetId, inspectionReferences, referenceColors, onReferenceHover, onReferenceModifierHover, onReferenceNavigate, onReferenceElementHover, validationMessage, formulaPreview }: {
  ariaLabel: string; autoFocus?: boolean; disabled?: boolean; initialView?: FormulaEditorSelection & { scrollTop?: number }; modelOnly?: boolean; raw: string;
  readOnly?: boolean;
  readOnlyText?: boolean;
  validationMessage?: string;
  formulaPreview?: string;
  onReferenceElementHover?: (reference: FormulaInspectionReference | undefined, element?: HTMLElement) => void;
  referenceValues?: (identity: FormulaReferenceIdentity) => FormulaScalarValue | readonly FormulaScalarValue[] | undefined;
  resolver: FormulaReferenceResolver; sheetNames: readonly string[]; propertyNames?: readonly string[]; onApply: () => void; onCancel: () => void; onRawChange: (raw: string) => void;
  parameters?: readonly string[];
  customFunctions?: readonly CustomFunction[];
  onEscape?: () => void;
  onFocusLeave?: (view: FormulaEditorSelection & { scrollTop: number }, destination: EventTarget | null) => void;
  onViewChange?: (view: FormulaEditorSelection & { scrollTop: number }) => void;
  cellMode?: 'light' | 'heavy';
  onToggleMode?: () => void;
  onCommitAndNavigate?: (request: { key: 'Enter' | 'Tab'; shift?: boolean }) => void;
  inputRef?: Ref<HTMLTextAreaElement>;
  panelRef?: RefObject<HTMLElement | null>;
  sheetId?: string;
  inspectionReferences?: readonly FormulaInspectionReference[];
  referenceColors?: ReadonlyMap<number, string>;
  onReferenceHover?: (span: { start: number; end: number } | null) => void;
  onReferenceModifierHover?: (span: { start: number; end: number } | null) => void;
  onReferenceNavigate?: (reference: FormulaInspectionReference) => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const highlight = useRef<HTMLPreElement>(null);
  const attachInput = useCallback((element: HTMLTextAreaElement | null) => {
    (input as { current: HTMLTextAreaElement | null }).current = element;
    if (typeof inputRef === 'function') inputRef(element);
    else if (inputRef) (inputRef as { current: HTMLTextAreaElement | null }).current = element;
  }, [inputRef]);
  const [completionRequest, setCompletionRequest] = useState<{ selection: FormulaEditorSelection; automatic: boolean } | null>(null);
  const [completionIndex, setCompletionIndex] = useState(0);
  const [completionChosen, setCompletionChosen] = useState(false);
  const [caret, setCaret] = useState(initialView?.start ?? raw.length);
  const [helpDismissed, setHelpDismissed] = useState(false);
  const [focused, setFocused] = useState(autoFocus);
  const [hoveredReference, setHoveredReference] = useState<{ index: number; element: HTMLElement }>();
  const [referenceModifier, setReferenceModifier] = useState(false);
  const [referenceFeedback, setReferenceFeedback] = useState('');
  const completionsId = useId();
  const validationId = useId();
  const helpId = useId();
  const temporal = cellMode && classifyTemporalInput(raw);
  const pickerKind = temporal && temporal.kind === 'valid' ? temporal.value.kind : undefined;
  const picker = pickerKind ? temporalPickerProjection(raw, pickerKind) : undefined;
  const temporalText = useRef<HTMLSpanElement>(null);
  const pickerInput = useRef<HTMLInputElement>(null);
  const openTemporalPicker = (event: MouseEvent<HTMLTextAreaElement>) => {
    const control = pickerInput.current;
    if (!control || control.disabled || !containsPoint(temporalText.current, event)) return;
    try {
      if (control.showPicker) { control.showPicker(); return; }
    } catch {
      // The text editor remains available when native pickers are unsupported.
    }
  };
  const completionsList = useRef<HTMLUListElement>(null);
  const helpPopover = useRef<HTMLDivElement | null>(null);
  const openingView = useRef(initialView);
  const openingRawLength = useRef(raw.length);
  const selection = () => ({ start: input.current?.selectionStart ?? raw.length, end: input.current?.selectionEnd ?? raw.length });
  const analysis = useMemo(() => readOnlyText ? {
    result: { kind: 'not-formula' as const, raw }, tokens: referenceTextTokens(raw, inspectionReferences ?? []),
    references: [], referenceIdentities: [], diagnostics: [],
  } : analyzeFormulaEditor(raw, resolver, parameters), [raw, resolver, readOnlyText, inspectionReferences, parameters]);
  const formattingAvailable = formatFormula(raw, { start: 0, end: 0 }).available;
  useLayoutEffect(() => {
    if (!autoFocus || !input.current) return;
    input.current.focus({ preventScroll: true });
    const view = openingView.current ?? { start: openingRawLength.current, end: openingRawLength.current, scrollTop: 0 };
    input.current.setSelectionRange(view.start, view.end);
    input.current.scrollTop = view.scrollTop ?? 0;
  }, [autoFocus]);
  useLayoutEffect(() => {
    const element = input.current;
    if (!readOnly || !element) return;
    // Native readonly textareas suppress caret navigation in some browsers.
    // Keep native selection behavior and reject mutations at the input boundary.
    const preventEdit = (event: Event) => event.preventDefault();
    const restoreValue = () => {
      if (element.value === raw) return;
      const start = Math.min(element.selectionStart, raw.length);
      const end = Math.min(element.selectionEnd, raw.length);
      element.value = raw;
      element.setSelectionRange(start, end);
    };
    element.addEventListener('beforeinput', preventEdit);
    element.addEventListener('input', restoreValue);
    return () => { element.removeEventListener('beforeinput', preventEdit); element.removeEventListener('input', restoreValue); };
  }, [readOnly, raw]);
  const completions = !disabled && !readOnly && !readOnlyText && completionRequest
    ? formulaCompletions(raw, completionRequest.selection, { sheetNames, propertyNames, propertyNamesForSheet: (qualifier) => {
      const sheetId = resolver.sheetByQualifier(qualifier);
      return sheetId ? resolver.namedColumnNames?.(sheetId) ?? [] : [];
    }, customFunctions, automatic: completionRequest.automatic }) : [];
  const completionOpen = completions.length > 0;
  const call = focused && !disabled && !readOnly && !readOnlyText ? formulaCallContext(raw, caret, customFunctions) : undefined;
  const selectedCompletion = completionChosen ? completions[completionIndex] : undefined;
  const suggestionHelp = selectedCompletion?.kind === 'function' ? lookupFunctionHelp(selectedCompletion.label, customFunctions) : undefined;
  const help = completionOpen ? suggestionHelp : !helpDismissed ? call?.help : undefined;
  const setEditor = (next: { raw: string; selection: FormulaEditorSelection }) => { setCompletionRequest(null); onRawChange(next.raw); setCaret(next.selection.start); requestAnimationFrame(() => input.current?.setSelectionRange(next.selection.start, next.selection.end)); };
  useEffect(() => {
    const list = completionsList.current;
    const option = list?.children[completionIndex];
    if (!list || !option) return;
    const bounds = list.getBoundingClientRect();
    const item = option.getBoundingClientRect();
    if (item.top < bounds.top) list.scrollTop -= bounds.top - item.top;
    else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
  }, [completionIndex]);
  const acceptCompletion = (index = completionIndex) => {
    const completion = completions[index]; if (!completion) return;
    const next = applyFormulaCompletion(raw, completion); onRawChange(next); setCompletionRequest(null);
    requestAnimationFrame(() => {
      let position = completion.replacement.start + completion.insertText.length;
      if (completion.kind === 'sheet') {
        const separator = next.slice(position).match(/^\s*!\s*\$?/);
        if (separator) position += separator[0].length;
        else {
          const suffix = next.slice(position).match(/^\s*\$?/);
          position += suffix?.[0].length ?? 0;
        }
      }
      input.current?.setSelectionRange(position, position);
      setCaret(position);
      if (completion.kind === 'sheet') {
        setCompletionIndex(0); setCompletionChosen(false);
        setCompletionRequest({ selection: { start: position, end: position }, automatic: true });
      }
    });
  };
  function updateRaw(value: string) {
    if (readOnly) return;
    setReferenceFeedback('');
    const currentSelection = selection();
    setCaret(currentSelection.start);
    setHelpDismissed(false);
    const typedNameCharacter = /[A-Za-z0-9_@!'.]/.test(value[currentSelection.start - 1] ?? '');
    const editingPrefix = value.length === raw.length + 1 || (completionRequest && value.length < raw.length);
    setCompletionRequest(typedNameCharacter && editingPrefix ? { selection: currentSelection, automatic: true } : null);
    setCompletionIndex(0);
    setCompletionChosen(false);
    setHoveredReference(undefined);
    onRawChange(value);
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    setReferenceModifier(event.ctrlKey || event.metaKey);
    if (event.nativeEvent.isComposing) return;
    const scrollHelpDown = matchesShortcut(event, 'editor-help-scroll-down');
    const scrollHelpUp = matchesShortcut(event, 'editor-help-scroll-up');
    if (help && helpPopover.current && (scrollHelpDown || scrollHelpUp)) {
      event.preventDefault(); event.stopPropagation();
      helpPopover.current.scrollTop += (scrollHelpDown ? 1 : -1) * Math.max(40, helpPopover.current.clientHeight * 0.8);
      return;
    }
    if (matchesShortcut(event, 'reference-navigate') && onReferenceNavigate) {
      event.preventDefault(); event.stopPropagation();
      const caret = event.currentTarget.selectionStart;
      const reference = inspectionReferences?.find((item) => caret >= item.displaySpan.start && caret <= item.displaySpan.end);
      if (reference?.navigable) { setReferenceFeedback(''); onReferenceHover?.(null); reportView(); onReferenceNavigate(reference); }
      else if (reference) setReferenceFeedback(`Cannot navigate: ${reference.text} has a broken target.`);
      return;
    }
    if (matchesShortcut(event, 'toggle-editor-mode') && onToggleMode) {
      event.preventDefault(); event.stopPropagation();
      setCompletionRequest(null); setHoveredReference(undefined); reportView(); onToggleMode(); return;
    }
    const navigation = matchesShortcut(event, 'editor-commit-down') ? { key: 'Enter' as const, shift: false }
      : matchesShortcut(event, 'editor-commit-next') ? { key: 'Tab' as const, shift: false }
        : matchesShortcut(event, 'editor-commit-previous') ? { key: 'Tab' as const, shift: true } : undefined;
    if (readOnly) {
      event.stopPropagation();
      if (matchesShortcut(event, 'editor-close') || matchesShortcut(event, 'editor-cancel') || matchesShortcut(event, 'editor-apply')) {
        event.preventDefault(); event.stopPropagation(); onCancel();
      } else if (cellMode === 'light' && onCommitAndNavigate && navigation) {
        event.preventDefault(); event.stopPropagation(); onCommitAndNavigate(navigation);
      } else if (event.key === 'Enter' || matchesShortcut(event, 'editor-complete')) {
        event.preventDefault(); event.stopPropagation();
      }
      return;
    }
    if (!disabled && !readOnlyText && matchesShortcut(event, 'editor-function-help') && call) {
      event.preventDefault(); event.stopPropagation(); setCompletionRequest(null); setHelpDismissed(false); return;
    }
    if (matchesShortcut(event, 'editor-apply')) { event.preventDefault(); event.stopPropagation(); onApply(); return; }
    if (matchesShortcut(event, 'editor-cancel')) { event.preventDefault(); event.stopPropagation(); onCancel(); return; }
    if (matchesShortcut(event, 'editor-complete')) {
      event.preventDefault(); event.stopPropagation();
      setCompletionRequest({ selection: selection(), automatic: false });
      setCompletionIndex(0); setCompletionChosen(false); return;
    }
    if (completionOpen && completionChosen && matchesShortcut(event, 'completion-accept')) { event.preventDefault(); event.stopPropagation(); acceptCompletion(); return; }
    if (cellMode === 'light' && onCommitAndNavigate && navigation) {
      event.preventDefault(); event.stopPropagation();
      onCommitAndNavigate(navigation); return;
    }
    const nextCompletion = matchesShortcut(event, 'completion-next');
    const previousCompletion = matchesShortcut(event, 'completion-previous');
    if (completionOpen && (nextCompletion || previousCompletion)) {
      event.preventDefault(); event.stopPropagation();
      setCompletionIndex((index) => completionChosen
        ? Math.max(0, Math.min(index + (nextCompletion ? 1 : -1), completions.length - 1))
        : nextCompletion ? 0 : completions.length - 1);
      setCompletionChosen(true); return;
    }
    if (completionOpen && matchesShortcut(event, 'completion-dismiss')) {
      event.preventDefault(); event.stopPropagation();
      setHoveredReference(undefined);
      setCompletionRequest(null);
      return;
    }
    if (!completionOpen && help && matchesShortcut(event, 'completion-dismiss')) {
      event.preventDefault(); event.stopPropagation(); setHelpDismissed(true); return;
    }
    if (onEscape && matchesShortcut(event, 'editor-close')) {
      event.preventDefault(); event.stopPropagation(); onEscape(); return;
    }
    if (cellMode === 'light' && matchesShortcut(event, 'editor-close')) {
      event.preventDefault(); event.stopPropagation(); onCancel(); return;
    }
    if (matchesShortcut(event, 'completion-dismiss')) {
      event.preventDefault(); event.stopPropagation(); setHoveredReference(undefined); setCompletionRequest(null); return;
    }
    if (event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); setEditor(event.shiftKey ? outdentFormulaSelection(raw, selection()) : indentFormulaSelection(raw, selection())); return; }
    if (['Enter', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) setCompletionRequest(null);
    if (event.key === 'Enter') event.stopPropagation();
  }
  const reportView = () => {
    if (!input.current) return;
    setCaret(input.current.selectionStart);
    if (highlight.current) { highlight.current.scrollTop = input.current.scrollTop; highlight.current.scrollLeft = input.current.scrollLeft; }
    onViewChange?.({ start: input.current.selectionStart, end: input.current.selectionEnd, scrollTop: input.current.scrollTop });
  };
  function tokenAt(event: MouseEvent<HTMLTextAreaElement>) {
    return [...(highlight.current?.querySelectorAll<HTMLElement>('[data-reference-index]') ?? [])].find((element) => containsPoint(element, event));
  }
  function inspectionAt(index: number) {
    if (readOnlyText) return inspectionReferences?.[index];
    const span = analysis.references[index]?.sourceSpan;
    return inspectionReferences?.find((reference) => reference.displaySpan.start === span?.start && reference.displaySpan.end === span?.end);
  }
  function hoverReference(event: MouseEvent<HTMLTextAreaElement>) {
    const token = tokenAt(event);
    setReferenceModifier(event.ctrlKey || event.metaKey);
    onReferenceHover?.(token ? inspectionAt(Number(token.dataset.referenceIndex))?.sourceSpan ?? null : null);
    onReferenceElementHover?.(token ? inspectionAt(Number(token.dataset.referenceIndex)) : undefined, token);
    setHoveredReference((current) => token
      ? current?.element === token ? current : { index: Number(token.dataset.referenceIndex), element: token }
      : undefined);
  }
  useEffect(() => () => onReferenceElementHover?.(undefined), [onReferenceElementHover]);
  const hoveredInspection = hoveredReference ? inspectionAt(hoveredReference.index) : undefined;
  const modifierReference = referenceModifier && hoveredInspection?.navigable ? hoveredInspection : undefined;
  const modifierReferenceStart = modifierReference?.sourceSpan.start;
  const modifierReferenceEnd = modifierReference?.sourceSpan.end;
  useEffect(() => {
    onReferenceModifierHover?.(modifierReferenceStart !== undefined && modifierReferenceEnd !== undefined
      ? { start: modifierReferenceStart, end: modifierReferenceEnd } : null);
    return () => onReferenceModifierHover?.(null);
  }, [onReferenceModifierHover, modifierReferenceStart, modifierReferenceEnd]);
  return <section aria-label={`${ariaLabel} editor`} className={`formula-editor-panel${cellMode ? ` sheet-grid-cell-formula-editor sheet-grid-cell-formula-editor-${cellMode}` : ''}`} onKeyDown={(event) => {
    if (!completionOpen || !matchesShortcut(event, 'completion-dismiss')) return;
    event.preventDefault(); event.stopPropagation(); setHoveredReference(undefined); setCompletionRequest(null);
  }}
    data-editor-mode={cellMode ?? 'heavy'} data-workspace-sheet-editor={sheetId} data-workspace-navigation ref={panelRef} onBlur={(event) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setCompletionRequest(null);
    setFocused(false);
    setHoveredReference(undefined);
    onReferenceHover?.(null);
    onReferenceElementHover?.(undefined);
    if (input.current) onFocusLeave?.({ start: input.current.selectionStart, end: input.current.selectionEnd, scrollTop: input.current.scrollTop }, event.relatedTarget);
  }} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
    {!cellMode ? <div className="formula-editor-heading"><strong>Formula editor</strong><span>{shortcutLabel('editor-apply')} applies · {shortcutLabel('editor-cancel')} cancels</span></div> : null}
    <div className="formula-editor-input-wrap">
      <pre aria-hidden="true" className="formula-editor-highlight" ref={highlight}>{pickerKind
        ? <span className="formula-editor-temporal-value" ref={temporalText}>{raw}</span>
        : analysis.tokens.map((token) => {
        const referenceIndex = readOnlyText
          ? (inspectionReferences ?? []).findIndex((reference) => reference.displaySpan.start === token.sourceSpan.start && reference.displaySpan.end === token.sourceSpan.end)
          : analysis.references.findIndex((reference) => reference.sourceSpan.start === token.sourceSpan.start && reference.sourceSpan.end === token.sourceSpan.end);
        const inspected = inspectionAt(referenceIndex);
        const referenceColour = (inspected && referenceColors?.get(inspected.sourceSpan.start)) ?? referenceIdentityColor(analysis.referenceIdentities[referenceIndex]);
        return <span className={`formula-syntax-token formula-syntax-token-${token.kind}${inspected ? ' formula-editor-inspected-reference' : ''}`} data-reference-index={referenceIndex >= 0 ? referenceIndex : undefined}
          key={`${token.sourceSpan.start}-${token.sourceSpan.end}`} style={referenceColour ? { color: referenceColour } : undefined}>{raw.slice(token.sourceSpan.start, token.sourceSpan.end)}</span>;
      })}{'\u200b'}</pre>
    <RawFormulaInput aria-label={ariaLabel} aria-autocomplete="list" aria-controls={completionOpen ? completionsId : undefined}
      aria-invalid={validationMessage ? true : undefined} aria-describedby={[validationMessage ? validationId : '', help ? helpId : ''].filter(Boolean).join(' ') || undefined}
      aria-activedescendant={completionOpen && completionChosen ? `${completionsId}-${completionIndex}` : undefined}
      className={`formula-editor-input${cellMode ? ' sheet-grid-cell-editor' : ''}`} data-workspace-sheet-editor={sheetId}
      disabled={disabled} aria-readonly={readOnly} onFocus={() => { setFocused(true); reportView(); }} onKeyDown={onKeyDown} onKeyUp={(event) => { setReferenceModifier(event.ctrlKey || event.metaKey); reportView(); }} onScroll={reportView} onMouseMove={hoverReference} onMouseLeave={() => { setHoveredReference(undefined); onReferenceHover?.(null); onReferenceElementHover?.(undefined); }} style={{ cursor: modifierReference || (pickerKind && !disabled && !readOnly) ? 'pointer' : undefined }} onClick={openTemporalPicker}
      onPaste={(event) => { if (readOnly) { event.preventDefault(); event.stopPropagation(); } }}
      onCut={(event) => { if (readOnly) { event.preventDefault(); event.stopPropagation(); } }}
      onDrop={(event) => { if (readOnly) { event.preventDefault(); event.stopPropagation(); } }}
      onMouseDown={(event) => {
        if ((!event.ctrlKey && !event.metaKey) || !onReferenceNavigate) return;
        const token = tokenAt(event);
        const reference = token && inspectionAt(Number(token.dataset.referenceIndex));
        if (reference) {
          event.preventDefault();
          if (reference.navigable) { setReferenceFeedback(''); onReferenceHover?.(null); reportView(); onReferenceNavigate(reference); }
          else setReferenceFeedback(`Cannot navigate: ${reference.text} has a broken target.`);
        } else if (token?.textContent?.includes('#REF!')) {
          event.preventDefault();
          setReferenceFeedback(`Cannot navigate: ${token.textContent} has a broken target.`);
        }
      }}
      onSelect={() => {
        const current = selection();
        if (completionRequest && (current.start !== completionRequest.selection.start || current.end !== completionRequest.selection.end)) setCompletionRequest(null);
        reportView();
      }} onValueChange={updateRaw} ref={attachInput} spellCheck={false} value={raw} />
    </div>
    {cellMode && raw.startsWith('=') && formulaPreview !== undefined
      ? <label className="cell-formula-preview"><span>Value</span><textarea readOnly rows={1} value={formulaPreview} placeholder="Blank"
        onKeyDown={(event) => {
          if (matchesShortcut(event, 'editor-close')) { event.preventDefault(); input.current?.focus(); }
          if (event.key !== 'Tab') event.stopPropagation();
        }} /></label> : null}
    {pickerKind && picker && cellMode === 'light' ? <input ref={pickerInput} className="cell-temporal-backing" aria-hidden="true" tabIndex={-1} aria-label={pickerKind === 'date' ? 'Choose date' : 'Choose date and time'} type={pickerKind === 'date' ? 'date' : 'datetime-local'} disabled={disabled || readOnly} value={picker.value} step="any" onChange={(event) => {
      const next = temporalPickerChange(event.target.value, pickerKind);
      if (next !== undefined && !readOnly) onRawChange(next);
    }} /> : null}
    {pickerKind && picker && cellMode !== 'light' ? <div className="cell-temporal-picker">
      <label>Choose {pickerKind === 'date' ? 'date' : 'date and time'}
        <input ref={pickerInput} aria-label={pickerKind === 'date' ? 'Choose date' : 'Choose date and time'} type={pickerKind === 'date' ? 'date' : 'datetime-local'}
          disabled={disabled || readOnly} value={picker.value} step="any"
          onKeyDown={(event) => event.stopPropagation()}
          onChange={(event) => {
            const next = temporalPickerChange(event.target.value, pickerKind);
            if (next !== undefined && !readOnly) onRawChange(next);
          }} />
      </label>
      <button type="button" disabled={disabled || readOnly} onClick={() => { input.current?.focus(); onRawChange(''); }}>Clear value</button>
      {picker.exactText ? <span>Exact value is in the text above.</span> : null}
    </div> : null}
    {validationMessage ? <div className="cell-input-validation" id={validationId} role="alert">{validationMessage}</div> : null}
    {referenceFeedback ? <span role="status">{referenceFeedback}</span> : null}
    {!onReferenceNavigate && hoveredReference && analysis.references[hoveredReference.index] ? <FormulaEditorPopover anchor={() => hoveredReference.element.getBoundingClientRect()} className="formula-editor-hover-popover">
      <ReferenceHover modelOnly={modelOnly} reference={analysis.references[hoveredReference.index]} resolver={resolver} values={referenceValues} />
    </FormulaEditorPopover> : null}
    {completionOpen ? <FormulaEditorPopover scrollRef={helpPopover} anchor={() => input.current ? { ...formulaEditorCaret(input.current), top: input.current.getBoundingClientRect().top, bottom: input.current.getBoundingClientRect().bottom } : undefined} className="formula-editor-completion-popover">
      {help ? <HelpScrollHint /> : null}
      <ul aria-label="Formula completions" className="formula-editor-completions" id={completionsId} ref={completionsList} role="listbox">{completions.map((completion, index) => <li aria-selected={completionChosen && index === completionIndex} id={`${completionsId}-${index}`} key={`${completion.kind}-${completion.label}`} onMouseEnter={() => { setCompletionIndex(index); setCompletionChosen(true); }} onMouseDown={(event) => { event.preventDefault(); acceptCompletion(index); }} role="option">{completion.label}</li>)}</ul>
      {help ? <FunctionHelpView id={helpId} help={help} /> : null}
      <div className="formula-editor-completion-hint">{shortcutLabel('completion-previous')} / {shortcutLabel('completion-next')} select · {shortcutLabel('completion-accept')} accepts selection · {shortcutLabel('completion-dismiss')} dismisses</div>
    </FormulaEditorPopover> : null}
    {!completionOpen && help ? <FormulaEditorPopover scrollRef={helpPopover} anchor={() => input.current ? { ...formulaEditorCaret(input.current), top: input.current.getBoundingClientRect().top, bottom: input.current.getBoundingClientRect().bottom } : undefined} className="formula-editor-help-popover">
      <HelpScrollHint />
      <FunctionHelpView id={helpId} help={help} active={call?.parameter} />
    </FormulaEditorPopover> : null}
    {!cellMode && analysis.diagnostics.length > 0 ? <ul className="formula-editor-diagnostics" role="status">{analysis.diagnostics.map((diagnostic, index) => <li key={`${diagnostic.sourceSpan.start}-${index}`}>{diagnostic.code} at {diagnostic.sourceSpan.start + 1}–{diagnostic.sourceSpan.end}</li>)}</ul> : null}
    {cellMode !== 'light' ? <div className="formula-editor-actions" onMouseDown={(event) => event.preventDefault()}>
      {!readOnly ? <button disabled={disabled || !formattingAvailable} onClick={() => { const result = formatFormula(raw, selection()); if (result.available) setEditor(result); }} type="button">Format</button> : null}
      <button aria-label={readOnly ? 'Close formula' : 'Cancel formula'} disabled={disabled} onClick={onCancel} title={readOnly ? `Close (${shortcutLabel('editor-close')} / ${shortcutLabel('editor-cancel')} / ${shortcutLabel('editor-apply')})` : `Cancel (${shortcutLabel('editor-cancel')})`} type="button">{readOnly ? 'Close' : 'Cancel'}</button>
      {!readOnly ? <button disabled={disabled} onClick={onApply} title={`Apply (${shortcutLabel('editor-apply')})`} type="button">Apply</button> : null}
    </div> : null}
  </section>;
}

function HelpScrollHint() {
  return <div className="formula-editor-scroll-hint">{shortcutLabel('editor-help-scroll-up')} / {shortcutLabel('editor-help-scroll-down')} scroll help</div>;
}

function containsPoint(element: HTMLElement | null, event: MouseEvent<HTMLTextAreaElement>): boolean {
  return Boolean(element && [...element.getClientRects()].some((rect) =>
    event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom));
}

function FunctionHelpView({ id, help, active }: { id: string; help: FunctionHelp; active?: HelpParameter }) {
  return <div id={id} className="formula-function-help" role="status">
    <div className="formula-function-signature"><strong>{help.name}</strong>({help.parameters.map((parameter, index) => <span key={index}>
      {index ? ', ' : ''}<span className={parameter === active ? 'formula-function-active' : undefined} aria-current={parameter === active ? 'true' : undefined}>{parameter.optional ? '[' : ''}{parameter.name}{parameter.type ? `: ${parameter.type}` : ''}{parameter.optional ? ']' : ''}</span>{help.repeatFrom === index ? '…' : ''}
    </span>)})</div>
    <p>{help.description}</p>
    {help.parameters.map((parameter, index) => <p key={index}><strong>{parameter === active ? 'Current: ' : ''}{parameter.name}</strong> — {parameter.description}</p>)}
    <small>Esc dismisses · {shortcutLabel('editor-function-help')} reopens call help</small>
  </div>;
}

function ReferenceHover({ modelOnly, reference, resolver, values }: { modelOnly: boolean; reference: Parameters<typeof formulaReferenceHover>[0]; resolver: FormulaReferenceResolver; values?: (identity: FormulaReferenceIdentity) => FormulaScalarValue | readonly FormulaScalarValue[] | undefined }) {
  const hover = formulaReferenceHover(reference, resolver, values ?? (() => undefined), { modelOnly });
  const content = hover.kind === 'model-context' ? 'Value requires a bound-row context.' : hover.kind === 'broken' ? 'Reference error: #REF!' : hover.kind === 'value' ? displayValue(hover.value) : `${hover.values.map(displayValue).join(', ')}${hover.truncated ? '…' : ''}`;
  return <output aria-live="polite" className="formula-editor-hover">{content}</output>;
}
function displayValue(value: FormulaScalarValue): string { return value.kind === 'error' ? value.error : value.kind === 'blank' ? '(blank)' : String(value.value); }
