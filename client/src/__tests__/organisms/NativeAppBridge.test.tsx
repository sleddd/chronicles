import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, act, fireEvent, renderHook } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Link, useLocation } from 'react-router-dom';
import { NativeAppBridge } from '../../components/organisms/NativeAppBridge.js';
import { installFakeSmith, type FakeSmith } from '../../test/fakeSmith.js';
import { useDictation } from '../../hooks/useDictation.js';
import { publicWebOrigin, CHRONICLES_WEB_ORIGIN } from '../../services/publicOrigin.js';
import { trustedScriptURL } from '../../security/trustedTypes.js';
import { chroniclesRequester } from '../../services/samHost.js';
import { useAssistantStore } from '../../stores/assistantStore.js';

let smith: FakeSmith | null = null;
afterEach(() => { smith?.remove(); smith = null; });

/** Clicks, and says whether the page prevented the link (then stops it, since jsdom can't follow links) */
function clickPrevented(element: HTMLElement): boolean {
  let prevented = false;
  const look = (event: Event) => { prevented = event.defaultPrevented; event.preventDefault(); };
  document.addEventListener('click', look);
  element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
  document.removeEventListener('click', look);
  return prevented;
}

const flush = () => act(() => new Promise(resolve => setTimeout(resolve, 0)));

function Where() {
  const { pathname } = useLocation();
  return <p data-testid="where">{pathname}</p>;
}

