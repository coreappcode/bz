import { describe, it, expect } from 'vitest';
import { buildVoucherListPayload } from './repository';
import type { VoucherListFilters } from './types';

const base: VoucherListFilters = {
  page: 1,
  limit: 20,
  sort: 'createdAt',
  order: 'desc',
};

describe('buildVoucherListPayload', () => {
  it('sends status as the first array element as a plain string', () => {
    const p = buildVoucherListPayload({ ...base, status: ['ACTIVE'] });
    expect(p.status).toBe('ACTIVE');
    expect(typeof p.status).toBe('string');
  });

  it('omits status when the array is empty', () => {
    const p = buildVoucherListPayload({ ...base, status: [] });
    expect(p).not.toHaveProperty('status');
  });

  it('omits status when the value is an empty string', () => {
    const p = buildVoucherListPayload({ ...base, status: [''] as any });
    expect(p).not.toHaveProperty('status');
  });

  it('sends type as the first array element as a plain string', () => {
    const p = buildVoucherListPayload({ ...base, type: ['PERCENTAGE'] });
    expect(p.type).toBe('PERCENTAGE');
  });

  it('omits type when the array is empty', () => {
    const p = buildVoucherListPayload({ ...base, type: [] });
    expect(p).not.toHaveProperty('type');
  });

  it('omits campaign when empty', () => {
    const p = buildVoucherListPayload({ ...base, campaign: '' });
    expect(p).not.toHaveProperty('campaign');
  });

  it('omits search when empty', () => {
    const p = buildVoucherListPayload({ ...base, search: '' });
    expect(p).not.toHaveProperty('search');
  });

  it('maps sort createdAt to created_at', () => {
    const p = buildVoucherListPayload({ ...base, sort: 'createdAt' });
    expect(p.sort).toBe('created_at');
  });

  it('passes known sort keys unchanged', () => {
    for (const sort of ['code', 'name', 'status', 'currency', 'campaign', 'startsAt', 'expiresAt', 'created_at']) {
      const p = buildVoucherListPayload({ ...base, sort });
      expect(p.sort).toBe(sort);
    }
  });

  it('omits unknown sort keys', () => {
    const p = buildVoucherListPayload({ ...base, sort: 'createdAt' as any });
    expect(p.sort).toBe('created_at');
    const p2 = buildVoucherListPayload({ ...base, sort: 'nope' as any });
    expect(p2).not.toHaveProperty('sort');
  });

  it('always includes page, limit and order', () => {
    const p = buildVoucherListPayload(base);
    expect(p.page).toBe(1);
    expect(p.limit).toBe(20);
    expect(p.order).toBe('desc');
  });
});
