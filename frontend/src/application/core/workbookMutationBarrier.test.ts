import { describe, expect, it, vi } from 'vitest';
import { WorkbookMutationBarrier } from './workbookMutationBarrier';

describe('workbook mutation barrier', () => {
  it('excludes another owner until the current operation finishes', async () => {
    const barrier = new WorkbookMutationBarrier();
    let release!: () => void;
    const execute = vi.fn(() => new Promise<string>((resolve) => { release = () => resolve('done'); }));
    const options = { hasUnsettled: () => false, execute };
    const first = barrier.run(options);
    expect(barrier.held).toBe(true);
    await expect(barrier.run(options)).rejects.toThrow('already pending');
    release();
    await expect(first).resolves.toBe('done');
    expect(barrier.held).toBe(false);
  });

  it('releases on unsettled work and execution exceptions', async () => {
    const barrier = new WorkbookMutationBarrier();
    const options = { hasUnsettled: () => true, execute: vi.fn(async () => { throw new Error('failure'); }) };
    await expect(barrier.run(options)).rejects.toThrow('pending sheet and axis creation');
    await expect(barrier.run({ ...options, hasUnsettled: () => false })).rejects.toThrow('failure');
    expect(barrier.held).toBe(false);
  });
});
