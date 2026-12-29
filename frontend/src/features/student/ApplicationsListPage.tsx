import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../../api/http";
import { StatusBadge } from "../../components/StatusBadge";
import { messageFor } from "../../lib/errors";
import { APPLICATION_LABEL, type ApplicationPage } from "./applications";

export function ApplicationsListPage() {
  const list = useInfiniteQuery({
    queryKey: ["student", "applications"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<ApplicationPage>("GET", "/api/v1/applications/mine", { query: { limit: 20, cursor: pageParam } }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <section>
      <h1>Applications</h1>
      <p><Link to="/app/student/applications/new" className="button-link">New application</Link></p>
      {list.isPending && <p role="status">Loading…</p>}
      {list.isError && <p role="alert">{messageFor(list.error)}</p>}
      {list.isSuccess && items.length === 0 && <p className="muted">You have not applied anywhere yet.</p>}
      {items.length > 0 && (
        <table className="table">
          <thead><tr><th>Organization</th><th>Status</th><th>Created</th><th /></tr></thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id}>
                <td>{item.organization?.name ?? "—"}</td>
                <td><StatusBadge {...APPLICATION_LABEL[item.status]} /></td>
                <td>{new Date(item.createdAt).toLocaleDateString()}</td>
                <td><Link to={`/app/student/applications/${item.id}`}>Open</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {list.hasNextPage && <button type="button" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>Load more</button>}
    </section>
  );
}
