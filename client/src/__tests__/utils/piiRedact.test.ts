import { describe, it, expect } from 'vitest';
import { PiiRedactor, namesFromList } from '../../utils/piiRedact';

describe('PiiRedactor', () => {
  it('replaces contact details and puts them back', () => {
    const r = new PiiRedactor();
    const text = 'Email sam.lee@example.com or call (503) 555-1234, see https://example.com/me, server 192.168.1.20';
    const out = r.redact(text);
    expect(out).not.toMatch(/example\.com|555-1234|192\.168/);
    expect(out).toContain('[EMAIL_1]');
    expect(out).toContain('[PHONE_1]');
    expect(out).toContain('[LINK_1]');
    expect(out).toContain('[IP_1]');
    expect(r.restore(out)).toBe(text);
  });

  it('replaces ID, card and account numbers', () => {
    const r = new PiiRedactor();
    const out = r.redact('SSN 123-45-6789, card 4111 1111 1111 1111, account number 12345678, passport no. X1234567');
    expect(out).not.toMatch(/6789|4111|12345678|X1234567/);
    expect(out).toContain('[SSN_1]');
    expect(out).toContain('[CARD_1]');
    expect(out).toContain('[ACCOUNT_1]');
    expect(out).toContain('[ID_1]');
  });

  it('replaces street addresses', () => {
    const r = new PiiRedactor();
    const out = r.redact('Meet at 1234 NW Glisan Street, Apt 5, Portland, OR 97209 then PO Box 42');
    expect(out).not.toMatch(/Glisan|97209|Box 42/);
    expect(r.restore(out)).toContain('1234 NW Glisan Street');
  });

  it('leaves everyday numbers, dates and toll-free helplines', () => {
    const r = new PiiRedactor();
    const text = 'On 2026-12-17 at 7:30 I ate 450 kcal, slept 7 h, ran 3 mi. Call 988 or 1-800-422-4453 or 866-662-1235.';
    expect(r.redact(text)).toBe(text);
    expect(r.size).toBe(0);
  });

  it('replaces listed names with one placeholder each, whole names and their parts', () => {
    const r = new PiiRedactor(['Sam Lee', 'Olivia']);
    const out = r.redact('Lunch with Sam Lee. sam lee paid. Sam was late; Olivia may join.');
    expect(out).toBe('Lunch with [PERSON_1]. [PERSON_1] paid. [PERSON_2] was late; [PERSON_3] may join.');
    expect(r.restore(out)).toBe('Lunch with Sam Lee. Sam Lee paid. Sam was late; Olivia may join.');
  });

  it('matches a one-word name only as written, so ordinary words stay', () => {
    const r = new PiiRedactor(['May', 'Will']);
    expect(r.redact('I may call; it will rain. May said Will is fine.'))
      .toBe('I may call; it will rain. [PERSON_1] said [PERSON_2] is fine.');
  });

  it('uses the same placeholder across calls on one redactor', () => {
    const r = new PiiRedactor(['Jo']);
    expect(r.redact('Jo')).toBe('[PERSON_1]');
    expect(r.redact('ask Jo')).toBe('ask [PERSON_1]');
  });

  it('restores placeholders the model wrote without brackets, and escapes for JSON', () => {
    const r = new PiiRedactor(['Dr. "Ray" Patel']);
    r.redact('See Dr. "Ray" Patel');
    expect(r.restore('Ask PERSON_1')).toBe('Ask Dr. "Ray" Patel');
    const json = r.restore('{"title":"Call [PERSON_1]"}', true);
    expect(JSON.parse(json).title).toBe('Call Dr. "Ray" Patel');
  });

  it('leaves unknown placeholders alone', () => {
    const r = new PiiRedactor();
    expect(r.restore('[PERSON_9]')).toBe('[PERSON_9]');
  });
});

describe('namesFromList', () => {
  it('reads attendees written in the usual ways', () => {
    expect(namesFromList('Sarah (manager), Sam and Jo; Alex Kim')).toEqual(['Sarah', 'Sam', 'Jo', 'Alex Kim']);
  });
});
