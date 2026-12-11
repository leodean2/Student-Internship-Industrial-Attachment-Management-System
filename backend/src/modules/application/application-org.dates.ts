/** Attachment length cap agreed for 6-C. */
export const MAX_ATTACHMENT_MONTHS = 12;

export interface DateIssue {
  path: string;
  message: string;
}

/** Midnight UTC of the date's UTC day. */
export function utcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/** Adds calendar months in UTC, clamping to the end of a shorter month (Feb 29 + 12 months is Feb 28). */
export function addMonthsUtc(date: Date, months: number): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay)));
}

/**
 * Start no earlier than today (database date), end strictly after start, length at most 12 months.
 * `now` must come from the database clock, never the application clock.
 */
export function attachmentDateIssues(start: Date, end: Date, now: Date): DateIssue[] {
  const issues: DateIssue[] = [];
  const startDay = utcDay(start);
  const endDay = utcDay(end);
  if (startDay.getTime() < utcDay(now).getTime()) {
    issues.push({ path: "startDate", message: "The start date cannot be in the past." });
  }
  if (endDay.getTime() <= startDay.getTime()) {
    issues.push({ path: "endDate", message: "The end date must be after the start date." });
  } else if (endDay.getTime() > addMonthsUtc(startDay, MAX_ATTACHMENT_MONTHS).getTime()) {
    issues.push({
      path: "endDate",
      message: `The attachment cannot be longer than ${MAX_ATTACHMENT_MONTHS} months.`,
    });
  }
  return issues;
}
