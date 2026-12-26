import styled from 'styled-components';

interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  /** 'soft' (the dashboard's Theme and layout panel): a larger switch on a tinted track — on, the
   *  accent at a third over the card with a light accent knob; off, a tile-coloured track with a
   *  grey knob, a hairline round both */
  look?: 'soft';
  [key: string]: unknown;
}

const Label = styled.label`
  display: inline-flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
  user-select: none;
`;

const HiddenInput = styled.input.attrs({ type: 'checkbox' })`
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
`;

const Track = styled.span<{ $checked: boolean; $soft?: boolean }>`
  position: relative;
  display: inline-block;
  width: 38px;
  height: 22px;
  border-radius: 999px;
  flex-shrink: 0;
  background: ${({ $checked }) => $checked ? 'var(--color-accent)' : 'var(--border-strong)'};
  transition: background 180ms ease;
  ${HiddenInput}:focus-visible + & { outline: 2px solid var(--focus-ring, #80868f); outline-offset: 2px; }
  ${({ $soft, $checked }) => ($soft ? `
    width: 42px;
    height: 24px;
    border: 1px solid ${$checked ? 'color-mix(in srgb, var(--color-accent) 45%, transparent)' : 'var(--border-card)'};
    background: ${$checked ? 'color-mix(in srgb, var(--color-accent) 35%, var(--bg-panel))' : 'var(--bg-tile)'};
    html[data-theme='light'] & { background: ${$checked ? 'color-mix(in srgb, var(--color-accent) 22%, var(--bg-panel))' : 'var(--bg-tile)'}; }
  ` : '')}
`;

const Thumb = styled.span<{ $checked: boolean; $soft?: boolean }>`
  position: absolute;
  top: 3px;
  left: ${({ $checked }) => $checked ? '19px' : '3px'};
  width: 16px;
  height: 16px;
  border-radius: 999px;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0,0,0,0.25);
  transition: left 180ms ease, background 180ms ease;
  ${({ $soft, $checked }) => ($soft ? `
    top: 3px;
    left: ${$checked ? '21px' : '3px'};
    width: 16px;
    height: 16px;
    box-shadow: none;
    background: ${$checked ? 'color-mix(in srgb, var(--color-accent) 60%, #fff)' : 'var(--text-muted)'};
    html[data-theme='light'] & { background: ${$checked ? 'var(--color-accent)' : 'var(--control-border, var(--text-muted))'}; }
  ` : '')}
`;

const LabelText = styled.span`
  font-size: 13px;
  color: var(--text-primary);
`;

export function Toggle({ checked, onChange, label, look, ...rest }: ToggleProps) {
  return (
    <Label style={rest.disabled === true ? { cursor: 'default', opacity: 0.5 } : undefined}>
      <HiddenInput
        role="switch"
        aria-checked={checked}
        aria-label={(rest['aria-label'] as string | undefined) ?? label}
        checked={checked}
        disabled={rest.disabled === true}
        onChange={e => onChange(e.target.checked)}
      />
      <Track $checked={checked} $soft={look === 'soft'}>
        <Thumb $checked={checked} $soft={look === 'soft'} />
      </Track>
      {label && <LabelText>{label}</LabelText>}
    </Label>
  );
}
