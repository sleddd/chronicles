import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { WellnessPage, type WellnessAnswers } from '@/components/molecules/WellnessPage';

const blank: WellnessAnswers = { sleepQuality: 0, wokeTimes: null, energy: 0, stress: 0, focus: 0, pain: 0, appetite: 0, social: 0 };
const page = (over: Partial<Parameters<typeof WellnessPage>[0]> = {}) => {
  const props = {
    water: 0, sleep: 0, mood: 0, flow: '' as const, showCycle: true, cycleNote: '', answers: blank,
    trends: { days: 0, sleep: null, mood: null, water: null },
    onWater: vi.fn(), onSleep: vi.fn(), onMood: vi.fn(), onFlow: vi.fn(), onAnswer: vi.fn(), onLogSymptoms: vi.fn(), onOpenHealth: vi.fn(),
    ...over,
  };
  render(<WellnessPage {...props} />);
  return props;
};
const card = (name: string) => within(screen.getByRole('region', { name }));

describe('the wellness check-in as a page', () => {
  it('nothing logged: 0 of 12, each of the four says so, and Trends waits for three days', () => {
    page();
    const side = within(screen.getByRole('complementary', { name: 'Today’s check-in so far' }));
    expect(side.getByText('0 of 12')).toBeInTheDocument();
    expect(card('Water').getByText('0 of 8')).toBeInTheDocument();
    expect(card('Sleep').getByText('Not logged')).toBeInTheDocument();
    expect(screen.queryByText('Nothing today')).toBeNull();
    expect(card('Daily questions').getByText('0 of 8 answered')).toBeInTheDocument();
    expect(side.getByText('After three days of check-ins, sleep, mood and water trends show up here.')).toBeInTheDocument();
  });

  it('water: Log Glass adds one, a glass counts up to it, the last one takes it back', () => {
    const props = page({ water: 3 });
    fireEvent.click(card('Water').getByRole('button', { name: 'Log Glass' }));
    expect(props.onWater).toHaveBeenLastCalledWith(4);
    fireEvent.click(card('Water').getByRole('button', { name: '6 glasses of water' }));
    expect(props.onWater).toHaveBeenLastCalledWith(6);
    fireEvent.click(card('Water').getByRole('button', { name: 'Take back glass 3' }));
    expect(props.onWater).toHaveBeenLastCalledWith(2);
  });

  it('sleep: an hour chip, or Other for any number of hours', () => {
    const props = page();
    fireEvent.click(card('Sleep').getByRole('button', { name: '7 hours' }));
    expect(props.onSleep).toHaveBeenLastCalledWith(7);
    fireEvent.click(card('Sleep').getByRole('button', { name: 'Another number of hours' }));
    const box = card('Sleep').getByRole('spinbutton', { name: 'Hours slept' });
    fireEvent.change(box, { target: { value: '5.5' } });
    fireEvent.submit(box.closest('form')!);
    expect(props.onSleep).toHaveBeenLastCalledWith(5.5);
  });

  it('mood 1 to 5, and the cycle: Period started, its flow, Log symptoms', () => {
    const props = page();
    fireEvent.click(card('Mood').getByRole('button', { name: '4: Good' }));
    expect(props.onMood).toHaveBeenLastCalledWith(4);
    fireEvent.click(card('Cycle').getByRole('button', { name: 'Period started' }));
    expect(props.onFlow).toHaveBeenLastCalledWith('medium');
    fireEvent.click(card('Cycle').getByRole('button', { name: 'Log symptoms' }));
    expect(props.onLogSymptoms).toHaveBeenCalled();
  });

  it('a daily question saves its answer, and the chosen one tapped again clears it', () => {
    const props = page({ answers: { ...blank, energy: 4 } });
    const questions = card('Daily questions');
    expect(questions.getByText('1 of 8 answered')).toBeInTheDocument();
    fireEvent.click(within(questions.getByRole('group', { name: 'Stress' })).getByRole('button', { name: '5: Very stressed' }));
    expect(props.onAnswer).toHaveBeenLastCalledWith({ stress: 5 });
    fireEvent.click(within(questions.getByRole('group', { name: 'Energy' })).getByRole('button', { name: '4' }));
    expect(props.onAnswer).toHaveBeenLastCalledWith({ energy: 0 });
    fireEvent.click(within(questions.getByRole('group', { name: 'Woke in the night' })).getByRole('button', { name: 'Twice' }));
    expect(props.onAnswer).toHaveBeenLastCalledWith({ wokeTimes: 2, wokeAtNight: true });
  });

  it('counts what is done, leaves Cycle out while cycle tracking is off, and shows the week’s averages', () => {
    page({ water: 2, sleep: 7, mood: 3, showCycle: false, answers: { ...blank, wokeTimes: 0 }, trends: { days: 4, sleep: 7.25, mood: 3.5, water: 6 } });
    const side = within(screen.getByRole('complementary', { name: 'Today’s check-in so far' }));
    expect(side.getByText('4 of 11')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Cycle' })).toBeNull();
    expect(side.getByText('7.3 h a night')).toBeInTheDocument();
    expect(side.getByText('3.5 of 5')).toBeInTheDocument();
  });
});
