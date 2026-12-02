import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FormulaEditorPopover } from './FormulaEditorPopover';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('limits tall content above the editor to the height used for placement', () => {
  vi.stubGlobal('innerHeight', 1000);
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(600);

  render(<FormulaEditorPopover anchor={() => ({ left: 50, top: 712, bottom: 740 })} className="help">
    <span>Function help</span>
  </FormulaEditorPopover>);

  const popover = screen.getByText('Function help').parentElement!;
  expect(popover).toHaveStyle({ top: '228px', maxHeight: '480px' });
});
