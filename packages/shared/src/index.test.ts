import { describe, expect, it } from 'vitest';
import { agingBucket, dueDateFromTerms, rateTotalCents, rateTotalMatches } from '../src/index';

describe('shared business rules', () => {
  it('rate total is line haul + fuel surcharge + accessorials', () => {
    expect(rateTotalCents(100_000, 25_000, 5_000)).toBe(130_000);
    expect(rateTotalMatches(100_000, 25_000, 5_000, 130_000)).toBe(true);
    expect(rateTotalMatches(100_000, 25_000, 5_000, 129_999)).toBe(false);
  });

  it('due date is the issue date plus payment terms', () => {
    const due = dueDateFromTerms(new Date('2026-12-01T00:00:00Z'), 30);
    expect(due.toISOString()).toBe('2026-12-31T00:00:00.000Z');
  });

  it('aging buckets follow the 0-30 / 31-45 / 46-60 / 60+ bands', () => {
    const ref = new Date('2026-12-31T00:00:00Z');
    expect(agingBucket(new Date('2026-12-31T00:00:00Z'), ref)).toBe('current');
    expect(agingBucket(new Date('2026-12-01T00:00:00Z'), ref)).toBe('0-30');
    expect(agingBucket(new Date('2026-11-20T00:00:00Z'), ref)).toBe('31-45');
    expect(agingBucket(new Date('2026-11-01T00:00:00Z'), ref)).toBe('46-60');
    expect(agingBucket(new Date('2026-09-01T00:00:00Z'), ref)).toBe('60+');
  });
});
