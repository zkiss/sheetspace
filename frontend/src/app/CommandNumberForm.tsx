import { useState } from 'react';

import { parseCommandNumber, type CommandNumberField } from '@shared/commandNumberField';
export type { CommandNumberField } from '@shared/commandNumberField';

export function CommandNumberForm({ fields, onApply }: { fields: readonly CommandNumberField[]; onApply: (values: number[]) => string | undefined }) {
  const [values, setValues] = useState(() => fields.map((field) => String(field.value)));
  const [error, setError] = useState('');
  return <form className="command-number-form" noValidate onSubmit={(event) => {
    event.preventDefault();
    const numbers: number[] = [];
    for (const [index, field] of fields.entries()) {
      const parsed = parseCommandNumber(field, values[index] ?? '');
      if (!parsed.ok) { setError(parsed.message); return; }
      numbers.push(parsed.value);
    }
    setError(onApply(numbers) ?? '');
  }}>
    {fields.map((field, index) => <label key={field.label}>{field.label}<input autoFocus={index === 0} type="number" step={field.integer ? 1 : 'any'} min={field.min} max={field.max} value={values[index]} onChange={(event) => { setValues(values.map((value, target) => target === index ? event.target.value : value)); setError(''); }} /></label>)}
    {error ? <p className="form-error" role="alert">{error}</p> : null}
    <button type="submit">Apply</button>
  </form>;
}
