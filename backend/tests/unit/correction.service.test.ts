import { describe, expect, it, vi } from "vitest";
import { CorrectionService } from "../../src/modules/correction/correction.service";

const admin = { userId: "admin", status: "ACTIVE", roles: new Set(["ADMIN"]), profileIds: { organizationSupervisor: [] } } as any;
const student = { ...admin, roles: new Set(["STUDENT"]) };
const reason = "Corrected after checking the paperwork.";

function setup() {
  const profile = {
    id: "p1",
    registrationStatus: "CONFIRMED",
    university: "MMU",
    faculty: null,
    department: null,
    course: "IT",
    yearOfStudy: 3,
    phone: null,
    expectedGraduation: null,
  };
  const attachment = {
    id: "a1",
    status: "CONFIRMED",
    organizationId: "o1",
    organizationSupervisorId: "sup1",
    startDate: new Date("2027-01-10T00:00:00Z"),
    endDate: new Date("2027-04-10T00:00:00Z"),
  };
  const repo = {
    lockStudentProfile: vi.fn(async () => ({ ...profile })),
    updateStudentProfile: vi.fn(),
    lockOrganization: vi.fn(async () => ({ id: "o1", name: "Old Name" })),
    updateOrganizationName: vi.fn(),
    lockAttachment: vi.fn(async () => ({ ...attachment })),
    countWeeklyLogs: vi.fn(async () => 0),
    updateAttachmentDates: vi.fn(async () => true),
    lockSupervisorProfileForShare: vi.fn(async () => ({
      id: "sup2",
      organizationId: "o1",
      userId: "u-sup2",
      userStatus: "ACTIVE",
    })),
    reassignOrganizationSupervisor: vi.fn(async () => true),
  };
  const audit = { record: vi.fn() };
  const notifications = {
    emit: vi.fn(),
    attachmentParties: vi.fn(async () => ({
      studentUserId: "u-student",
      universitySupervisorUserId: "u-uni",
      organizationSupervisorUserId: "u-sup1",
    })),
  };
  const service = new CorrectionService({
    repo: repo as any,
    audit,
    notifications: notifications as any,
    runTx: ((fn: any) => fn({})) as any,
    now: async () => new Date("2026-12-24T10:00:00Z"),
  });
  return { repo, audit, notifications, service };
}

describe("authorization", () => {
  it("refuses every correction to a non-admin", async () => {
    const { repo, service } = setup();
    await expect(service.correctStudentProfile(student, "p1", { changes: { course: "CS" }, reason })).rejects.toThrow();
    await expect(service.correctOrganizationName(student, "o1", { name: "New", reason })).rejects.toThrow();
    await expect(service.correctAttachmentDates(student, "a1", { startDate: new Date(), endDate: new Date(), reason })).rejects.toThrow();
    await expect(service.reassignOrganizationSupervisor(student, "a1", { organizationSupervisorProfileId: "sup2", reason })).rejects.toThrow();
    expect(repo.lockStudentProfile).not.toHaveBeenCalled();
    expect(repo.lockAttachment).not.toHaveBeenCalled();
  });
});

