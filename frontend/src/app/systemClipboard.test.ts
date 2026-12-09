import { afterEach, expect, it, vi } from 'vitest';
import { systemClipboard } from './systemClipboard';

function item(content: Record<string, string>) {
  return { types: Object.keys(content), getType: vi.fn(async (type: string) => ({ text: async () => content[type] })) };
}

afterEach(() => vi.unstubAllGlobals());

it('reads the first text item after image data and preserves its rich clipboard marker', async () => {
  const image = item({ 'image/png': 'image' });
  const rich = item({ 'text/plain': '=A1', 'text/html': '<pre data-sheetspace-clipboard="sheetspace:token">=A1</pre>' });
  const later = item({ 'text/plain': 'ignored' });
  vi.stubGlobal('navigator', { clipboard: { read: async () => [image, rich, later] } });
  expect(await systemClipboard.read()).toEqual({ text: '=A1', marker: 'sheetspace:token' });
  expect(image.getType).not.toHaveBeenCalled();
  expect(later.getType).not.toHaveBeenCalled();
});

it('preserves plain text without claiming an internal clipboard marker', async () => {
  const plain = item({ 'text/plain': 'Row 1\tRow 2' });
  vi.stubGlobal('navigator', { clipboard: { read: async () => [plain] } });
  expect(await systemClipboard.read()).toEqual({ text: 'Row 1\tRow 2', marker: undefined });
  expect(plain.getType).toHaveBeenCalledExactlyOnceWith('text/plain');
});

it('rejects an image-only clipboard and does not advertise writes without the API', async () => {
  vi.stubGlobal('ClipboardItem', class {});
  vi.stubGlobal('navigator', { clipboard: { read: async () => [item({ 'image/png': 'image' })] } });
  expect(systemClipboard.canWrite()).toBe(false);
  await expect(systemClipboard.read()).rejects.toThrow('The clipboard does not contain text.');
});