function app(start = '/dashboard') {
  return render(
    <MemoryRouter initialEntries={[start]}>
      <NativeAppBridge />
      <Where />
      <Routes>
        <Route path="*" element={<>
          <Link to="/journal">Journal</Link>
          <a href="https://988lifeline.org" target="_blank" rel="noopener noreferrer">988</a>
          <a href="/health-privacy" target="_blank" rel="noopener noreferrer">Privacy</a>
          <a href="/export.csv" download>Export</a>
        </>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('NativeAppBridge inside Smith', () => {
  it('reports each route and opens the route of a tapped tab', async () => {
    smith = installFakeSmith();
    const view = app();
    await flush();
    expect(smith.calls('nav.setRoute').map(call => call.params)).toEqual([{ route: '/dashboard' }]);
    act(() => smith!.emit('nav.go', { route: '/assistant' }));
    expect(view.getByTestId('where').textContent).toBe('/assistant');
    fireEvent.click(view.getByText('Journal'));
    await flush();
    expect(smith.calls('nav.setRoute').map(call => call.params.route)).toEqual(['/dashboard', '/assistant', '/journal']);
  });

  it('tells Smith the assistant\'s name and avatar for the Sam tab, again when either changes', async () => {
    smith = installFakeSmith();
    app();
    await flush();
    const first = smith.calls('nav.setAssistant').at(-1)!.params;
    expect(first.name).toBe(useAssistantStore.getState().settings.name);
    expect(typeof first.look).toBe('string');
    act(() => useAssistantStore.setState(state => ({ settings: { ...state.settings, name: 'Juniper', look: 'wry_sphere' } })));
    await flush();
    const latest = smith.calls('nav.setAssistant').at(-1)!.params;
    expect(latest.name).toBe('Juniper');
    expect(latest.look).toBe('wry_sphere');
    // A look with a picture sends the picture's path inside the app; the standard orb sends none
    expect(latest.art === null || (typeof latest.art === 'string' && (latest.art as string).startsWith('/'))).toBe(true);
    act(() => useAssistantStore.setState(state => ({ settings: { ...state.settings, look: 'familiar_sphere' } })));
    await flush();
    expect(smith.calls('nav.setAssistant').at(-1)!.params.art).toBeNull();
  });

  it('the tab bar: shown only once signed in; the plus starts a new entry; the assistant tab opens the chat', async () => {
    smith = installFakeSmith();
    const view = app();
    await flush();
    // No sign-in here (no providers): Smith is told the journal isn't open, so the bar stays hidden
    expect(smith.calls('nav.setSignedIn').at(-1)!.params).toEqual({ signedIn: false });
    act(() => smith!.emit('entry.new'));
    expect(view.getByTestId('where').textContent).toBe('/journal');
    expect(useAssistantStore.getState().chatOpen).toBe(false);
    act(() => smith!.emit('assistant.tap'));
    await flush();
    // With the chat switched on it opens; switched off, the tap goes to its settings instead
    const opened = useAssistantStore.getState().chatOpen;
    expect(opened || view.getByTestId('where').textContent === '/assistant').toBe(true);
    act(() => useAssistantStore.getState().setChatOpen(false));
  });

  it('sends outside links to the system and opens its own pages in place', async () => {
    smith = installFakeSmith();
    const view = app();
    expect(clickPrevented(view.getByText('988'))).toBe(true);
    fireEvent.click(view.getByText('Privacy'));
    expect(view.getByTestId('where').textContent).toBe('/health-privacy');
    expect(clickPrevented(view.getByText('Export'))).toBe(false);
    await flush();
    expect(smith.calls('links.open').map(call => call.params)).toEqual([{ url: 'https://988lifeline.org/' }]);
  });

  it('routes window.open the same way while mounted', async () => {
    smith = installFakeSmith();
    const pageOpen = window.open;
    const view = app();
    expect(window.open('https://example.com/shelf', '_blank', 'noopener')).toBeNull();
    await flush();
    expect(smith.calls('links.open').map(call => call.params)).toEqual([{ url: 'https://example.com/shelf' }]);
    view.unmount();
    expect(window.open).toBe(pageOpen);
  });
});

describe('dictation inside Smith', () => {
  it('uses Smith’s speech recognition, not the Web Speech API', async () => {
    smith = installFakeSmith();
    const heard: string[] = [];
    const { result } = renderHook(() => useDictation({ onFinalResult: text => heard.push(text) }));
    expect(result.current.isSupported).toBe(true);
    act(() => result.current.startListening());
    await flush();
    act(() => smith!.emit('speech.partial', { text: 'log my' }));
    expect(result.current.interimText).toBe('log my');
    act(() => smith!.emit('speech.final', { text: ' log my walk ' }));
    expect(heard).toEqual(['log my walk']);
    act(() => result.current.stopListening());
    await flush();
    expect(smith.posted.map(call => call.method)).toEqual(['speech.start', 'speech.stop']);
    act(() => smith!.emit('speech.final', { text: 'after stop' }));
    expect(heard).toEqual(['log my walk']);
  });

  it('keeps the words said just before the stop (Smith sends them as a last final before it answers)', async () => {
    smith = installFakeSmith({
      handlers: { 'speech.stop': () => { smith!.emit('speech.final', { text: 'and the last words' }); return { text: 'and the last words' }; } },
    });
    const heard: string[] = [];
    const { result } = renderHook(() => useDictation({ onFinalResult: text => heard.push(text) }));
    act(() => result.current.startListening());
    await flush();
    act(() => result.current.stopListening());
    await flush();
    expect(heard).toEqual(['and the last words']);
  });

  it('shows Smith’s error and stops', () => {
    smith = installFakeSmith();
    const { result } = renderHook(() => useDictation({ onFinalResult: () => {} }));
    act(() => result.current.startListening());
    act(() => smith!.emit('speech.error', { message: 'Speech recognition is off for Chronicles in Settings.' }));
    expect(result.current.isListening).toBe(false);
    expect(result.current.error).toBe('Speech recognition is off for Chronicles in Settings.');
  });
});

describe('the app scheme', () => {
  it('points links others open at the Chronicles website inside Smith, and at this page in a browser', () => {
    expect(publicWebOrigin()).toBe(window.location.origin);
    smith = installFakeSmith();
    expect(publicWebOrigin()).toBe(CHRONICLES_WEB_ORIGIN);
  });

  it('lets scripts from the app’s own scheme load, and nothing else with an opaque origin', () => {
    expect(trustedScriptURL('/assets/index.js', 'smith://app/dashboard')).toBe('/assets/index.js');
    expect(() => trustedScriptURL('data:text/javascript,1', 'smith://app/dashboard')).toThrow();
    expect(() => trustedScriptURL('blob:smith://app/x', 'smith://app/dashboard')).toThrow();
    expect(() => trustedScriptURL('https://example.com/a.js', 'smith://app/dashboard')).toThrow();
  });

  it('lets Sam reach the AI store routes from the app’s scheme', async () => {
    const send = vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const request = chroniclesRequester(send as unknown as typeof fetch, 'smith://app');
    await request({ method: 'GET', path: '/api/ai/records' } as Parameters<typeof request>[0]);
    expect((send.mock.calls[0] as unknown[])[0]).toBe('/api/ai/records');
    await expect(request({ method: 'GET', path: '/api/entries' } as Parameters<typeof request>[0])).rejects.toThrow();
  });
});

describe('in a browser (no Smith)', () => {
  it('NativeAppBridge does nothing: no route reports, links and window.open as they are', () => {
    const postMessage = vi.fn();
    (window as unknown as { webkit?: unknown }).webkit = { messageHandlers: { smith: { postMessage } } };
    const pageOpen = window.open;
    try {
      const view = app();
      expect(window.open).toBe(pageOpen);
      expect(clickPrevented(view.getByText('988'))).toBe(false);
      expect(postMessage).not.toHaveBeenCalled();
    } finally {
      delete (window as unknown as { webkit?: unknown }).webkit;
    }
  });
});
