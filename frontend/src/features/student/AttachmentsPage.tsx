import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../../api/http";
import { StatusBadge } from "../../components/StatusBadge";
import { formatDate } from "../../lib/format";
import { messageFor } from "../../lib/errors";
import { statusBadge } from "../shared/status";

export interface StudentAttachmentDto {
  id: string;
  status: string;
  outcome?: string | null;
  startDate: string;
  endDate: string;
  reportingPeriodLengthDays: number;
  organization: { id: string; name: string };
  organizationSupervisorName: string;
  universitySupervisorName: string | null;
  applicationId: string;
  previousAttachmentId: string | null;
  createdAt: string;
  updatedAt: string;
}

export function AttachmentsPage() {
  const list = useInfiniteQuery({
    queryKey: ["student", "attachments"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: StudentAttachmentDto[]; nextCursor: string | null }>(
        "GET",
        "/api/v1/attachments/mine",
        { query: { limit: 20, cursor: pageParam } },
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <section>
      <h1>My attachments</h1>
      {list.isPending && <p role="status">Loading…</p>}
      {list.isError && <p role="alert">{messageFor(list.error)}</p>}
      {list.isSuccess && items.length === 0 && <p className="muted">You do not have an attachment yet.</p>}
      {items.length > 0 && (
        <table className="table">
          <thead><tr><th>Organization</th><th>Status</th><th>Dates</th><th /></tr></thead>
          <tbody>{items.map((item) => (
            <tr key={item.id}>
              <td>{item.organization.name}</td>
              <td><StatusBadge {...statusBadge(item.status)} /></td>
              <td>{formatDate(item.startDate)} to {formatDate(item.endDate)}</td>
              <td><Link to={`/app/student/attachments/${item.id}`}>Open</Link></td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {list.hasNextPage && (
        <button type="button" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>Load more</button>
      )}
    </section>
  );
}
