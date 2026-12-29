import type { Tone } from "../../components/StatusBadge";
import { humanize } from "../../lib/format";

const TONES: Record<string, Tone> = {
  DRAFT: "neutral",
  CANCELLED: "neutral",
  SUBMITTED: "info",
  UNDER_REVIEW: "info",
  APPROVED: "info",
  CLAIMED: "info",
  CONFIRMED: "info",
  ADMIN_CREATED: "warning",
  COMPLETION_PENDING: "warning",
  ACCEPTED: "success",
  ACTIVE: "success",
  COMPLETED: "success",
  REJECTED: "danger",
  DECLINED: "danger",
  ENDED_EARLY: "danger",
};

export const statusBadge = (status: string): { label: string; tone: Tone } => ({
  label: humanize(status),
  tone: TONES[status] ?? "neutral",
});
