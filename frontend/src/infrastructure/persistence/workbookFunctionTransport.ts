import type { Workbook } from '@workbook/core/model';
import { validLifecycleBundle } from '@application/core/lifecycleFunctionValidation';

type Declaration = Pick<NonNullable<Workbook['functions']>[number], 'name' | 'parameters' | 'body'>;

export function functionTransport<Bundle extends Parameters<typeof validLifecycleBundle>[0]>(
  request: <T>(url: string, init?: RequestInit) => Promise<T>,
  encode: (workbook: Workbook) => Bundle,
  decode: (bundle: Bundle) => Workbook,
) {
  function response(result: { workbook: Bundle }): Workbook {
    if (!result?.workbook || !validLifecycleBundle(result.workbook)) throw new Error('Invalid function mutation response.');
    return decode(result.workbook);
  }
  return {
    setFunction(before: Workbook, declaration: Declaration, previousName?: string): Promise<Workbook> {
      return request<{ workbook: Bundle }>('/api/workbook/functions', {
        method: 'PUT', body: JSON.stringify({ before: encode(before), declaration, ...(previousName === undefined ? {} : { previousName }) }),
      }).then(response);
    },
    deleteFunction(before: Workbook, name: string): Promise<Workbook> {
      return request<{ workbook: Bundle }>('/api/workbook/functions/delete', {
        method: 'POST', body: JSON.stringify({ before: encode(before), name }),
      }).then(response);
    },
  };
}
