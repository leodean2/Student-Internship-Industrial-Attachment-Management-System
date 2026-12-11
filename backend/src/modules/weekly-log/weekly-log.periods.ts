const DAY_MS = 86_400_000;

export interface PeriodSource {
  startDate: Date;
  endDate: Date;
  reportingPeriodLengthDays: number;
}

export interface PeriodWindow {
  periodNumber: number;
  startDate: Date;
  endDate: Date;
  deadline: Date;
}

export function utcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function addDaysUtc(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

export function periodCount(source: PeriodSource): number {
  const start = utcDay(source.startDate).getTime();
  const end = utcDay(source.endDate).getTime();
  const days = Math.round((end - start) / DAY_MS) + 1;
  return Math.max(0, Math.ceil(days / source.reportingPeriodLengthDays));
}

export function periodWindow(
  source: PeriodSource,
  periodNumber: number,
  deadlineOffsetDays: number,
): PeriodWindow | null {
  if (!Number.isInteger(periodNumber) || periodNumber < 1 || periodNumber > periodCount(source)) return null;
  const length = source.reportingPeriodLengthDays;
  const start = addDaysUtc(utcDay(source.startDate), (periodNumber - 1) * length);
  const nominalEnd = addDaysUtc(start, length - 1);
  const attachmentEnd = utcDay(source.endDate);
  const end = nominalEnd.getTime() > attachmentEnd.getTime() ? attachmentEnd : nominalEnd;
  return { periodNumber, startDate: start, endDate: end, deadline: addDaysUtc(end, deadlineOffsetDays) };
}

export function allPeriodWindows(source: PeriodSource, deadlineOffsetDays: number): PeriodWindow[] {
  const windows: PeriodWindow[] = [];
  for (let n = 1; n <= periodCount(source); n += 1) {
    const window = periodWindow(source, n, deadlineOffsetDays);
    if (window) windows.push(window);
  }
  return windows;
}

export function hasStarted(window: PeriodWindow, today: Date): boolean {
  return window.startDate.getTime() <= today.getTime();
}

export function isMissing(window: PeriodWindow, today: Date, hasVersion: boolean): boolean {
  return !hasVersion && window.deadline.getTime() < today.getTime();
}

export function isLate(window: PeriodWindow, firstSubmittedAt: Date | null): boolean {
  return firstSubmittedAt !== null && utcDay(firstSubmittedAt).getTime() > window.deadline.getTime();
}
