import { ServerEvent } from '@coretask/contracts';
import { useEffect } from 'react';
import { toast } from 'sonner';

import { useProjectAccessRealtime } from '@/features/projects/hooks/use-project-access-realtime';
import { useAutomationRealtime } from '@/features/work-items/hooks/use-automation-realtime';
import { isOwnChange } from '@/features/work-items/lib/correlation';
import { useActiveWorkspace } from '@/features/workspaces/hooks/use-workspaces';
import { getAccessToken } from '@/lib/api/client';
import { queryClient } from '@/lib/api/query-client';
import { refreshSoon, workChangeFilters } from '@/lib/api/work-refresh';
import {
  connectSocket,
  disconnectSocket,
  disconnectSocketSoon,
  getSocket,
  isReconnect,
  joinWorkspaceRoom,
  leaveWorkspaceRoom,
} from '@/lib/socket/socket-client';
import { useIsAuthenticated } from '@/stores/auth.store';

interface NotificationPayload {
  id: string;
  title: string;
  body: string | null;
}

/**
 * Owns the realtime connection for the authenticated part of the app.
 *
 * Renders nothing — it exists so socket lifetime is tied to the session, and so
 * no component has to remember to disconnect.
 */
export function SocketProvider({ children }: { children: React.ReactNode }) {
  const isAuthenticated = useIsAuthenticated();
  const { workspace } = useActiveWorkspace();
  const workspaceId = workspace?.id;

  useEffect(() => {
    if (!isAuthenticated) {
      disconnectSocket();
      return;
    }

    const socket = connectSocket(getAccessToken);

    const onNotification = (payload: NotificationPayload) => {
      toast(payload.title, { description: payload.body ?? undefined });

      /*
       * A toast is not the inbox. Without this the bell badge and an open Inbox
       * page keep showing the count from the last fetch, and the notification
       * that just arrived is nowhere except a toast that disappears.
       *
       * Invalidated by the bare prefix, which covers every workspace's key and
       * both the dropdown's and the inbox's. That is not as broad as it looks:
       * TanStack refetches only *active* queries, so this touches what is on
       * screen and nothing else.
       *
       * Safe against the refetch loop that caused the earlier 429 storm,
       * because this fires on a socket event rather than on render — no amount
       * of re-rendering can trigger it.
       */
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    };

    /*
     * Any task change refreshes every representation of it.
     *
     * The Board and the List read the same tasks through different queries, so
     * moving a card on one left the other showing the old arrangement until
     * something else happened to refetch. Automations make that worse: a rule
     * reassigns a task seconds after the move, and nothing on screen knows.
     *
     * Every family that keeps rows is refreshed — `tasks`, `work-items`, the
     * older `project-views` rows — and the projects' task counts, which the
     * header and Overview show. Editing through the task endpoints emits only
     * `TASK_UPDATED`, so without `work-items` a second person watching the
     * Board saw the old value for as long as they left the page open. Not the
     * saved views, field metadata or stars under the same prefixes: no task
     * edit changes those, and they were a third of every refetch.
     *
     * This tab's own change is skipped: its mutation has already written the
     * answer into the cache and refreshed after it. The echo usually lands
     * before the HTTP response does, and refreshing on it as well read the
     * whole project two and three times per edit, each read slowing the others.
     * Somebody else's change is refreshed once per burst (`refreshSoon`): one
     * write arrives as two or three events, here and in the project's room.
     */
    const onTaskChanged = (payload?: { correlationId?: string }) => {
      if (isOwnChange(payload?.correlationId)) return;
      refreshSoon(workChangeFilters());
    };

    const TASK_EVENTS = [
      ServerEvent.TASK_CREATED,
      ServerEvent.TASK_UPDATED,
      ServerEvent.TASK_MOVED,
      ServerEvent.TASK_ARCHIVED,
    ];

    /*
     * A project made, renamed, archived or made private by somebody else
     * should show up on the browse page and in every picker without a reload.
     * Only active queries refetch, so a tab on a task list pays nothing.
     */
    const onProjectChanged = () => {
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
    };

    const PROJECT_EVENTS = [
      ServerEvent.PROJECT_CREATED,
      ServerEvent.PROJECT_UPDATED,
      ServerEvent.PROJECT_ARCHIVED,
      ServerEvent.PROJECT_RESTORED,
    ];

    socket.on(ServerEvent.NOTIFICATION_CREATED, onNotification);
    for (const event of TASK_EVENTS) socket.on(event, onTaskChanged);
    for (const event of PROJECT_EVENTS) socket.on(event, onProjectChanged);

    return () => {
      socket.off(ServerEvent.NOTIFICATION_CREATED, onNotification);
      for (const event of TASK_EVENTS) socket.off(event, onTaskChanged);
      for (const event of PROJECT_EVENTS) socket.off(event, onProjectChanged);
    };
  }, [isAuthenticated]);

  // Being added to or removed from a private project, or a privacy flip: the
  // caches and, when a tab is on the project, the page itself.
  useProjectAccessRealtime(isAuthenticated ? workspaceId : undefined);

  // A rule's change to a task, on whatever screen the task is open.
  useAutomationRealtime(isAuthenticated ? workspaceId : undefined);

  /*
   * Room membership follows the workspace switcher — and every reconnect.
   *
   * Rooms are per-connection, so a dropped socket comes back in none of them.
   * This effect's dependencies are the workspace and the session, neither of
   * which changes when the network blips, so the room was joined once and never
   * again: close a laptop lid, and the tab looked healthy while silently
   * receiving nothing about tasks, sections, comments or tickets for the rest
   * of its life.
   *
   * The refetch matters as much as the rejoin. Events sent while the socket was
   * down are gone — nothing replays them — so rejoining without refetching
   * leaves the screen confidently wrong until the next edit happens to arrive.
   * Only on a *re*connect, though: the first connection comes a moment after
   * the page read everything, and refetching there read it all twice.
   */
  useEffect(() => {
    if (!isAuthenticated || !workspaceId) return;

    const socket = getSocket();

    const rejoin = () => {
      joinWorkspaceRoom(workspaceId);
      if (isReconnect()) void queryClient.invalidateQueries();
    };

    joinWorkspaceRoom(workspaceId);
    socket?.on('connect', rejoin);

    return () => {
      socket?.off('connect', rejoin);
      leaveWorkspaceRoom(workspaceId);
    };
  }, [isAuthenticated, workspaceId]);

  // Tear the connection down when the whole app unmounts — deferred, so the
  // remount StrictMode rehearses in development cancels it instead of closing
  // the socket mid-handshake.
  useEffect(() => disconnectSocketSoon, []);

  return <>{children}</>;
}
