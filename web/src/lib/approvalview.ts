// Display helpers for approval requests.
import type { ApprovalStatus } from './api';

export type StepState = 'approved' | 'rejected' | 'returned' | 'current' | 'upcoming';

/** Where one step of the chain stands, for the progress stepper. */
export function stepState(
  s: { index: number; mode: 'any' | 'all'; approvers: { decision: string }[] },
  currentStep: number,
  status: ApprovalStatus | string,
): StepState {
  const d = s.approvers.map((a) => a.decision);
  if (d.includes('rejected')) return 'rejected';
  if (d.includes('returned')) return 'returned';
  const done = s.mode === 'all' ? d.length > 0 && d.every((x) => x === 'approved') : d.includes('approved');
  if (done) return 'approved';
  if (status === 'pending' && s.index === currentStep) return 'current';
  return 'upcoming';
}

/** Badge colour class (.sbadge.<tone>) per request status. */
export const statusTone: Record<ApprovalStatus, string> = {
  pending: 'wait',
  approved: 'ok',
  rejected: 'off',
  returned: 'brand',
  withdrawn: 'mute',
};
