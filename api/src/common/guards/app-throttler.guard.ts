import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

import type { RequestWithUser } from '../types/api.types';

/**
 * Rate limiting keyed by API key when one authenticated the request, and by
 * the token of an incoming webhook's URL.
 *
 * The default tracker is the client IP, which would let one busy integration
 * throttle every other tool behind the same NAT — and let it exhaust the
 * browser users' allowance too. Runs after `JwtAuthGuard`, which is what puts
 * `request.user` in place.
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    const user = (req as unknown as RequestWithUser).user;

    if (user?.apiKey) {
      return `api-key:${user.apiKey.id}`;
    }

    // An incoming webhook's URL is its own credential, and the tools that
    // post to one share a few servers' addresses: one busy URL must not
    // throttle another, nor the people behind the same address.
    const hookToken = (req as { params?: Record<string, unknown> }).params?.['hookToken'];
    if (typeof hookToken === 'string' && hookToken) {
      return `inbound-webhook:${hookToken}`;
    }

    return super.getTracker(req);
  }
}