describe("student profile correction", () => {
  it("updates only changed fields and audits names and reason without values", async () => {
    const { repo, audit, service } = setup();
    const result = await service.correctStudentProfile(admin, "p1", {
      changes: { course: "Computer Science", phone: "+254712345678", university: "MMU" },
      reason,
    });
    expect(result.changedFields).toEqual(["course", "phone"]);
    expect(repo.updateStudentProfile.mock.calls[0]![2]).toEqual({ course: "Computer Science", phone: "+254712345678" });
    expect(audit.record.mock.calls[0]![1]).toMatchObject({
      action: "STUDENT_PROFILE_CORRECTED",
      metadata: { fields: ["course", "phone"], reason },
    });
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain("+254712345678");
  });

  it("writes nothing when nothing changes", async () => {
    const { repo, audit, service } = setup();
    const result = await service.correctStudentProfile(admin, "p1", { changes: { course: "IT" }, reason });
    expect(result.changedFields).toEqual([]);
    expect(repo.updateStudentProfile).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("refuses an unconfirmed student and reports an unknown one", async () => {
    const { repo, service } = setup();
    repo.lockStudentProfile.mockResolvedValueOnce({ id: "p1", registrationStatus: "PENDING" } as any);
    await expect(service.correctStudentProfile(admin, "p1", { changes: { course: "CS" }, reason })).rejects.toThrow(/confirmed/);
    repo.lockStudentProfile.mockResolvedValueOnce(null as any);
    await expect(service.correctStudentProfile(admin, "p1", { changes: { course: "CS" }, reason })).rejects.toThrow(/not found/i);
  });
});

describe("organization name correction", () => {
  it("renames and audits the field name and reason", async () => {
    const { repo, audit, service } = setup();
    await service.correctOrganizationName(admin, "o1", { name: "New Name", reason });
    expect(repo.updateOrganizationName).toHaveBeenCalledWith({}, "o1", "New Name");
    expect(audit.record.mock.calls[0]![1]).toMatchObject({
      action: "ORGANIZATION_CORRECTED",
      metadata: { fields: ["name"], reason },
    });
  });

  it("does nothing when the name is the same", async () => {
    const { repo, audit, service } = setup();
    await service.correctOrganizationName(admin, "o1", { name: "Old Name", reason });
    expect(repo.updateOrganizationName).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });
});

describe("attachment date correction", () => {
  const dates = { startDate: new Date("2027-01-15T00:00:00Z"), endDate: new Date("2027-06-15T00:00:00Z"), reason };

  it("updates the dates, audits them and notifies the parties", async () => {
    const { repo, audit, notifications, service } = setup();
    const result = await service.correctAttachmentDates(admin, "a1", dates);
    expect(result.changedFields).toEqual(["startDate", "endDate"]);
    expect(repo.updateAttachmentDates).toHaveBeenCalledWith({}, {
      id: "a1",
      startDate: dates.startDate,
      endDate: dates.endDate,
    });
    expect(audit.record.mock.calls[0]![1]).toMatchObject({
      action: "ATTACHMENT_DATES_CORRECTED",
      metadata: { fields: ["startDate", "endDate"], reason },
    });
    expect(notifications.emit).toHaveBeenCalledWith({}, "ATTACHMENT_DATES_CORRECTED", {
      recipientUserIds: ["u-student", "u-sup1", "u-uni"],
      actorUserId: "admin",
      entityId: "a1",
    });
  });

  it("refuses once started or when logs exist", async () => {
    const started = setup();
    started.repo.lockAttachment.mockResolvedValueOnce({ id: "a1", status: "ACTIVE" } as any);
    await expect(started.service.correctAttachmentDates(admin, "a1", dates)).rejects.toThrow(/CONFIRMED/);
    const logged = setup();
    logged.repo.countWeeklyLogs.mockResolvedValueOnce(2);
    await expect(logged.service.correctAttachmentDates(admin, "a1", dates)).rejects.toThrow(/weekly logs/);
  });

  it("rejects invalid order and treats identical dates as a no-op", async () => {
    const { repo, audit, service } = setup();
    await expect(service.correctAttachmentDates(admin, "a1", {
      ...dates,
      endDate: new Date("2027-01-01T00:00:00Z"),
    })).rejects.toThrow();
    const same = await service.correctAttachmentDates(admin, "a1", {
      startDate: new Date("2027-01-10T00:00:00Z"),
      endDate: new Date("2027-04-10T00:00:00Z"),
      reason,
    });
    expect(same.changedFields).toEqual([]);
    expect(repo.updateAttachmentDates).not.toHaveBeenCalled();
    expect(audit).toBeDefined();
  });

  it("reports a lost race without auditing", async () => {
    const { repo, audit, service } = setup();
    repo.updateAttachmentDates.mockResolvedValueOnce(false);
    await expect(service.correctAttachmentDates(admin, "a1", dates)).rejects.toThrow(/changed by someone else/);
    expect(audit.record).not.toHaveBeenCalled();
  });
});

describe("organization supervisor reassignment", () => {
  const request = { organizationSupervisorProfileId: "sup2", reason };

  it("reassigns, audits and notifies the old and new supervisors", async () => {
    const { repo, audit, notifications, service } = setup();
    await service.reassignOrganizationSupervisor(admin, "a1", request);
    expect(repo.reassignOrganizationSupervisor).toHaveBeenCalledWith({}, { id: "a1", profileId: "sup2" });
    expect(audit.record.mock.calls[0]![1]).toMatchObject({
      action: "ATTACHMENT_ORG_SUPERVISOR_REASSIGNED",
      metadata: { fromSupervisorProfileId: "sup1", toSupervisorProfileId: "sup2", reason },
    });
    expect(notifications.emit.mock.calls.map((call) => [call[1], call[2].recipientUserIds])).toEqual([
      ["ORGANIZATION_SUPERVISOR_REMOVED", ["u-sup1"]],
      ["ORGANIZATION_SUPERVISOR_ASSIGNED", ["u-sup2"]],
    ]);
  });

  it("refuses the current, wrong organization and inactive supervisors", async () => {
    const same = setup();
    await expect(same.service.reassignOrganizationSupervisor(admin, "a1", {
      organizationSupervisorProfileId: "sup1",
      reason,
    })).rejects.toThrow(/already assigned/);
    const other = setup();
    other.repo.lockSupervisorProfileForShare.mockResolvedValueOnce({
      id: "sup2",
      organizationId: "o2",
      userId: "u",
      userStatus: "ACTIVE",
    });
    await expect(other.service.reassignOrganizationSupervisor(admin, "a1", request)).rejects.toThrow();
    const inactive = setup();
    inactive.repo.lockSupervisorProfileForShare.mockResolvedValueOnce({
      id: "sup2",
      organizationId: "o1",
      userId: "u",
      userStatus: "DEACTIVATED",
    });
    await expect(inactive.service.reassignOrganizationSupervisor(admin, "a1", request)).rejects.toThrow();
  });

  it("refuses terminal attachments", async () => {
    const { repo, service } = setup();
    repo.lockAttachment.mockResolvedValueOnce({
      id: "a1",
      status: "COMPLETED",
      organizationId: "o1",
      organizationSupervisorId: "sup1",
    } as any);
    await expect(service.reassignOrganizationSupervisor(admin, "a1", request)).rejects.toThrow(/COMPLETED/);
  });
});
