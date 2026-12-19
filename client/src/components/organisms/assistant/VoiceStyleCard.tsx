import { useMemo, useState } from 'react';
import styled from 'styled-components';
import { useAssistantSettings } from '../../../hooks/useAssistantSettings.js';
import { TickMark } from '../../atoms/TickMark.js';
import { SettingsGroup } from '../../molecules/SettingsGroup.js';
import { showFlash } from '../../../services/flashNotice.js';
import { chosenVoiceStyle, voiceStyleChoices } from '../../../utils/voiceStyles.js';

/*
 * "How {name} speaks" (Smith's SettingsVoiceStyleCard): one linguistic voice from Sam's library,
 * or none. "No set voice" first, then each voice with what it does and its two sample replies;
 * Familiar Expressive is the owner's own, what an unset style means. The choice is the assistant's
 * `voiceStyle`; changing it leaves the name, memory and spoken voice exactly as they are.
 */

const Intro = styled.div`
  padding: 16px 20px;
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.5;
  color: var(--text-muted);
`;

const Option = styled.button`
  display: flex;
  align-items: flex-start;
  gap: 16px;
  width: 100%;
  padding: 14px 20px;
  border: none;
  border-top: 1px solid var(--border-subtle);
  background: transparent;
  text-align: left;
  font: inherit;
  cursor: pointer;
  color: inherit;
  &:hover:not(:disabled) { background: var(--bg-hover); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  &:disabled { cursor: default; }
`;

const OptionText = styled.span`
  flex: 1;
  min-width: 0;
  font-family: var(--font-sans);
`;

const OptionName = styled.span`
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: 16px;
  color: var(--text-primary);
`;

const Own = styled.span`
  font-size: 12px;
  color: var(--text-muted);
`;

const OptionDetail = styled.span`
  display: block;
  margin-top: 3px;
  font-size: 14px;
  line-height: 1.5;
  color: var(--text-muted);
`;

const Sample = styled.span`
  display: block;
  margin-top: 6px;
  font-size: 13px;
  line-height: 1.5;
  font-style: italic;
  color: var(--text-soft);
`;

const Tick = styled.span`
  flex-shrink: 0;
  margin-top: 1px;
  display: inline-flex;
`;

export function VoiceStyleCard({ name }: { name: string }) {
  const [settings, save, ready] = useAssistantSettings();
  const choices = useMemo(() => voiceStyleChoices(name), [name]);
  const [pending, setPending] = useState<string | null>(null);
  const chosen = pending ?? chosenVoiceStyle(settings.voiceStyle, choices);

  const choose = async (id: string) => {
    if (!ready || id === chosen) return;
    setPending(id);
    try {
      await save({ voiceStyle: id });
    } catch {
      showFlash('That didn’t save. Try again.');
    } finally {
      setPending(null);
    }
  };

  return (
    <SettingsGroup label={`How ${name} speaks`}>
      <div role="radiogroup" aria-label={`How ${name} speaks`}>
        <Intro>The same conversation, put into words differently. {name} thinks and feels the same in every one of them.</Intro>
        {choices.map(choice => {
          const on = choice.id === chosen;
          return (
            <Option key={choice.id} type="button" role="radio" aria-checked={on} disabled={!ready}
              aria-label={choice.isDefault ? `${choice.name}, your own` : choice.name} aria-describedby={`voice-style-${choice.id}`}
              onClick={() => { void choose(choice.id); }}>
              <OptionText>
                <OptionName>{choice.name}{choice.isDefault && <Own>Your own</Own>}</OptionName>
                <OptionDetail id={`voice-style-${choice.id}`}>{choice.description}</OptionDetail>
                {choice.samples.slice(0, 2).map(sample => <Sample key={sample}>“{sample}”</Sample>)}
              </OptionText>
              <Tick aria-hidden="true"><TickMark checked={on} size={20} /></Tick>
            </Option>
          );
        })}
      </div>
    </SettingsGroup>
  );
}
