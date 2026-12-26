import { useState, type FormEvent } from 'react';
import { Icon } from '../../atoms/core/Icon.jsx';
import { trySave } from '../../../services/trySave.js';
import { DashedAdd, DashedForm } from './todayParts.js';

/** One line added to a list: the dashed row turns into a field (Enter adds, Escape or Cancel leaves) */
export function AddLine({ label, placeholder, onAdd }: { label: string; placeholder: string; onAdd: (text: string) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  if (!open) return <DashedAdd type="button" onClick={() => setOpen(true)}><Icon name="plus" size={18} strokeWidth={2} />{label}</DashedAdd>;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (!value) return;
    setText('');
    // Not saved: what was typed comes back, unless the next one is being typed already
    void trySave(onAdd(value)).then(saved => { if (!saved) setText(now => now || value); });
  };
  return (
    <DashedForm onSubmit={submit} onKeyDown={event => { if (event.key === 'Escape') { setOpen(false); setText(''); } }}>
      <input autoFocus value={text} maxLength={300} placeholder={placeholder} aria-label={label} onChange={event => setText(event.target.value)} />
      <button type="submit" disabled={!text.trim()}>Add</button>
      <button type="button" data-quiet="" onClick={() => { setOpen(false); setText(''); }}>Done</button>
    </DashedForm>
  );
}
