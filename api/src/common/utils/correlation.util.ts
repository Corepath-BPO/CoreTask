/**
 * A broadcast payload carrying the writer's correlation id, when it sent one.
 *
 * The tab that made a change finds its own id on the echo and skips reading
 * everything again for something its response already gave it. Without it on
 * the older `task:*` events, every edit was refetched two and three times over
 * by the tab that made it.
 */
export function withCorrelation<T extends object>(
  payload: T,
  correlationId: string | undefined,
): T & { correlationId?: string } {
  return correlationId ? { ...payload, correlationId } : payload;
}
