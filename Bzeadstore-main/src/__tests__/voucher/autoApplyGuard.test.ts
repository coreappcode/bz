import { describe, it, expect } from 'vitest';

import { decideAutoApply, type AutoApplyGuardState } from '../../lib/voucher/autoApply';

const initial: AutoApplyGuardState = { lastCode: null, done: false };

function baseInput(overrides: Partial<Parameters<typeof decideAutoApply>[0]> = {}) {
  return { linkCode: 'SAVE10', loading: false, ready: true, applied: false, ...overrides };
}

describe('decideAutoApply guard', () => {
  it('does not apply when there is no link code', () => {
    const { apply, next } = decideAutoApply(baseInput({ linkCode: null }), initial);
    expect(apply).toBe(false);
    expect(next).toBe(initial);
  });

  it('does not apply while the cart is loading', () => {
    const { apply } = decideAutoApply(baseInput({ loading: true }), initial);
    expect(apply).toBe(false);
  });

  it('does not apply while the selected items are empty or prices unresolved', () => {
    const { apply: notReady } = decideAutoApply(baseInput({ ready: false }), initial);
    expect(notReady).toBe(false);

    const { apply: ready } = decideAutoApply(baseInput({ ready: true }), initial);
    expect(ready).toBe(true);
  });

  it('does not apply when a voucher is already applied', () => {
    const { apply } = decideAutoApply(baseInput({ applied: true }), initial);
    expect(apply).toBe(false);
  });

  it('applies once for a valid stored link code', () => {
    const { apply, next } = decideAutoApply(baseInput(), initial);
    expect(apply).toBe(true);
    expect(next).toEqual({ lastCode: 'SAVE10', done: true });
  });

  it('does not re-apply the same code (once per code)', () => {
    const state: AutoApplyGuardState = { lastCode: 'SAVE10', done: true };
    const { apply } = decideAutoApply(baseInput(), state);
    expect(apply).toBe(false);
  });

  it('applies again for a different link code', () => {
    const state: AutoApplyGuardState = { lastCode: 'SAVE10', done: true };
    const { apply, next } = decideAutoApply(baseInput({ linkCode: 'NEW20' }), state);
    expect(apply).toBe(true);
    expect(next).toEqual({ lastCode: 'NEW20', done: true });
  });
});
