import { describe, expect, it } from "vitest";
import {
  allPeriodWindows,
  hasStarted,
  isLate,
  isMissing,
  periodCount,
  periodWindow,
  utcDay,
} from "../../src/modules/weekly-log/weekly-log.periods";

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const source = { startDate: day("2026-12-01"), endDate: day("2027-02-28"), reportingPeriodLengthDays: 7 };

describe("periodCount", () => {
  it("rounds up so the last period may be shorter", () => {
    expect(periodCount(source)).toBe(13);
  });

  it("handles exact multiples and short attachments", () => {
    expect(periodCount({ ...source, endDate: day("2026-12-14") })).toBe(2);
    expect(periodCount({ ...source, endDate: day("2026-12-01") })).toBe(1);
  });
});

describe("periodWindow", () => {
  it("computes the first period and live deadline", () => {
    expect(periodWindow(source, 1, 2)).toEqual({
      periodNumber: 1,
      startDate: day("2026-12-01"),
      endDate: day("2026-12-07"),
      deadline: day("2026-12-09"),
    });
  });

  it("caps the last period at the attachment end", () => {
    expect(periodWindow(source, 13, 2)).toEqual({
      periodNumber: 13,
      startDate: day("2027-02-23"),
      endDate: day("2027-02-28"),
      deadline: day("2027-03-02"),
    });
  });

  it("rejects invalid period numbers and lists all windows", () => {
    for (const n of [0, -1, 14, 1.5, Number.NaN]) expect(periodWindow(source, n, 2)).toBeNull();
    const windows = allPeriodWindows(source, 2);
    expect(windows).toHaveLength(13);
    expect(windows.map((window) => window.periodNumber)).toEqual(Array.from({ length: 13 }, (_, i) => i + 1));
  });
});

describe("derived flags", () => {
  const window = periodWindow(source, 1, 2)!;

  it("opens on the UTC start date", () => {
    expect(hasStarted(window, day("2026-11-30"))).toBe(false);
    expect(hasStarted(window, day("2026-12-01"))).toBe(true);
  });

  it("derives missing only after the deadline and without a version", () => {
    expect(isMissing(window, day("2026-12-09"), false)).toBe(false);
    expect(isMissing(window, day("2026-12-10"), false)).toBe(true);
    expect(isMissing(window, day("2026-12-10"), true)).toBe(false);
  });

  it("derives lateness from the first submission UTC date", () => {
    expect(isLate(window, null)).toBe(false);
    expect(isLate(window, new Date("2026-12-09T23:59:59.000Z"))).toBe(false);
    expect(isLate(window, new Date("2026-12-10T00:00:01.000Z"))).toBe(true);
  });

  it("normalizes timestamps to UTC day", () => {
    expect(utcDay(new Date("2026-12-10T23:30:00.000Z"))).toEqual(day("2026-12-10"));
  });
});
