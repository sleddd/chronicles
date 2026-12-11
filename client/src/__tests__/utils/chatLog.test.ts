import { describe, it, expect } from 'vitest';
import { parseLogReply, isLogRequest, logItemLabel, matchMedication, logReplyNote } from '@/utils/chatLog';
import { chatSystemPrompt } from '@/utils/chatSave';

const topics = [{ id: 1, name: 'Symptom' }, { id: 2, name: 'Meals' }, { id: 3, name: 'Journal' }];

describe('/log', () => {
  it('knows a /log message', () => {
    expect(isLogRequest('/log slept badly')).toBe(true);
    expect(isLogRequest('/logs')).toBe(false);
    expect(isLogRequest('log this')).toBe(false);
  });

  it('reads the commands in a reply, in backticks or on bare lines, each once', () => {
    const reply = [
      '`/save Symptom Migraine | severity: 7`',
      '- /took Ibuprofen',
      '`/slept 5 hours`',
      '`/save Symptom Migraine | severity: 7`',
      '`/save Nowhere something`',
      '`/save chat`',
      '`/slept 40`',
      'Some words',
    ].join('\n');
    const items = parseLogReply(reply, topics);
    expect(items.map(logItemLabel)).toEqual(['Symptom · Migraine | severity: 7', 'Slept 5 h', 'Took Ibuprofen']);
  });

  it('tells the model how to answer /log', () => {
    expect(chatSystemPrompt(['Journal'])).toContain('/log');
  });
});

describe('matchMedication', () => {
  const meds = [{ id: 1, title: 'Vitamin D3' }, { id: 2, title: 'Vitamin B12' }, { id: 3, title: 'Ibuprofen' }];
  it('takes the same name, or the one name it starts', () => {
    expect(matchMedication('vitamin d3', meds)).toEqual({ kind: 'one', med: meds[0] });
    expect(matchMedication('ibu', meds)).toEqual({ kind: 'one', med: meds[2] });
  });
  it('never guesses between two', () => {
    expect(matchMedication('vitamin', meds)).toEqual({ kind: 'several', titles: ['Vitamin D3', 'Vitamin B12'] });
    expect(matchMedication('aspirin', meds)).toEqual({ kind: 'none' });
  });
});

describe('logReplyNote', () => {
  it('keeps what the reply says besides its commands', () => {
    const reply = 'Did the migraine start at 2 PM today?\n\n- `/save Symptom Migraine | severity: 7`\n/took Ibuprofen\n1. /slept 5';
    expect(logReplyNote(reply)).toBe('Did the migraine start at 2 PM today?');
  });
  it('is empty when the reply is only commands', () => {
    expect(logReplyNote('/took Ibuprofen\n`/slept 5`')).toBe('');
  });
});
