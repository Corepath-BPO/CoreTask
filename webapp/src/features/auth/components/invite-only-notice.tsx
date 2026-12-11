import { MailPlus } from 'lucide-react';

import { cn } from '@/lib/utils';

import { EARLY_ACCESS_EMAIL } from '../lib/signup';

/**
 * What an invite-only server says in place of "anyone can sign up": on the
 * register page, and when the API refuses a sign-up with SIGNUP_CLOSED.
 */
export function InviteOnlyNotice({ className }: { className?: string }) {
  return (
    <div
      role="status"
      className={cn(
        'flex items-start gap-2 rounded-md border border-border bg-muted/50 px-3 py-2.5 text-sm',
        className,
      )}
    >
      <MailPlus className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="space-y-1">
        <p className="font-medium text-foreground">CoreTask is invite-only right now</p>
        <p className="text-muted-foreground">
          New accounts are by invitation. Ask a workspace admin to invite you, or{' '}
          <EarlyAccessLink />.
        </p>
      </div>
    </div>
  );
}

/** "request early access", as a letter to the address that answers them. */
export function EarlyAccessLink({ children = 'request early access' }: { children?: string }) {
  return (
    <a
      href={`mailto:${EARLY_ACCESS_EMAIL}?subject=${encodeURIComponent('CoreTask early access')}`}
      className="font-medium text-foreground underline-offset-4 hover:underline"
    >
      {children}
    </a>
  );
}
