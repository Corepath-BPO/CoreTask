/**
 * Outbound HTTP helpers shared by everything that calls another server.
 *
 * `fetch` has no timeout of its own, and a request that hangs would occupy a
 * queue worker until the process restarts.
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  /** Names the other side in the timeout error: "Microsoft Graph", "The endpoint". */
  describe = 'The server',
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`${describe} did not respond within ${timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What an API said was wrong, from its error body: "No such number (21211)".
 *
 * Reads `{ message, code }`, on its own (Twilio) or under `error` (Microsoft
 * Graph). Anything else is given back as it came.
 */
export function apiErrorText(body: string): string {
  try {
    const parsed = JSON.parse(body) as ApiErrorBody & { error?: ApiErrorBody };
    const { message, code } = parsed.error ?? parsed;
    if (typeof message === 'string' && message.trim() !== '') {
      return `${message.trim().replace(/\.$/, '')}${code ? ` (${code})` : ''}`;
    }
  } catch {
    // Not JSON, or cut short.
  }
  return body;
}

interface ApiErrorBody {
  message?: unknown;
  code?: string | number;
}

/**
 * Error bodies are the only useful diagnostic when a call fails, but they must
 * never take the process down with a parse error on top of the original
 * failure. Truncated because they can be long and end up in logs.
 */
export async function safeBody(response: Response, limit = 500): Promise<string> {
  try {
    return (await response.text()).slice(0, limit);
  } catch {
    return '<unreadable response body>';
  }
}
