import { describe, expect, it } from 'vitest';
import { firstName, formatDate, formatDateTime, formatKes, formatUsd, initials, ordinal, relativeTime } from '@/components/format';

describe('money formatting', () => {
  it('formats USD with cents by default and whole dollars when asked for integers', () => {
    expect(formatUsd(50)).toBe('$50.00');
    expect(formatUsd(1234.5)).toBe('$1,234.50');
    expect(formatUsd(-5)).toBe('-$5.00');
    expect(formatUsd(50, { whole: true })).toBe('$50');
    expect(formatUsd(0, { whole: true })).toBe('$0');
  });
  it('keeps cents when whole is requested for a non-integer amount', () => {
    expect(formatUsd(50.5, { whole: true })).toBe('$50.50');
  });
  it('treats non-finite amounts as zero instead of printing NaN or Infinity', () => {
    expect(formatUsd(NaN)).toBe('$0.00');
    expect(formatUsd(Infinity, { whole: true })).toBe('$0');
  });
  it('converts a USD amount to KES at the group rate, rounded to whole shillings', () => {
    expect(formatKes(50, 129)).toBe('KES 6,450');
    expect(formatKes(0, 129)).toBe('KES 0');
    expect(formatKes(10.4, 1)).toBe('KES 10');
    expect(formatKes(10.5, 1)).toBe('KES 11');
  });
});

describe('date formatting', () => {
  it('returns an empty string for a missing date', () => {
    expect(formatDate(null)).toBe('');
    expect(formatDate(undefined)).toBe('');
    expect(formatDate('')).toBe('');
    expect(formatDateTime(null)).toBe('');
    expect(formatDateTime(undefined)).toBe('');
  });
  it('formats a plain date as day, short month and year', () => {
    expect(formatDate('2026-11-28')).toBe('28 Nov 2026');
    expect(formatDate('2026-01-05')).toBe('5 Jan 2026');
  });
  it('omits the year when year is false and adds the weekday when asked', () => {
    expect(formatDate('2026-11-28', { year: false })).toBe('28 Nov');
    expect(formatDate('2026-11-28', { weekday: true })).toMatch(/^Sat,? 28 Nov 2026$/);
  });
  it('reads a timestamp in Nairobi time, so late UTC evening rolls over to the next day', () => {
    expect(formatDate('2026-11-28T23:30:00Z')).toBe('29 Nov 2026');
  });
  it('formats a date and time in Nairobi time', () => {
    expect(formatDateTime('2026-11-28T11:05:00Z')).toMatch(/^28 Nov,? 14:05$/);
    expect(formatDateTime('2026-11-28T23:30:00Z')).toMatch(/^29 Nov,? 02:30$/);
  });
});

describe('relative time', () => {
  const now = Date.parse('2026-11-28T12:00:00Z');
  const ago = (ms: number) => new Date(now - ms).toISOString();

  it('says just now for anything under 45 seconds, including timestamps in the future', () => {
    expect(relativeTime(ago(44_000), now)).toBe('just now');
    expect(relativeTime(new Date(now + 60_000).toISOString(), now)).toBe('just now');
  });
  it('switches to minutes at 45 seconds', () => {
    expect(relativeTime(ago(45_000), now)).toBe('1 min ago');
    expect(relativeTime(ago(5 * 60_000), now)).toBe('5 min ago');
  });
  it('switches to hours and then days with singular and plural forms', () => {
    expect(relativeTime(ago(3 * 3_600_000), now)).toBe('3 h ago');
    expect(relativeTime(ago(86_400_000), now)).toBe('1 day ago');
    expect(relativeTime(ago(2 * 86_400_000), now)).toBe('2 days ago');
    expect(relativeTime(ago(6 * 86_400_000), now)).toBe('6 days ago');
  });
  it('falls back to the calendar date from seven days on', () => {
    expect(relativeTime('2026-11-21T12:00:00Z', now)).toBe('21 Nov 2026');
  });
});

describe('ordinals', () => {
  it('uses st, nd and rd for 1, 2 and 3 and th otherwise', () => {
    expect([1, 2, 3, 4].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th']);
    expect(ordinal(7)).toBe('7th');
  });
  it('uses th for the 11, 12 and 13 teens even when they end in 1, 2 or 3', () => {
    expect([11, 12, 13, 111, 112].map(ordinal)).toEqual(['11th', '12th', '13th', '111th', '112th']);
  });
  it('resumes the 1, 2, 3 pattern after the teens and across hundreds', () => {
    expect([21, 22, 23, 101, 102].map(ordinal)).toEqual(['21st', '22nd', '23rd', '101st', '102nd']);
  });
});

describe('names', () => {
  it('takes the first letter of the first and last word, uppercased', () => {
    expect(initials('Wanjiru Kamau')).toBe('WK');
    expect(initials('  grace   wanjiku  ')).toBe('GW');
    expect(initials('Mary Ann Njeri')).toBe('MN');
  });
  it('uses one letter for a single name and nothing for an empty name', () => {
    expect(initials('Mumbi')).toBe('M');
    expect(initials('')).toBe('');
    expect(initials('   ')).toBe('');
  });
  it('returns the first word of a name, ignoring surrounding and repeated spaces', () => {
    expect(firstName('Wanjiru Kamau')).toBe('Wanjiru');
    expect(firstName('  Akinyi   Odhiambo ')).toBe('Akinyi');
    expect(firstName('Mumbi')).toBe('Mumbi');
    expect(firstName('')).toBe('');
  });
});
