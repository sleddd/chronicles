import { describe, expect, it } from 'vitest';
import { anthropicBody, readAnthropicStream } from '../providers/anthropic.js';
import { bedrockBody, bedrockPath, readBedrockAnswer } from '../providers/bedrock.js';
import { openaiBody, readOpenaiStream } from '../providers/openai.js';
import type { ModelEvent, ModelRequest } from '../providers/types.js';
import { anthropicEvents, collect, openaiEvents } from '../testing/fakeHost.js';
import { doneOf, errorOf, lastReply, scenario, textOfEvents } from './helpers.js';

const request = (model: string): ModelRequest => ({
  model,
  system: [{ text: 'Stable part', cacheBreakpoint: true }, { text: 'This turn' }],
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
    { role: 'assistant', content: [{ type: 'opaque', provider: 'anthropic', value: { type: 'thinking', thinking: 'hm', signature: 's' } }, { type: 'tool_use', id: 't1', name: 'today', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', toolUseId: 't1', content: 'Dentist at 3.' }] },
  ],
  tools: [{ name: 'today', description: 'Their day.', inputSchema: { type: 'object', properties: {} } }],
  maxTokens: 16_000,
  effort: 'low',
  cacheConversation: true,
  aiUserId: 'anon-1',
});

async function* linesOf(lines: string[]): AsyncGenerator<string> { for (const line of lines) yield line; }
const endOf = (events: ModelEvent[]) => events.find((event): event is Extract<ModelEvent, { type: 'end' }> => event.type === 'end')!.result;

describe('Anthropic Messages', () => {
  it('caches the stable system prompt and the conversation, sends the anonymous id, thinking and the fallback', () => {
    const body = anthropicBody(request('claude-sonnet-5-5'));
    expect(body.system).toEqual([
      { type: 'text', text: 'Stable part', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'This turn' },
    ]);
    expect(body.metadata).toEqual({ user_id: 'anon-1' });
    expect(body.thinking).toEqual({ type: 'adaptive' });
    expect(body.output_config).toEqual({ effort: 'low' });
    expect(body.fallbacks).toBe('default');
    expect(body.stream).toBe(true);
    const messages = body.messages as { content: Record<string, unknown>[] }[];
    expect(messages[1].content[0]).toEqual({ type: 'thinking', thinking: 'hm', signature: 's' });
    expect(messages[2].content[0]).toEqual({ type: 'tool_result', tool_use_id: 't1', content: 'Dentist at 3.', cache_control: { type: 'ephemeral' } });
    expect(body.tools).toEqual([{ name: 'today', description: 'Their day.', input_schema: { type: 'object', properties: {} } }]);
  });

  it('leaves out what older models don\'t take', () => {
    const body = anthropicBody(request('claude-haiku-4-5'));
    expect(body.thinking).toBeUndefined();
    expect(body.output_config).toBeUndefined();
    expect(body.fallbacks).toBeUndefined();
  });

  it('reads text, tool calls split across deltas, and a refusal', async () => {
    const events = await collect(readAnthropicStream(linesOf(anthropicEvents({ text: 'Hello', toolCalls: [{ name: 'today', input: { day: '2026-12-19' } }] }, 'claude-x')), 'claude-x'));
    expect(events[0]).toEqual({ type: 'text', text: 'Hello' });
    const result = endOf(events);
    expect(result.stopReason).toBe('tool_use');
    expect(result.content.filter(block => block.type === 'tool_use')).toEqual([expect.objectContaining({ name: 'today', input: { day: '2026-12-19' } })]);
    const refused = await collect(readAnthropicStream(linesOf(anthropicEvents({ stopReason: 'refusal' }, 'claude-x')), 'claude-x'));
    expect(endOf(refused).stopReason).toBe('refusal');
  });

  it('a stream that ends early is an error, never a short reply', async () => {
    const lines = anthropicEvents({ text: 'Hel' }, 'claude-x').filter(line => !line.includes('message_delta') && !line.includes('message_stop'));
    await expect(collect(readAnthropicStream(linesOf(lines), 'claude-x'))).rejects.toThrow('cut short');
  });
});

describe('OpenAI Responses', () => {
  it('puts the system prompt in instructions, stores nothing, and sends the safety identifier', () => {
    const body = openaiBody(request('gpt-6-luna'));
    expect(body.instructions).toBe('Stable part\n\nThis turn');
    expect(body.store).toBe(false);
    expect(body.safety_identifier).toBe('anon-1');
    expect(body.reasoning).toEqual({ effort: 'low' });
    expect(body.input).toEqual([
      { role: 'user', content: 'Hi' },
      { type: 'function_call', call_id: 't1', name: 'today', arguments: '{}' },
      { type: 'function_call_output', call_id: 't1', output: 'Dentist at 3.' },
    ]);
    expect(body.tools).toEqual([{ type: 'function', name: 'today', description: 'Their day.', parameters: { type: 'object', properties: {} }, strict: false }]);
  });

  it('reads text and function calls; a refusal or content filter is a refusal', async () => {
    const result = endOf(await collect(readOpenaiStream(linesOf(openaiEvents({ text: 'Hi', toolCalls: [{ name: 'today', input: { a: 1 } }] }, 'gpt')), 'gpt')));
    expect(result.stopReason).toBe('tool_use');
    expect(result.content).toEqual([{ type: 'text', text: 'Hi' }, expect.objectContaining({ type: 'tool_use', name: 'today', input: { a: 1 } })]);
    expect(endOf(await collect(readOpenaiStream(linesOf(openaiEvents({ stopReason: 'refusal' }, 'gpt')), 'gpt'))).stopReason).toBe('refusal');
    const filtered = ['data: {"type":"response.incomplete","response":{"incomplete_details":{"reason":"content_filter"}}}'];
    expect(endOf(await collect(readOpenaiStream(linesOf(filtered), 'gpt'))).stopReason).toBe('refusal');
  });
});

describe('Bedrock Converse', () => {
  it('sends the anonymous id, a cache point after the stable prompt for Claude, and tool specs', () => {
    const body = bedrockBody({ ...request('us.anthropic.claude-sonnet-5-5-v1:0') });
    expect(body.requestMetadata).toEqual({ user_id: 'anon-1' });
    expect(body.system).toEqual([{ text: 'Stable part' }, { cachePoint: { type: 'default' } }, { text: 'This turn' }]);
    expect(body.toolConfig).toEqual({ tools: [{ toolSpec: { name: 'today', description: 'Their day.', inputSchema: { json: { type: 'object', properties: {} } } } }] });
    expect(body.additionalModelRequestFields).toEqual({ output_config: { effort: 'low' } });
    expect(bedrockPath('us.anthropic.claude-sonnet-5-5-v1:0')).toBe('/model/us.anthropic.claude-sonnet-5-5-v1%3A0/converse');
    const other = bedrockBody(request('meta.llama3-70b'));
    expect(other.system).toEqual([{ text: 'Stable part' }, { text: 'This turn' }]);
    expect((other.inferenceConfig as { maxTokens: number }).maxTokens).toBe(4096);
  });

  it('a guardrail is a refusal; tool use is read', () => {
    expect(endOf([...readBedrockAnswer({ output: { message: { content: [] } }, stopReason: 'guardrail_intervened' }, 'm')]).stopReason).toBe('refusal');
    const result = endOf([...readBedrockAnswer({ output: { message: { content: [{ toolUse: { toolUseId: 'x', name: 'today', input: {} } }] } }, stopReason: 'tool_use' }, 'm')]);
    expect(result.content).toEqual([{ type: 'tool_use', id: 'x', name: 'today', input: {} }]);
  });
});

describe('A whole turn on each provider', () => {
  for (const provider of ['openai', 'bedrock'] as const) {
    it(`${provider}: tools, the memory note and the shield work the same`, async () => {
      const test = scenario();
      test.host.info = provider === 'openai'
        ? { provider, model: 'gpt-6-luna', lightModel: 'gpt-6-luna', aiUserId: 'anon-1234' }
        : { provider, model: 'us.anthropic.claude-sonnet-5-5-v1:0', lightModel: 'us.anthropic.claude-haiku-4-5-20251001-v1:0', aiUserId: 'anon-1234' };
      test.replies = [
        { toolCalls: [{ name: 'today', input: {} }] },
        { chunks: ['Dentist at 3, [PERSON_1]', ' will be there.\n<<memory>>{"operations":[{"op":"add","kind":"event","text":"Dentist today.","said":"coming to the dentist"}]}<</memory>>'] },
      ];
      const events = await test.turn({ message: 'Is Alice coming to the dentist?' });
      const turn = doneOf(events);
      expect(textOfEvents(events)).toBe('Dentist at 3, Alice will be there.');
      expect(turn.memoryChanges).toHaveLength(1);
      expect(JSON.stringify(test.host.providerBodies)).not.toContain('Alice');
      const body = lastReply(test);
      if (provider === 'openai') expect(body.safety_identifier).toBe('anon-1234');
      else expect(body.requestMetadata).toEqual({ user_id: 'anon-1234' });
    });

    it(`${provider}: a refusal is reported`, async () => {
      const test = scenario();
      test.host.info = { provider, model: provider === 'openai' ? 'gpt-6-luna' : 'anthropic.claude-sonnet-5-5', lightModel: 'x', aiUserId: 'a' };
      test.replies = [{ stopReason: 'refusal' }];
      const events = await test.turn({ message: 'Hi' });
      expect(test.host.refusals).toBe(1);
      expect(errorOf(events)?.message).toBe('The AI declined that request.');
    });
  }
});
