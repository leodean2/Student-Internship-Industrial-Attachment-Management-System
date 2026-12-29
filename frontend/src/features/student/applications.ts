import type { Tone } from "../../components/StatusBadge";

export type ApplicationStatus =
  | "ADMIN_CREATED" | "DRAFT" | "SUBMITTED" | "UNDER_REVIEW" | "APPROVED"
  | "CLAIMED" | "ACCEPTED" | "REJECTED" | "DECLINED" | "CANCELLED";

export const APPLICATION_LABEL: Record<ApplicationStatus, { label: string; tone: Tone }> = {
  ADMIN_CREATED: { label: "Waiting for your acknowledgement", tone: "warning" },
  DRAFT: { label: "Draft", tone: "neutral" },
  SUBMITTED: { label: "Submitted", tone: "info" },
  UNDER_REVIEW: { label: "Under review", tone: "info" },
  APPROVED: { label: "Approved, waiting for an organization", tone: "info" },
  CLAIMED: { label: "Being considered by the organization", tone: "info" },
  ACCEPTED: { label: "Accepted", tone: "success" },
  REJECTED: { label: "Not approved", tone: "danger" },
  DECLINED: { label: "Declined by the organization", tone: "danger" },
  CANCELLED: { label: "Cancelled", tone: "neutral" },
};

export interface ApplicationDto {
  id: string;
  status: ApplicationStatus;
  organization?: { id: string; name: string } | null;
  attachmentId?: string | null;
  rejectionReason?: string | null;
  declineReason?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApplicationPage {
  items: ApplicationDto[];
  nextCursor: string | null;
}

export function actionsFor(status: ApplicationStatus) {
  return {
    acknowledge: status === "ADMIN_CREATED",
    edit: status === "DRAFT",
    submit: status === "DRAFT",
    cancel: ["DRAFT", "ADMIN_CREATED", "SUBMITTED", "UNDER_REVIEW", "APPROVED"].includes(status),
  };
}
