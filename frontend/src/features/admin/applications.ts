export interface AdminApplicationDto {
  id: string;
  status: string;
  organization?: { id?: string; name?: string } | null;
  student?: unknown;
  attachmentId?: string | null;
  rejectionReason?: string | null;
  declineReason?: string | null;
  cancellationReason?: string | null;
  createdAt: string;
  updatedAt: string;
}

export const APPLICATION_STATUSES = [
  "ADMIN_CREATED", "DRAFT", "SUBMITTED", "UNDER_REVIEW", "APPROVED",
  "CLAIMED", "ACCEPTED", "REJECTED", "DECLINED", "CANCELLED",
] as const;

export function adminActionsFor(status: string) {
  return {
    review: status === "SUBMITTED" || status === "UNDER_REVIEW",
    cancel: ["ADMIN_CREATED", "SUBMITTED", "UNDER_REVIEW", "APPROVED", "CLAIMED"].includes(status),
  };
}
