import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const scheduled = [
  { medicationPostId: 10, medicationName: 'Ibuprofen', dosage: '200 mg', time: '08:00' },
  { medicationPostId: 10, medicationName: 'Ibuprofen', dosage: '200 mg', time: '20:00' },
];
const setTaken = vi.fn(async () => {});
vi.mock('@/hooks/useTodayDoses', () => ({
  DOSES_CHANGED: 'doses-changed',
  useTodayDoses: () => ({ loaded: true, scheduled, isTaken: () => false, setTaken }),
}));
vi.mock('@/hooks/useAsNeededDoses', () => ({ useAsNeededDoses: () => ({ meds: [] }) }));
vi.mock('@/hooks/useSaveCommand', () => ({ useSaveCommand: () => vi.fn() }));
const saveFields = vi.fn(async () => true);
vi.mock('@/hooks/useSaveFields', () => ({ useSaveFields: () => saveFields }));
vi.mock('@/contexts/EncryptionContext', () => ({ useEncryption: () => ({ encryptNewPost: vi.fn() }) }));
const checkIn = { id: 3, content: '', metadata: { _customFields: { date: 'today', waterGlasses: 4 } } };
vi.mock('@/services/wellnessCheckIn', () => ({ findCheckIn: () => checkIn, ensureWellnessTopic: vi.fn() }));

import { ChatLogReview } from '@/components/organisms/ChatLogReview';
import type { LogItem } from '@/utils/chatLog';

describe('ChatLogReview', () => {
  beforeEach(() => vi.clearAllMocks());

  it('gives two lines for one medication two different doses', async () => {
    const items: LogItem[] = [
      { kind: 'took', line: '/took ibuprofen', name: 'ibuprofen' },
      { kind: 'took', line: '/took Ibuprofen 200', name: 'Ibuprofen' },
    ];
    render(<ChatLogReview items={items} estimateNutrition={false} />);
    expect(screen.getByText('Took Ibuprofen (8:00 AM dose)')).toBeTruthy();
    expect(screen.getByText('Took Ibuprofen (8:00 PM dose)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save 2' }));
    await waitFor(() => expect(setTaken).toHaveBeenCalledTimes(2));
    expect(setTaken.mock.calls.map(c => (c as unknown as [{ time: string }])[0].time)).toEqual(['08:00', '20:00']);
  });

  it('puts hours slept on today’s check-in, keeping its other answers', async () => {
    render(<ChatLogReview items={[{ kind: 'slept', line: '/slept 6', hours: 6 }]} estimateNutrition={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save 1' }));
    await waitFor(() => expect(saveFields).toHaveBeenCalledWith(checkIn, { date: 'today', waterGlasses: 4, sleepHours: 6 }));
    expect(await screen.findByText('Saved on today’s check-in.')).toBeTruthy();
  });
});
