import { useQuery } from "@tanstack/react-query";
import { ApiError, api } from "../../api/http";

type Json = unknown;

interface ListShape {
  count: number;
  items: Record<string, Json>[];
  truncated?: boolean;
  scannedAttachments?: number;
  scanLimit?: number;
}

const isRecord = (value: Json): value is Record<string, Json> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value);

const isList = (value: Json): value is ListShape =>
  isRecord(value) &&
  typeof value.count === "number" &&
  Array.isArray(value.items);

const humanize = (key: string) =>
  key
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (character) => character.toUpperCase());

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T/;

function formatValue(value: Json): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string" && ISO_DATE.test(value)) {
    return new Date(value).toLocaleDateString();
  }
  return String(value);
}

function ListCard({
  label,
  list,
}: {
  label: string;
  list: ListShape;
}) {
  return (
    <article className="card">
      <h2>
        {label} <span className="badge">{list.count}</span>
      </h2>
      {list.items.length === 0 ? (
        <p className="muted">Nothing here.</p>
      ) : (
        <ul className="rows">
          {list.items.map((item, index) => (
            <li key={index}>
              {Object.entries(item)
                .filter(([, value]) => typeof value !== "object" || value === null)
                .map(([key, value]) => `${humanize(key)}: ${formatValue(value)}`)
                .join(" · ")}
            </li>
          ))}
        </ul>
      )}
      {list.truncated && (
        <p className="muted">More items exist than are shown.</p>
      )}
      {typeof list.scannedAttachments === "number" && (
        <p className="muted">
          Scanned {list.scannedAttachments} of at most{" "}
          {list.scanLimit ?? "?"} active attachments.
        </p>
      )}
    </article>
  );
}

function Section({ label, value }: { label: string; value: Json }) {
  if (isList(value)) return <ListCard label={label} list={value} />;
  if (value === null || value === undefined) {
    return (
      <article className="card">
        <h2>{label}</h2>
        <p className="muted">None</p>
      </article>
    );
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return (
      <article className="card stat">
        <h2>{label}</h2>
        <p className="stat-value">
          {typeof value === "boolean" ? (value ? "Yes" : "No") : value}
        </p>
      </article>
    );
  }
  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.some(([, inner]) => isList(inner))) {
      return (
        <div className="group">
          <h2>{label}</h2>
          <div className="cards">
            {entries.map(([key, inner]) => (
              <Section key={key} label={humanize(key)} value={inner} />
            ))}
          </div>
        </div>
      );
    }
    return (
      <article className="card">
        <h2>{label}</h2>
        <dl className="pairs">
          {entries.map(([key, inner]) => (
            <div key={key}>
              <dt>{humanize(key)}</dt>
              <dd>{formatValue(inner)}</dd>
            </div>
          ))}
        </dl>
      </article>
    );
  }
  return null;
}

export function DashboardPage({
  endpoint,
  title,
}: {
  endpoint: string;
  title: string;
}) {
  const query = useQuery({
    queryKey: ["dashboard", endpoint],
    queryFn: () =>
      api<Record<string, Json>>(
        "GET",
        `/api/v1/dashboards/${endpoint}`,
      ),
  });

  if (query.isPending) return <p role="status">Loading…</p>;
  if (query.isError) {
    return (
      <p role="alert">
        {query.error instanceof ApiError
          ? query.error.message
          : "Could not load the dashboard."}
      </p>
    );
  }

  return (
    <section>
      <h1>{title}</h1>
      <div className="cards">
        {Object.entries(query.data).map(([key, value]) => (
          <Section key={key} label={humanize(key)} value={value} />
        ))}
      </div>
    </section>
  );
}
