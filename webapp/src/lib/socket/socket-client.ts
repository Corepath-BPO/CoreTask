import { ClientEvent, ServerEvent, SOCKET_NAMESPACE } from '@coretask/contracts';
import { io, type Socket } from 'socket.io-client';

import { env } from '@/app/config/env';

let socket: Socket | null = null;

/** How many times this socket has connected: the first, then every reconnect. */
let connects = 0;

/** A teardown queued by `disconnectSocketSoon`, cancelled by a reconnect. */
let pendingTeardown: ReturnType<typeof setTimeout> | null = null;

/**
 * Connects (or reuses) the realtime socket.
 *
 * The access token is passed in the handshake rather than a query string, so it
 * never lands in a proxy access log. Reconnection re-reads the token via
 * `auth` being a callback, which matters because the token rotates every
 * 15 minutes while a socket may live far longer.
 */
export function connectSocket(getToken: () => string | null): Socket {
  if (pendingTeardown) {
    clearTimeout(pendingTeardown);
    pendingTeardown = null;
  }

  if (socket?.connected) return socket;

  if (!socket) {
    socket = createSocket(getToken);
    connects = 0;
    // Registered before anything else can listen, so a `connect` listener
    // elsewhere already sees this connection counted — see `isReconnect`.
    socket.on('connect', () => {
      connects += 1;
    });
  }

  if (!socket.connected) socket.connect();

  return socket;
}

function createSocket(getToken: () => string | null): Socket {
  return io(`${env.wsUrl}${SOCKET_NAMESPACE}`, {
    autoConnect: false,
    transports: ['websocket', 'polling'],
    // A WebSocket a proxy or tunnel will not carry falls back to polling,
    // rather than leaving the page with no live updates at all.
    tryAllTransports: true,
    withCredentials: true,
    // Never gives up: a network that drops for a minute (a tunnel, a train)
    // comes back live, and the reconnect refetches what was missed.
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1_000,
    reconnectionDelayMax: 10_000,
    auth: (cb: (data: Record<string, unknown>) => void) => cb({ token: getToken() }),
  });
}

/**
 * Whether the connection just made is a *re*connect.
 *
 * A reconnect has to refetch: whatever was broadcast while the socket was down
 * is gone. The first connection does not — the page read everything moments
 * ago — and refetching there read every query on the page twice on each load.
 * For `connect` listeners; true once the socket has connected more than once.
 */
export function isReconnect(): boolean {
  return connects > 1;
}

export function disconnectSocket(): void {
  if (pendingTeardown) {
    clearTimeout(pendingTeardown);
    pendingTeardown = null;
  }
  socket?.removeAllListeners();
  socket?.disconnect();
  socket = null;
}

/**
 * Disconnects on the next tick, unless something connects again first.
 *
 * For unmount cleanup. React's StrictMode unmounts and remounts every component
 * once in development, and an immediate disconnect there closed the socket
 * mid-handshake — the browser logged "WebSocket is closed before the connection
 * is established" — then opened a second one. Deferred, the remount's
 * `connectSocket` cancels the teardown and the first handshake carries on. A
 * real unmount still disconnects, one tick later.
 */
export function disconnectSocketSoon(): void {
  if (pendingTeardown) clearTimeout(pendingTeardown);
  pendingTeardown = setTimeout(disconnectSocket, 0);
}

export function getSocket(): Socket | null {
  return socket;
}

/** Asks the server to add this socket to a workspace room. Membership is re-checked server-side. */
export function joinWorkspaceRoom(workspaceId: string): void {
  socket?.emit(ClientEvent.WORKSPACE_JOIN, { workspaceId });
}

export function leaveWorkspaceRoom(workspaceId: string): void {
  socket?.emit(ClientEvent.WORKSPACE_LEAVE, { workspaceId });
}

/**
 * Joins the room for one project, so a tab watching it is not woken by churn in
 * every other project in the workspace. Membership is re-checked server-side.
 */
export function joinProjectRoom(projectId: string): void {
  socket?.emit(ClientEvent.PROJECT_JOIN, { projectId });
}

export function leaveProjectRoom(projectId: string): void {
  socket?.emit(ClientEvent.PROJECT_LEAVE, { projectId });
}

export { ClientEvent, ServerEvent };
