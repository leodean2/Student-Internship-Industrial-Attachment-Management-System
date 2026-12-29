export interface OrgApplicationDto {
  id: string;
  status: string;
  claimedByMe: boolean;
  organization: { id: string; name: string };
  student: { name: string; university: string | null; course: string | null; yearOfStudy: number | null };
  claimedAt: string | null;
  declinedAt: string | null;
  declineReason: string | null;
  attachmentId: string | null;
  createdAt: string;
  updatedAt: string;
}

export function orgActionsFor(status: string, claimedByMe: boolean) {
  return {
    claim: status === "APPROVED",
    decide: status === "CLAIMED" && claimedByMe,
  };
}

export function acceptDateIssue(startDate: string, endDate: string): string | null {
  if (!startDate || !endDate) return "Choose both dates.";
  if (endDate <= startDate) return "The end date must be after the start date.";
  return null;
}
