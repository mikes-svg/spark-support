import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

// scripts/ is CommonJS and outside vitest's usual roots; load it the way node does.
const require = createRequire(import.meta.url);
const { inferRecurrence } = require('../../scripts/import-clickup-api.js') as {
  inferRecurrence: (days: string[]) => null | {
    recurrence: Record<string, unknown> | null;
    confidence: string;
    gap: number;
    dates: string[];
  };
};

describe('ClickUp API import: recurrence inference', () => {
  it('does not turn an unrecognised gap into "every N days" (456-day BPP case)', () => {
    const r = inferRecurrence(['2025-10-01', '2026-12-31']);
    expect(r?.gap).toBe(456);
    expect(r?.recurrence).toBeNull();
  });

  it('flags 306-day and 123-day gaps for review instead of guessing', () => {
    expect(inferRecurrence(['2026-02-28', '2026-12-31'])?.recurrence).toBeNull();
    expect(inferRecurrence(['2026-04-20', '2026-08-21', '2026-11-20'])?.recurrence).toBeNull();
  });

  it('still recognises yearly and monthly rhythms', () => {
    expect(inferRecurrence(['2025-12-31', '2026-12-31'])?.recurrence).toEqual({ freq: 'yearly', interval: 1 });
    expect(inferRecurrence(['2026-10-09', '2026-11-09'])?.recurrence).toEqual({
      freq: 'monthly', interval: 1, monthlyMode: 'day-of-month', dayOfMonth: 9,
    });
  });

  it('returns null when there are fewer than two distinct dates', () => {
    expect(inferRecurrence(['2026-12-31'])).toBeNull();
    expect(inferRecurrence([])).toBeNull();
  });
});
