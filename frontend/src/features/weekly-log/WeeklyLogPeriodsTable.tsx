import { Link } from "react-router-dom";
import { StatusBadge } from "../../components/StatusBadge";
import { formatDate } from "../../lib/format";
import { statusBadge } from "../shared/status";
import { periodLabel, type PeriodOverview } from "./periods";

interface Props {
  attachmentId: string;
  periods: PeriodOverview[];
  basePath: string;
  canOpen?: (period: PeriodOverview) => boolean;
  openLabel?: string;
  linkFor?: (attachmentId: string, period: PeriodOverview) => string;
}

export function WeeklyLogPeriodsTable({
  attachmentId,
  periods,
  basePath,
  canOpen = () => true,
  openLabel = "Open",
  linkFor,
}: Props) {
  return (
    <table className="table">
      <thead>
        <tr>
          <th>Period</th>
          <th>Dates</th>
          <th>Deadline</th>
          <th>Status</th>
          <th>Versions</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {periods.map((period) => (
          <tr key={period.periodNumber}>
            <td>{periodLabel(period.periodNumber)}</td>
            <td>{formatDate(period.startDate)} to {formatDate(period.endDate)}</td>
            <td>{formatDate(period.deadline)}{period.late ? " (late)" : ""}</td>
            <td>
              <StatusBadge {...statusBadge(period.state)} />
              {period.verified && " · Verified"}
              {period.missing && " · Missing"}
            </td>
            <td>{period.versionCount}</td>
            <td>
              {canOpen(period) ? (
                <Link to={linkFor ? linkFor(attachmentId, period) : `${basePath}/${attachmentId}/${period.periodNumber}`}>{openLabel}</Link>
              ) : (
                "—"
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
