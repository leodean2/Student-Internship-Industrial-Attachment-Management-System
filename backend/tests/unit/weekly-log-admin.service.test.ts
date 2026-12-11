import { describe, expect, it, vi } from "vitest";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { WeeklyLogAdminService } from "../../src/modules/weekly-log/weekly-log-admin.service";

const admin = {
  userId: "u1",
  status: "ACTIVE",
  roles: new Set(["ADMIN"]),
  profileIds: { organizationSupervisor: [] },
} as unknown as ActorContext;
const student = {
  userId: "u2",
  status: "ACTIVE",
  roles: new Set(["STUDENT"]),
  profileIds: { organizationSupervisor: [], student: "s1" },
} as unknown as ActorContext;

const attachment = {
  id: "a1",
  studentId: "s1",
  status: "ACTIVE",
  startDate: new Date("2026-01-05T00:00:00.000Z"),
  endDate: new Date("2026-03-29T00:00:00.000Z"),
  reportingPeriodLengthDays: 7,
  organization: { name: "Org" },
  universitySupervisor: null,
  student: { registrationNumber: "R1", course: "IT", yearOfStudy: 3, user: { name: "Student" } },
};

const draft = {
  id: "l2",
  attachmentId: "a1",
  periodNumber: 2,
  status: "DRAFT",
  orgVerifiedAt: null,
  createdAt: new Date("2026-01-13T00:00:00.000Z"),
  activities: "SECRET DRAFT TEXT",
  skillsLearned: null,
  challenges: null,
  reflection: null,
  reviewedById: null,
  revisionComment: null,
  updatedAt: new Date("2026-01-13T00:00:00.000Z"),
  versions: [],
};

function setup() {
  const repo = {
    findAttachmentForAdmin: vi.fn().mockResolvedValue(attachment),
    getDeadlineOffsetDays: vi.fn().mockResolvedValue(2),
    findLog: vi.fn().mockResolvedValue(draft),
    listLogs: vi.fn().mockResolvedValue([draft]),
    listForAdmin: vi.fn().mockResolvedValue([{ ...draft, attachment }]),
  };
  const service = new WeeklyLogAdminService({
    repo: repo as never,
    runTx: ((fn: (tx: never) => unknown) => fn({} as never)) as never,
    now: async () => new Date("2026-02-01T00:00:00.000Z"),
  });
  return { repo, service };
}

describe("WeeklyLogAdminService", () => {
  it("refuses a non-admin", async () => {
    const { repo, service } = setup();
    await expect(service.get(student, "a1", 2)).rejects.toThrow();
    expect(repo.findLog).not.toHaveBeenCalled();
  });

  it("shows a draft state without its content", async () => {
    const view = await setup().service.get(admin, "a1", 2);
    expect(view.status).toBe("DRAFT");
    expect(view.versions).toEqual([]);
    expect(JSON.stringify(view)).not.toContain("SECRET");
  });

  it("lists summaries without content", async () => {
    const items = await setup().service.list(admin, { limit: 21 });
    expect(items).toHaveLength(1);
    expect(JSON.stringify(items)).not.toContain("SECRET");
  });

  it("returns not found for a period with no log", async () => {
    const { repo, service } = setup();
    repo.findLog.mockResolvedValue(null);
    await expect(service.get(admin, "a1", 3)).rejects.toThrow("Weekly log not found.");
  });

  it("derives missing periods, including ones never written", async () => {
    const { periods } = await setup().service.periods(admin, "a1");
    expect(periods[1]).toMatchObject({ state: "DRAFT", missing: true });
    expect(periods[2]).toMatchObject({ state: "NOT_WRITTEN", missing: true });
    expect(periods.at(-1)).toMatchObject({ state: "NOT_STARTED", missing: false });
  });
});
