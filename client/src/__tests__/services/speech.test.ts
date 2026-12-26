import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  chooseDeviceVoice, clearSpeech, cueTag, deviceVoices, elevenLabsRequest, loadElevenLabsVoices, setSpeechDriverForTests, setSpeechSetting, speak,
  speakableText, speechState, startSpeechStream, stop, ELEVENLABS_ORIGIN,
} from '@/services/speech';

/** A driver whose sounds finish only when the test says so */
function recordingDriver() {
  const played: { kind: 'audio' | 'browser'; text?: string; bytes?: number }[] = [];
  const pending: (() => void)[] = [];
  const wait = () => new Promise<void>(resolve => { pending.push(resolve); });
  const driver = {
    playAudio: vi.fn(async (bytes: ArrayBuffer) => { played.push({ kind: 'audio', bytes: bytes.byteLength }); await wait(); }),
    stopAudio: vi.fn(() => { pending.splice(0).forEach(done => done()); }),
    speakBrowser: vi.fn(async (text: string) => { played.push({ kind: 'browser', text }); await wait(); }),
    stopBrowser: vi.fn(() => { pending.splice(0).forEach(done => done()); }),
  };
  /** The sound playing now ends */
  const finishOne = async () => {
    pending.shift()?.();
    await new Promise(resolve => setTimeout(resolve, 0));
  };
  return { driver, played, finishOne };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

beforeEach(() => { clearSpeech(); });
afterEach(() => { setSpeechDriverForTests(null); vi.unstubAllGlobals(); clearSpeech(); });

describe('what a voice reads', () => {
  it('voice cues become audio tags for the models that perform them, and are left out otherwise', () => {
    expect(speakableText('*laughs* That is **so** good.', true)).toBe('[laughs] That is so good.');
    expect(speakableText('*grins* Fine. *nods*', true)).toBe('[playfully] Fine.');
    expect(speakableText('*laughs* That is **so** good.', false)).toBe('That is so good.');
    expect(cueTag('<script>')).toBeNull();
  });

  it('markdown, links’ addresses, list marks and emoji are never read', () => {
    expect(speakableText('## Plan\n- Walk [the park](https://x.test) 🌳\n1. Rest', false)).toBe('Plan\nWalk the park\nRest');
  });
});

describe('the ElevenLabs key', () => {
  it('is sent to api.elevenlabs.io only: any other address is refused before anything is sent', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(elevenLabsRequest('//evil.test/steal', 'secret', { method: 'GET' })).rejects.toThrow(/ElevenLabs/);
    await expect(elevenLabsRequest('https://evil.test/v1/voices', 'secret', { method: 'GET' })).rejects.toThrow(/ElevenLabs/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('loads the voices from ElevenLabs with the key, no cookies and no referrer', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ voices: [
      { voice_id: 'b2', name: 'Brian', labels: { accent: 'american' } },
      { voice_id: 'a1', name: 'Alice', labels: {} },
    ] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const voices = await loadElevenLabsVoices('secret');
    expect(voices).toEqual([{ id: 'a1', name: 'Alice', detail: '' }, { id: 'b2', name: 'Brian', detail: 'american' }]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${ELEVENLABS_ORIGIN}/v1/voices`);
    expect((init.headers as Record<string, string>)['xi-api-key']).toBe('secret');
    expect(init.credentials).toBe('omit');
    expect(init.referrerPolicy).toBe('no-referrer');
  });

  it('a key ElevenLabs refuses says so', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    await expect(loadElevenLabsVoices('bad')).rejects.toThrow('ElevenLabs didn’t accept that key.');
  });

  it('speech goes to ElevenLabs’ streaming route with the chosen voice and model, and nowhere else', async () => {
    const { driver, played, finishOne } = recordingDriver();
    setSpeechDriverForTests(driver);
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    setSpeechSetting({ voiceOn: true, elevenLabsKey: 'secret', assistantVoiceId: 'voice1', model: 'eleven_flash_v2_5', expression: 'steady' });
    speak('*sighs* Long day. Rest now.', { voice: 'assistant', tag: 'chat-1' });
    await vi.waitFor(() => expect(played).toHaveLength(1));
    expect(played[0]).toEqual({ kind: 'audio', bytes: 3 });
    for (const call of fetchMock.mock.calls as unknown as [string, RequestInit][]) {
      expect(call[0].startsWith(`${ELEVENLABS_ORIGIN}/v1/text-to-speech/voice1/stream`)).toBe(true);
    }
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    // Flash doesn't perform cues: the sigh is left out
    expect(body).toMatchObject({ text: 'Long day. Rest now.', model_id: 'eleven_flash_v2_5', voice_settings: { stability: 1 } });
    expect(speechState()).toMatchObject({ speaking: true, tag: 'chat-1' });
    await finishOne();
    await vi.waitFor(() => expect(speechState().speaking).toBe(false));
  });

  it('letters are read in the letters voice with Eleven v4, and cues are performed', async () => {
    const { driver, played } = recordingDriver();
    setSpeechDriverForTests(driver);
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([9]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    setSpeechSetting({ voiceOn: false, elevenLabsKey: 'secret', assistantVoiceId: 'voice1', lettersVoiceId: 'voice2' });
    speak('*warmly* Dear you.', { voice: 'letters' });
    await vi.waitFor(() => expect(played).toHaveLength(1));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/v1/text-to-speech/voice2/stream');
    expect(JSON.parse(String(init.body))).toMatchObject({ text: '[warmly] Dear you.', model_id: 'eleven_v4' });
  });

  it('when ElevenLabs fails, the browser voice says it instead, and the failure is kept for Settings', async () => {
    const { driver, played } = recordingDriver();
    setSpeechDriverForTests(driver);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    setSpeechSetting({ voiceOn: true, elevenLabsKey: 'secret', assistantVoiceId: 'voice1' });
    speak('Hello.', { voice: 'assistant' });
    await vi.waitFor(() => expect(played).toEqual([{ kind: 'browser', text: 'Hello.' }]));
    expect(speechState().error).toBe('ElevenLabs didn’t accept that key.');
  });

  it('without a key nothing is sent anywhere: the browser voice speaks', async () => {
    const { driver, played } = recordingDriver();
    setSpeechDriverForTests(driver);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    setSpeechSetting({ voiceOn: true, browserVoice: 'Samantha' });
    speak('Hello.', { voice: 'assistant' });
    await vi.waitFor(() => expect(played).toHaveLength(1));
    expect(driver.speakBrowser).toHaveBeenCalledWith('Hello.', 'Samantha');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('the speaking speed goes with the browser voice, and to ElevenLabs as its own setting (kept within what it takes)', async () => {
    const { driver, played } = recordingDriver();
    setSpeechDriverForTests(driver);
    setSpeechSetting({ voiceOn: true, browserVoice: 'Samantha', speed: 1.1 });
    speak('Hello.', { voice: 'assistant' });
    await vi.waitFor(() => expect(played).toHaveLength(1));
    expect(driver.speakBrowser).toHaveBeenCalledWith('Hello.', 'Samantha', 1.1);

    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    setSpeechSetting({ voiceOn: true, elevenLabsKey: 'secret', assistantVoiceId: 'voice1', speed: 5 });
    speak('Hello again.', { voice: 'assistant' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.voice_settings.speed).toBe(1.2);
  });
});

describe('queueing', () => {
  it('a streaming reply is queued sentence by sentence as each completes, in order', async () => {
    const { driver, played, finishOne } = recordingDriver();
    setSpeechDriverForTests(driver);
    const stream = startSpeechStream('assistant', 'chat-7');
    stream.feed('Good morning. Here is');
    await flush();
    expect(played).toEqual([{ kind: 'browser', text: 'Good morning.' }]);
    // While that plays, the next sentences gather
    stream.feed('Good morning. Here is the plan. Then rest');
    stream.finish('Good morning. Here is the plan. Then rest.');
    await finishOne();
    expect(played[1]).toEqual({ kind: 'browser', text: 'Here is the plan. Then rest.' });
    expect(speechState().tag).toBe('chat-7');
    await finishOne();
    await vi.waitFor(() => expect(speechState()).toMatchObject({ speaking: false, tag: null }));
  });

  it('a text no longer starting with what was queued queues nothing more', async () => {
    const { driver, played } = recordingDriver();
    setSpeechDriverForTests(driver);
    const stream = startSpeechStream('assistant');
    stream.feed('One thing. Two');
    stream.finish('Something else entirely.');
    await flush();
    expect(played).toEqual([{ kind: 'browser', text: 'One thing.' }]);
  });

  it('stop ends what is playing and drops what waits; a cancelled stream queues nothing more', async () => {
    const { driver, played, finishOne } = recordingDriver();
    setSpeechDriverForTests(driver);
    const long = `${'A sentence that goes on for a while. '.repeat(8)}`;
    speak(long + long, { voice: 'assistant', tag: 'letter-1' });
    await flush();
    expect(played).toHaveLength(1);
    stop();
    expect(driver.stopBrowser).toHaveBeenCalled();
    expect(speechState()).toMatchObject({ speaking: false, tag: null });
    await finishOne();
    await flush();
    expect(played).toHaveLength(1);

    const stream = startSpeechStream('assistant', 'chat-2');
    stream.cancel();
    stream.feed('Never read. Not this either.');
    await flush();
    expect(played).toHaveLength(1);
  });

  it('a new speak replaces what was playing (Hear it on another reply)', async () => {
    const { driver, played } = recordingDriver();
    setSpeechDriverForTests(driver);
    speak('First reply.', { voice: 'assistant', tag: 'chat-1' });
    await flush();
    speak('Second reply.', { voice: 'assistant', tag: 'chat-2' });
    await flush();
    expect(played.map(p => p.text)).toEqual(['First reply.', 'Second reply.']);
    expect(speechState().tag).toBe('chat-2');
  });

  it('sign-out silences it and drops the setting with the key', async () => {
    const { driver } = recordingDriver();
    setSpeechDriverForTests(driver);
    setSpeechSetting({ voiceOn: true, elevenLabsKey: 'secret' });
    speak('Hello.', { voice: 'assistant' });
    clearSpeech();
    expect(driver.stopBrowser).toHaveBeenCalled();
    const { getSpeechSetting } = await import('@/services/speech');
    expect(getSpeechSetting()).toBeNull();
  });
});

describe('browser voices', () => {
  const voice = (name: string, localService: boolean, extra: Partial<SpeechSynthesisVoice> = {}) =>
    ({ name, localService, lang: 'en-US', default: false, voiceURI: name, ...extra }) as SpeechSynthesisVoice;
  const samantha = voice('Samantha', true);
  const daniel = voice('Daniel', true, { lang: 'en-GB', default: true });
  const google = voice('Google US English', false, { default: true });

  it('only voices on this device are offered: an online voice (which sends the text away) never is', () => {
    expect(deviceVoices([google, samantha, daniel]).map(v => v.name)).toEqual(['Daniel', 'Samantha']);
  });

  it('a chosen online voice is never used: the device’s default speaks instead', () => {
    expect(chooseDeviceVoice([google, samantha, daniel], 'Google US English')).toBe(daniel);
    expect(chooseDeviceVoice([google, samantha, daniel], 'Samantha')).toBe(samantha);
    expect(chooseDeviceVoice([google, samantha])).toBe(samantha);
  });

  it('with only online voices nothing is spoken; with none listed yet the browser’s own default speaks', () => {
    expect(chooseDeviceVoice([google])).toBeNull();
    expect(chooseDeviceVoice([])).toBeUndefined();
  });
});

describe('ElevenLabs audio, played with Web Audio', () => {
  /* A stand-in AudioContext: decoding waits until the test lets it finish, and every source started is counted */
  const audio = {
    decodes: [] as (() => void)[],
    started: 0,
    stopped: 0,
  };
  class FakeAudioContext {
    state = 'running';
    destination = {};
    resume() { return Promise.resolve(); }
    decodeAudioData() { return new Promise<object>(resolve => { audio.decodes.push(() => resolve({})); }); }
    createBufferSource() {
      return {
        buffer: null as unknown, onended: null as null | (() => void),
        connect() {},
        start() { audio.started++; },
        stop(this: { onended: null | (() => void) }) { audio.stopped++; this.onended?.(); },
      };
    }
  }

  beforeEach(() => {
    audio.decodes = [];
    audio.started = 0;
    audio.stopped = 0;
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })));
    setSpeechDriverForTests(null);
    setSpeechSetting({ voiceOn: true, elevenLabsKey: 'secret', assistantVoiceId: 'voice1' });
  });

  it('stop() while a piece is being decoded: it never starts', async () => {
    speak('Hello there.', { voice: 'assistant', tag: 'chat-1' });
    await vi.waitFor(() => expect(audio.decodes).toHaveLength(1));
    stop();
    audio.decodes[0]();
    await flush();
    await flush();
    expect(audio.started).toBe(0);
  });

  it('a new reply while the last one is being decoded: only the new one is heard', async () => {
    speak('First reply.', { voice: 'assistant', tag: 'chat-1' });
    await vi.waitFor(() => expect(audio.decodes).toHaveLength(1));
    speak('Second reply.', { voice: 'assistant', tag: 'chat-2' });
    await vi.waitFor(() => expect(audio.decodes).toHaveLength(2));
    audio.decodes[1]();
    await vi.waitFor(() => expect(audio.started).toBe(1));
    audio.decodes[0]();
    await flush();
    await flush();
    expect(audio.started).toBe(1);
    expect(speechState().tag).toBe('chat-2');
  });
});

describe('ElevenLabs audio inside Smith, played by Smith', () => {
  it('goes to Smith as base64 with no Web Audio at all, and stop() stops Smith', async () => {
    const { installFakeSmith } = await import('@/test/fakeSmith');
    let finishPlaying: () => void = () => {};
    const smith = installFakeSmith({
      handlers: { 'audio.play': () => new Promise<void>(resolve => { finishPlaying = resolve; }) },
    });
    try {
      // As on an iPad without Web Audio: no AudioContext exists
      vi.stubGlobal('AudioContext', undefined);
      vi.stubGlobal('webkitAudioContext', undefined);
      vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })));
      setSpeechDriverForTests(null);
      setSpeechSetting({ voiceOn: true, elevenLabsKey: 'secret', assistantVoiceId: 'voice1' });

      speak('Hello there.', { voice: 'assistant', tag: 'chat-1' });
      await vi.waitFor(() => expect(smith.calls('audio.play')).toHaveLength(1));
      expect(smith.calls('audio.play')[0].params).toEqual({ data: btoa(String.fromCharCode(1, 2, 3)) });
      expect(speechState().error ?? null).toBeNull();

      stop();
      await vi.waitFor(() => expect(smith.calls('audio.stop').length).toBeGreaterThan(0));
      finishPlaying();
    } finally {
      smith.remove();
    }
  });
});
