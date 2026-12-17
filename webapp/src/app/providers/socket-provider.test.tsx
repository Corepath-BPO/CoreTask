import { ServerEvent } from '@coretask/contracts';
import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { nextCorrelationId } from '@/features/work-items/lib/correlation';
import { queryClient, queryKeys } from '@/lib/api/query-client';

const { socket, reconnect } = vi.hoisted(() => ({
  socket: { on: vi.fn(), off: vi.fn() },
  reconnect: { value: false },
}));

vi.mock('@/lib/socket/socket-client', () => ({
  connectSocket: () => socket,
  disconnectSocket: vi.fn(),
  disconnectSocketSoon: vi.fn(),
  getSocket: () => socket,
  isReconnect: () => reconnect.value,
  joinWorkspaceRoom: vi.fn(),
  leaveWorkspaceRoom: vi.fn(),
}));
vi.mock('@/stores/auth.store', () => ({ useIsAuthenticated: () => true }));
vi.mock('@/features/workspaces/hooks/use-workspaces', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1' } }),
}));
vi.mock('@/features/projects/hooks/use-project-access-realtime', () => ({
  useProjectAccessRealtime: vi.fn(),
}));
vi.mock('@/features/work-items/hooks/use-automation-realtime', () => ({
  useAutomationRealtime: vi.fn(),
}));

import { SocketProvider } from './socket-provider';

const WORKSPACE = 'ws-1';
const rows = queryKeys.workItems.list(WORKSPACE, 'proj-1', {});
const savedViews = queryKeys.projectViews.all(WORKSPACE, 'proj-1');

const handlerFor = (event: string) =>
  socket.on.mock.calls.find(([name]) => name === event)?.[1] as (payload?: unknown) => void;

const isStale = (key: readonly unknown[]) => queryClient.getQueryState(key)?.isInvalidated;

describe('SocketProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reconnect.value = false;
    queryClient.clear();
    for (const key of [rows, savedViews]) queryClient.setQueryData(key, {});
  });

  afterEach(() => queryClient.clear());

  /*
   * The tab that made the change has the answer from its own request; reading
   * the project again for the echo is what made every edit cost two and three
   * full refreshes.
   */
  it('skips the echo of this tab’s own change', () => {
    render(<SocketProvider>{null}</SocketProvider>);

    handlerFor(ServerEvent.TASK_UPDATED)({ id: 't1', correlationId: nextCorrelationId() });

    expect(isStale(rows)).toBe(false);
  });

  it('refreshes the rows, and not the saved views, for somebody else’s change', () => {
    render(<SocketProvider>{null}</SocketProvider>);

    handlerFor(ServerEvent.TASK_UPDATED)({ id: 't1', correlationId: 'another-tab' });

    expect(isStale(rows)).toBe(true);
    expect(isStale(savedViews)).toBe(false);
  });

  it('refreshes for a change with no correlation id, as from a rule or an import', () => {
    render(<SocketProvider>{null}</SocketProvider>);

    handlerFor(ServerEvent.TASK_CREATED)({ id: 't2' });

    expect(isStale(rows)).toBe(true);
  });

  /*
   * The first connection comes right after the page has read everything;
   * refreshing there read it all twice on every page load.
   */
  it('refreshes everything on a reconnect but not on the first connect', () => {
    render(<SocketProvider>{null}</SocketProvider>);
    const onConnect = handlerFor('connect');

    onConnect();
    expect(isStale(savedViews)).toBe(false);

    reconnect.value = true;
    onConnect();
    expect(isStale(savedViews)).toBe(true);
  });
});
