import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, api } from "../../api/http";

interface NotificationItem {
  id: string;
  type: string;
  title: string;
  message: string;
  relatedEntityType: string | null;
  relatedEntityId: string | null;
  readAt: string | null;
  createdAt: string;
}

interface NotificationPage {
  items: NotificationItem[];
  nextCursor: string | null;
}

export function NotificationsPage() {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const client = useQueryClient();

  const list = useInfiniteQuery({
    queryKey: ["notifications", "list", unreadOnly],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<NotificationPage>("GET", "/api/v1/notifications", {
        query: {
          limit: 20,
          cursor: pageParam,
          unread: unreadOnly ? "true" : undefined,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  const refresh = () =>
    client.invalidateQueries({ queryKey: ["notifications"] });
  const markOne = useMutation({
    mutationFn: (id: string) =>
      api("POST", `/api/v1/notifications/${id}/read`),
    onSuccess: refresh,
  });
  const markAll = useMutation({
    mutationFn: () =>
      api("POST", "/api/v1/notifications/read-all"),
    onSuccess: refresh,
  });

  const items = list.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <section>
      <h1>Notifications</h1>
      <div className="toolbar">
        <label>
          <input
            type="checkbox"
            checked={unreadOnly}
            onChange={(event) => setUnreadOnly(event.target.checked)}
          />{" "}
          Unread only
        </label>
        <button
          type="button"
          onClick={() => markAll.mutate()}
          disabled={markAll.isPending}
        >
          Mark all as read
        </button>
      </div>

      {list.isPending && <p role="status">Loading…</p>}
      {list.isError && (
        <p role="alert">
          {list.error instanceof ApiError
            ? list.error.message
            : "Could not load notifications."}
        </p>
      )}
      {list.isSuccess && items.length === 0 && (
        <p className="muted">You have no notifications.</p>
      )}

      <ul className="notices">
        {items.map((item) => (
          <li
            key={item.id}
            className={item.readAt ? "notice" : "notice notice-unread"}
          >
            <div>
              <strong>{item.title}</strong>
              <p>{item.message}</p>
              <small className="muted">
                {new Date(item.createdAt).toLocaleString()}
              </small>
            </div>
            {!item.readAt && (
              <button
                type="button"
                onClick={() => markOne.mutate(item.id)}
                disabled={markOne.isPending}
              >
                Mark as read
              </button>
            )}
          </li>
        ))}
      </ul>

      {list.hasNextPage && (
        <button
          type="button"
          onClick={() => void list.fetchNextPage()}
          disabled={list.isFetchingNextPage}
        >
          {list.isFetchingNextPage ? "Loading…" : "Load more"}
        </button>
      )}
    </section>
  );
}
