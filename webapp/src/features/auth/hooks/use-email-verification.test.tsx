import type { AuthUser } from '@coretask/types';
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useEmailVerificationOverdue } from './use-email-verification';

const base = {
  id: 'u1',
  email: 'new@example.com',
  name: 'New Person',
  emailVerified: false,
} as AuthUser;

describe('useEmailVerificationOverdue', () => {
  it('takes the server at its word even when this clock has not reached the deadline', () => {
    const user = {
      ...base,
      emailVerificationDueAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      emailVerificationOverdue: true,
    };
    expect(renderHook(() => useEmailVerificationOverdue(user)).result.current).toBe(true);
  });

  it('is overdue once the deadline has passed', () => {
    const user = { ...base, emailVerificationDueAt: new Date(Date.now() - 1_000).toISOString() };
    expect(renderHook(() => useEmailVerificationOverdue(user)).result.current).toBe(true);
  });

  it('is not overdue inside the grace period, nor once confirmed', () => {
    const waiting = {
      ...base,
      emailVerificationDueAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    };
    expect(renderHook(() => useEmailVerificationOverdue(waiting)).result.current).toBe(false);
    const confirmed = {
      ...base,
      emailVerified: true,
      emailVerificationDueAt: null,
      emailVerificationOverdue: true,
    };
    expect(renderHook(() => useEmailVerificationOverdue(confirmed)).result.current).toBe(false);
  });
});
