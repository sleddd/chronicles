import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { messageTime, messagesFromStoredTurns, type ChatMessage } from '@/components/organisms/chat/chatMessages';
import { ChatMessageList, type ChatListActions } from '@/components/organisms/chat/ChatMessageList';

const noop = () => {};
const actions: ChatListActions = {
  react: noop, hear: noop, stopSpeaking: noop, regenerate: noop, editLast: noop, deleteLast: noop,
  putInMessageBox: noop, openEntry: noop, openSettings: noop, showReply: noop, takeBreak: noop,
};

describe('a chat bubble’s time', () => {
  const now = new Date(2026, 11, 21, 15, 0).getTime();

  it('is the time today, with the day on another day and the year in another year', () => {
    expect(messageTime(new Date(2026, 11, 21, 13, 47).getTime(), now)).toBe('01:47 PM');
    expect(messageTime(new Date(2026, 11, 20, 9, 5).getTime(), now)).toBe('Dec 20, 09:05 AM');
    expect(messageTime(new Date(2025, 11, 31, 23, 10).getTime(), now)).toBe('Dec 31, 2025, 11:10 PM');
  });

  it('a stored conversation’s messages keep when they were said', () => {
    const [mine, reply] = messagesFromStoredTurns([
      { id: 'b', seq: 2, role: 'assistant', content: 'Rain walks are underrated.', createdAt: '2026-12-21T13:48:00.000Z' },
      { id: 'a', seq: 1, role: 'person', content: 'Off to the coffee shop', createdAt: '2026-12-21T13:47:00.000Z' },
    ]);
    expect(mine.at).toBe(Date.parse('2026-12-21T13:47:00.000Z'));
    expect(reply.at).toBe(Date.parse('2026-12-21T13:48:00.000Z'));
  });

  it('shows beside their message and beside a reply, never on a note', () => {
    const at = Date.now();
    const messages: ChatMessage[] = [
      { id: 1, role: 'user', text: 'We might as well enjoy the rain', at },
      { id: 2, role: 'assistant', text: 'Rain walks are underrated.', at },
      { id: 3, role: 'note', text: 'Reminder: Sam is an AI.' },
    ];
    const { container } = render(
      <ChatMessageList messages={messages} canHear={false} latestReplyId={null} canRegenerate={false} canEdit={false}
        confirmDelete={false} speakingTag={null} estimateNutrition={false} actions={actions} />,
    );
    const times = container.querySelectorAll('time');
    expect(times).toHaveLength(2);
    expect(times[0].textContent).toBe(messageTime(at));
    expect(times[0].getAttribute('dateTime')).toBe(new Date(at).toISOString());
    // Their time sits before their bubble (on the left); the reply's after it (on the right)
    expect(times[0].nextElementSibling?.textContent).toBe('We might as well enjoy the rain');
    expect(times[1].previousElementSibling?.textContent).toContain('Rain walks are underrated.');
    expect(screen.getByText('Reminder: Sam is an AI.')).toBeInTheDocument();
  });
});
