export type PeriodState =
  | "NOT_STARTED"
  | "NOT_WRITTEN"
  | "DRAFT"
  | "SUBMITTED"
  | "REVIEWED"
  | "NEEDS_REVISION";

export interface PeriodOverview {
  periodNumber: number;
  startDate: string;
  endDate: string;
  deadline: string;
  state: PeriodState;
  missing: boolean;
  late: boolean;
  verified: boolean;
  versionCount: number;
}

export interface PeriodsOverview {
  attachmentId: string;
  reportingPeriodLengthDays: number;
  submissionDeadlineOffsetDays: number;
  periods: PeriodOverview[];
}

export function periodLabel(periodNumber: number): string {
  return `Period ${periodNumber}`;
}

export function periodStateLabel(state: PeriodState): string {
  const labels: Record<PeriodState, string> = {
    NOT_STARTED: "Not started",
    NOT_WRITTEN: "Not written",
    DRAFT: "Draft",
    SUBMITTED: "Submitted",
    REVIEWED: "University reviewed",
    NEEDS_REVISION: "Needs revision",
  };
  return labels[state] ?? state;
}
