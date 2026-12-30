import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from '@test-support/testApp';
import { autosaveClient } from '@test-support/apiClients';
import { openCellEditor } from '@test-support/appScreen';
import { positionedSheet, workbookWithSheets } from '@test-support/workbookFactories';

describe('App autosave integration', () => {
  it('reloads authoritative state from the toolbar without resending the failed edit', async () => {
    const user = userEvent.setup();
    const inputs = positionedSheet('sheet-inputs', 'Inputs', { x: 120, y: 80 });
    const writeCells = vi.fn().mockRejectedValueOnce(new Error('backend unavailable'));
    const apiClient = autosaveClient({
      writeCells,
      loadWorkbook: vi.fn().mockResolvedValue(workbookWithSheets([inputs])),
    });

    render(
      <App
        initialWorkbook={workbookWithSheets([inputs])}
        apiClient={apiClient}
      />,
    );

    const a1 = screen.getByRole('cell', { name: 'Inputs A1 empty cell' });
    await user.type(await openCellEditor(user, a1), 'Local value');
    await user.keyboard('{Enter}');
    const reloadButton = await screen.findByRole('button', { name: 'Save failed. Reload workbook.' });

    expect(reloadButton).toBeEnabled();
    expect(screen.getByRole('cell', { name: 'Inputs A1 empty cell' })).not.toHaveTextContent('Local value');
    expect(apiClient.loadWorkbook).toHaveBeenCalledOnce();
    await user.click(reloadButton);
    await waitFor(() => expect(screen.getByRole('status', { name: 'All changes saved' })).toBeInTheDocument());
    expect(writeCells).toHaveBeenCalledTimes(1);
    expect(apiClient.loadWorkbook).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('cell', { name: 'Inputs A1 empty cell' })).not.toHaveTextContent('Local value');
  });

});
