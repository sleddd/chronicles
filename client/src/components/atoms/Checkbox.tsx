import { Checkbox as DSCheckbox } from './core/Checkbox.jsx';

interface CheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
}

export function Checkbox({ checked, onChange, label, disabled }: CheckboxProps) {
  return (
    <DSCheckbox
      checked={checked}
      disabled={disabled}
      onChange={e => onChange(e.target.checked)}
      label={label}
    />
  );
}
