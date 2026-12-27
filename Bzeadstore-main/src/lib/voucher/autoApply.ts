export interface AutoApplyGuardState {
  lastCode: string | null;
  done: boolean;
}

export interface AutoApplyInput {
  linkCode: string | null;
  loading: boolean;
  ready: boolean;
  applied: boolean;
}

export interface AutoApplyDecision {
  apply: boolean;
  next: AutoApplyGuardState;
}

/**
 * Pure guard for auto-applying a stored link voucher code.
 *
 * Returns whether the code should be auto-applied now, plus the next guard
 * state. A code is applied at most once (tracked by lastCode/done) and only
 * when there is a link code, the cart is not loading, the selected items are
 * present with resolved prices (ready), and no voucher is already applied.
 * Codes the customer types are never linkCode, so they are never auto-applied.
 */
export function decideAutoApply(input: AutoApplyInput, state: AutoApplyGuardState): AutoApplyDecision {
  if (!input.linkCode || input.loading || !input.ready || input.applied) {
    return { apply: false, next: state };
  }
  if (state.lastCode === input.linkCode && state.done) {
    return { apply: false, next: state };
  }
  return { apply: true, next: { lastCode: input.linkCode, done: true } };
}
