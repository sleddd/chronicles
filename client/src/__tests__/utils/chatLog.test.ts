import { describe, it, expect } from 'vitest';
import { parseLogReply, isLogRequest, logItemLabel } from '@/utils/chatLog';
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
