import { describe, expect, it } from "vitest";
import { Prisma, type ApplicationStatus, type OrganizationStatus } from "@prisma/client";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { AuditEvent } from "../../src/modules/audit/audit.repository";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import { addMonthsUtc, attachmentDateIssues } from "../../src/modules/application/application-org.dates";
import type {
  ApplicationOrgRepository,
  OrgApplicationListQuery,
  OrgApplicationRecord,
  SupervisorScope,
} from "../../src/modules/application/application-org.repository";
import { ApplicationOrgService } from "../../src/modules/application/application-org.service";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";
import {
  acceptBodySchema,
  declineBodySchema,
  orgListQuerySchema,
} from "../../src/modules/application/application-org.validation";

const actorOf = (
  userId: string,
  roles: string[],
  organizationSupervisor: { profileId: string; organizationId: string }[] = [],
): ActorContext =>
  ({ userId, status: "ACTIVE", roles: new Set(roles), profileIds: { organizationSupervisor } }) as unknown as ActorContext;
const sup1 = actorOf("user-sup-1", ["ORGANIZATION_SUPERVISOR"], [{ profileId: "sup-1", organizationId: "org-1" }]);
const sup2 = actorOf("user-sup-2", ["ORGANIZATION_SUPERVISOR"], [{ profileId: "sup-2", organizationId: "org-1" }]);
const supOtherOrg = actorOf("user-sup-3", ["ORGANIZATION_SUPERVISOR"], [{ profileId: "sup-3", organizationId: "org-2" }]);
const admin = actorOf("admin-1", ["ADMIN"]);
const student = actorOf("user-student-1", ["STUDENT"]);

const NOW = new Date("2026-11-17T09:00:00.000Z");
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const ACCEPT = { startDate: day("2026-11-18"), endDate: day("2027-05-18") };
const NON_TERMINAL_ATTACHMENT = ["CONFIRMED", "ACTIVE", "COMPLETION_PENDING"];

function record(over: Partial<OrgApplicationRecord> = {}): OrgApplicationRecord {
  const at = new Date("2026-11-10T08:00:00.000Z");
  const organizationId = over.organizationId ?? "org-1";
  return {
    id: "app-1",
    studentId: "student-profile-1",
    organizationId,
    status: "APPROVED",
    createdById: "user-student-1",
    reviewedById: "admin-1",
    reviewedAt: at,
    rejectionReason: null,
    claimedBySupervisorId: null,
    claimedAt: null,
    declineReason: null,
    declinedAt: null,
    studentAcknowledgedAt: null,
    cancelledAt: null,
    cancelledById: null,
    cancellationReason: null,
    createdAt: at,
    updatedAt: at,
    organization: { id: organizationId, name: "Acme Ltd" },
    attachment: null,
    student: {
      id: "student-profile-1",
      university: "Multimedia University of Kenya",
      course: "BSc Information Technology",
      yearOfStudy: 3,
      user: { name: "Jane Student" },
    },
    ...over,
  } as OrgApplicationRecord;
}
const claimedBy = (profileId: string, over: Partial<OrgApplicationRecord> = {}) =>
  record({ status: "CLAIMED", claimedBySupervisorId: profileId, claimedAt: NOW, ...over });

class FakeRepo implements ApplicationOrgRepository {
  apps = new Map<string, OrgApplicationRecord>();
  orgs = new Map<string, OrganizationStatus>([
    ["org-1", "ACTIVE"],
    ["org-2", "ACTIVE"],
  ]);
  attachmentStatuses: string[] = [];
  attachments: { id: string; [key: string]: unknown }[] = [];
  periodLengthDays: number | null = 7;
  attachmentError: Error | null = null;
  replaceable: string | null = null;
  calls: string[] = [];
  private next = 1;

  private visible(row: OrgApplicationRecord, scope: SupervisorScope) {
    return (
      scope.organizationIds.includes(row.organizationId) &&
      (row.status === "APPROVED" ||
        (row.claimedBySupervisorId !== null && scope.profileIds.includes(row.claimedBySupervisorId)))
    );
  }
  async lockById(_tx: Tx, id: string) {
    this.calls.push(`lock:${id}`);
    const row = this.apps.get(id);
    return row ? { ...row } : null;
  }
  async findById(_tx: Tx, id: string) {
    const row = this.apps.get(id);
    return row ? { ...row } : null;
  }
  async listVisible(_tx: Tx, scope: SupervisorScope, query: OrgApplicationListQuery) {
    return [...this.apps.values()]
      .filter((r) => this.visible(r, scope) && (!query.status || r.status === query.status))
      .slice(0, query.limit)
      .map((r) => ({ ...r }));
  }
  async findVisible(_tx: Tx, scope: SupervisorScope, id: string) {
    const row = this.apps.get(id);
    return row && this.visible(row, scope) ? { ...row } : null;
  }
  async lockOrganizationForShare(_tx: Tx, organizationId: string) {
    this.calls.push(`orgLock:${organizationId}`);
    const status = this.orgs.get(organizationId);
    return status ? { status } : null;
  }
  async hasNonTerminalAttachment() {
    return this.attachmentStatuses.some((status) => NON_TERMINAL_ATTACHMENT.includes(status));
  }
  async getReportingPeriodLengthDays() {
    return this.periodLengthDays;
  }
  async findReplaceableAttachmentForUpdate(_tx: Tx, _studentId: string) {
    this.calls.push("previousLock");
    return this.replaceable;
  }
  async claim(_tx: Tx, input: { id: string; profileId: string }) {
    const row = this.apps.get(input.id);
    if (!row || row.status !== "APPROVED") return false;
    this.apps.set(input.id, { ...row, status: "CLAIMED", claimedBySupervisorId: input.profileId, claimedAt: NOW });
    return true;
  }
  async createAttachment(_tx: Tx, input: Record<string, unknown> & { applicationId: string }) {
    if (this.attachmentError) throw this.attachmentError;
    this.calls.push("attachment");
    const created = { id: `attachment-${this.next++}`, ...input };
    this.attachments.push(created);
    const app = this.apps.get(input.applicationId);
    if (app) this.apps.set(input.applicationId, { ...app, attachment: { id: created.id } });
    return { id: created.id };
  }
  async markAccepted(_tx: Tx, input: { id: string; profileId: string }) {
    const row = this.apps.get(input.id);
    if (!row || row.status !== "CLAIMED" || row.claimedBySupervisorId !== input.profileId) return false;
    this.apps.set(input.id, { ...row, status: "ACCEPTED" });
    return true;
  }
  async decline(_tx: Tx, input: { id: string; profileId: string; reason: string }) {
    const row = this.apps.get(input.id);
    if (!row || row.status !== "CLAIMED" || row.claimedBySupervisorId !== input.profileId) return false;
    this.apps.set(input.id, { ...row, status: "DECLINED", declineReason: input.reason, declinedAt: NOW });
    return true;
  }
}

function build(initial: OrgApplicationRecord[] = []) {
  const repo = new FakeRepo();
  initial.forEach((r) => repo.apps.set(r.id, r));
  const events: AuditEvent[] = [];
  let auditFails = false;
  const audit = {
    record: async (_tx: Tx, event: AuditEvent) => {
      if (auditFails) throw new Error("audit unavailable");
      events.push(event);
    },
  };
  const runTx: TxRunner = async (fn) => {
    const apps = new Map([...repo.apps].map(([key, value]) => [key, { ...value }]));
    const attachments = [...repo.attachments];
    const count = events.length;
    const notificationCount = notifications.events.length;
    try {
      return await fn({} as Tx);
    } catch (error) {
      repo.apps = apps;
      repo.attachments = attachments;
      events.length = count;
      notifications.events.length = notificationCount;
      throw error;
    }
  };
  const notifications = createTestNotificationEmitter();
  return {
    service: new ApplicationOrgService({
      repo,
      audit,
      runTx,
      now: async () => NOW,
      notifications: notifications.emitter,
    }),
    repo,
    events,
    notifications: notifications.events,
    failAudit: () => (auditFails = true),
  };
}

describe("ApplicationOrgService.claim", () => {
  it("claims an APPROVED application for the supervisor's organization, locking application before organization", async () => {
    const { service, repo, events } = build([record()]);
    const view = await service.claim(sup1, "app-1");
    expect(view).toMatchObject({ status: "CLAIMED", claimedByMe: true });
    expect(repo.apps.get("app-1")).toMatchObject({ status: "CLAIMED", claimedBySupervisorId: "sup-1" });
    expect(events[0]).toMatchObject({
      action: "APPLICATION_CLAIMED",
      metadata: { fromStatus: "APPROVED", toStatus: "CLAIMED", organizationId: "org-1" },
    });

    expect(repo.calls.indexOf("lock:app-1")).toBeLessThan(repo.calls.indexOf("orgLock:org-1"));
  });

  it("notifies the student when an application is claimed", async () => {
    const { service, notifications } = build([record()]);
    await service.claim(sup1, "app-1");
    expect(notifications).toEqual([
      {
        key: "APPLICATION_CLAIMED",
        params: {
          recipientUserIds: ["user-student-profile-1"],
          actorUserId: sup1.userId,
          entityId: "app-1",
        },
      },
    ]);
  });

  it("hides an application a colleague has claimed", async () => {
    const { service, repo } = build([claimedBy("sup-1")]);
    await expect(service.claim(sup2, "app-1")).rejects.toThrow(/not found/i);
    expect(repo.apps.get("app-1")?.claimedBySupervisorId).toBe("sup-1");
  });

  it.each(["ADMIN_CREATED", "DRAFT", "SUBMITTED", "UNDER_REVIEW", "REJECTED", "CANCELLED"] as const)(
    "treats an unclaimed %s application as not found",
    async (status) => {
      const { service } = build([record({ status })]);
      await expect(service.claim(sup1, "app-1")).rejects.toThrow(/not found/i);
    },
  );

  it.each(["CLAIMED", "ACCEPTED", "DECLINED", "CANCELLED"] as const)(
    "refuses to claim an application the supervisor already holds as %s",
    async (status) => {
      const { service } = build([claimedBy("sup-1", { status })]);
      await expect(service.claim(sup1, "app-1")).rejects.toThrow(/Cannot claim/);
    },
  );

  it.each(["PROPOSED", "APPROVED", "REJECTED", "SUSPENDED"] as const)(
    "refuses to claim while the organization is %s",
    async (status) => {
      const { service, repo, events } = build([record()]);
      repo.orgs.set("org-1", status);
      await expect(service.claim(sup1, "app-1")).rejects.toThrow(/not accepting applications/);
      expect(repo.apps.get("app-1")?.status).toBe("APPROVED");
      expect(events).toHaveLength(0);
    },
  );

  it("keeps other organizations' supervisors out and denies non-supervisors", async () => {
    const { service } = build([record()]);
    await expect(service.claim(supOtherOrg, "app-1")).rejects.toThrow(/not found/i);
    await expect(service.claim(admin, "app-1")).rejects.toThrow();
    await expect(service.claim(student, "app-1")).rejects.toThrow();
  });

  it("rolls back when the audit write fails", async () => {
    const { service, repo, events, failAudit } = build([record()]);
    failAudit();
    await expect(service.claim(sup1, "app-1")).rejects.toThrow(/audit unavailable/);
    expect(repo.apps.get("app-1")?.status).toBe("APPROVED");
    expect(events).toHaveLength(0);
  });
});

describe("ApplicationOrgService.accept", () => {
  it("creates the CONFIRMED attachment and accepts the application atomically, auditing both", async () => {
    const { service, repo, events, notifications } = build([claimedBy("sup-1")]);
    const view = await service.accept(sup1, "app-1", ACCEPT);
    expect(repo.attachments).toEqual([
      expect.objectContaining({
        applicationId: "app-1",
        studentId: "student-profile-1",
        organizationId: "org-1",
        organizationSupervisorId: "sup-1",
        startDate: ACCEPT.startDate,
        endDate: ACCEPT.endDate,
        reportingPeriodLengthDays: 7,
      }),
    ]);
    expect(repo.apps.get("app-1")?.status).toBe("ACCEPTED");
    expect(view).toMatchObject({ status: "ACCEPTED", attachmentId: repo.attachments[0]?.id });
    expect(events.map((event) => event.action)).toEqual(["APPLICATION_ACCEPTED", "ATTACHMENT_CREATED"]);
    expect(events[1]).toMatchObject({ targetType: "Attachment", metadata: { status: "CONFIRMED", applicationId: "app-1" } });
    expect(notifications).toEqual([
      {
        key: "APPLICATION_ACCEPTED",
        params: {
          recipientUserIds: ["student-user-attachment-1"],
          actorUserId: sup1.userId,
          entityId: "attachment-1",
        },
      },
      {
        key: "ATTACHMENT_CONFIRMED",
        params: {
          recipientUserIds: [
            "student-user-attachment-1",
            "organization-user-attachment-1",
            "university-user-attachment-1",
          ],
          actorUserId: sup1.userId,
          entityId: "attachment-1",
        },
      },
    ]);
    const order = (call: string) => repo.calls.indexOf(call);
    expect(order("lock:app-1")).toBeLessThan(order("orgLock:org-1"));
    expect(order("orgLock:org-1")).toBeLessThan(order("attachment"));
  });

  it("snapshots the reporting period length from the schedule at acceptance", async () => {
    const { service, repo } = build([claimedBy("sup-1")]);
    repo.periodLengthDays = 10;
    await service.accept(sup1, "app-1", ACCEPT);
    expect(repo.attachments[0]?.reportingPeriodLengthDays).toBe(10);
  });

  it("lets only the claimant act: a colleague gets 404", async () => {
    const { service, repo } = build([claimedBy("sup-1")]);
    await expect(service.accept(sup2, "app-1", ACCEPT)).rejects.toThrow(/not found/i);
    expect(repo.attachments).toHaveLength(0);
  });

  it.each(["UNDER_REVIEW", "DRAFT"] as const)("treats an unclaimed %s application as not found", async (status) => {
    const { service } = build([record({ status })]);
    await expect(service.accept(sup1, "app-1", ACCEPT)).rejects.toThrow(/not found/i);
  });

  it("refuses an APPROVED application that nobody has claimed yet", async () => {
    const { service, repo } = build([record()]);
    await expect(service.accept(sup1, "app-1", ACCEPT)).rejects.toThrow(/Cannot accept/);
    expect(repo.attachments).toHaveLength(0);
  });

  it.each(["ACCEPTED", "DECLINED", "CANCELLED"] as const)("refuses to accept an application that is %s", async (status) => {
    const { service, repo } = build([claimedBy("sup-1", { status })]);
    await expect(service.accept(sup1, "app-1", ACCEPT)).rejects.toThrow(/Cannot accept/);
    expect(repo.attachments).toHaveLength(0);
  });

  it.each(["PROPOSED", "APPROVED", "REJECTED", "SUSPENDED"] as const)(
    "refuses to accept while the organization is %s and creates nothing",
    async (status) => {
      const { service, repo, events } = build([claimedBy("sup-1")]);
      repo.orgs.set("org-1", status);
      await expect(service.accept(sup1, "app-1", ACCEPT)).rejects.toThrow(/not accepting applications/);
      expect(repo.attachments).toHaveLength(0);
      expect(repo.apps.get("app-1")?.status).toBe("CLAIMED");
      expect(events).toHaveLength(0);
    },
  );

  it.each(NON_TERMINAL_ATTACHMENT)("re-checks and refuses while the student has an attachment that is %s", async (status) => {
    const { service, repo } = build([claimedBy("sup-1")]);
    repo.attachmentStatuses = [status];
    await expect(service.accept(sup1, "app-1", ACCEPT)).rejects.toThrow(/attachment in progress/);
    expect(repo.attachments).toHaveLength(0);
  });

  it.each(["COMPLETED", "ENDED_EARLY"])("allows acceptance after a %s attachment", async (status) => {
    const { service, repo } = build([claimedBy("sup-1")]);
    repo.attachmentStatuses = [status];
    await expect(service.accept(sup1, "app-1", ACCEPT)).resolves.toMatchObject({ status: "ACCEPTED" });
  });

  it("rejects a start date in the past, an end not after the start, and a length over 12 months", async () => {
    const { service, repo } = build([claimedBy("sup-1")]);
    await expect(
      service.accept(sup1, "app-1", { startDate: day("2026-11-16"), endDate: day("2027-01-16") }),
    ).rejects.toThrow();
    await expect(
      service.accept(sup1, "app-1", { startDate: day("2026-11-18"), endDate: day("2026-11-18") }),
    ).rejects.toThrow();
    await expect(
      service.accept(sup1, "app-1", { startDate: day("2026-11-18"), endDate: day("2027-11-19") }),
    ).rejects.toThrow();
    expect(repo.attachments).toHaveLength(0);
    expect(repo.apps.get("app-1")?.status).toBe("CLAIMED");
  });

  it("accepts today as the start and exactly 12 months as the length", async () => {
    const { service } = build([claimedBy("sup-1")]);
    await expect(
      service.accept(sup1, "app-1", { startDate: day("2026-11-17"), endDate: day("2027-11-17") }),
    ).resolves.toMatchObject({ status: "ACCEPTED" });
  });

  it("fails loudly when the reporting schedule is missing, creating nothing", async () => {
    const { service, repo } = build([claimedBy("sup-1")]);
    repo.periodLengthDays = null;
    await expect(service.accept(sup1, "app-1", ACCEPT)).rejects.toThrow(/not configured/);
    expect(repo.attachments).toHaveLength(0);
    expect(repo.apps.get("app-1")?.status).toBe("CLAIMED");
  });

  it("refuses a second acceptance and creates only one attachment", async () => {
    const { service, repo } = build([claimedBy("sup-1")]);
    await service.accept(sup1, "app-1", ACCEPT);
    await expect(service.accept(sup1, "app-1", ACCEPT)).rejects.toThrow(/Cannot accept/);
    expect(repo.attachments).toHaveLength(1);
  });

  it("turns a unique violation on the attachment into a conflict and leaves the application claimed", async () => {
    const { service, repo } = build([claimedBy("sup-1")]);
    repo.attachmentError = new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" });
    await expect(service.accept(sup1, "app-1", ACCEPT)).rejects.toThrow(/already exists/);
    expect(repo.apps.get("app-1")?.status).toBe("CLAIMED");
  });

  it("rolls back the attachment and the status change when the audit write fails", async () => {
    const { service, repo, events, failAudit } = build([claimedBy("sup-1")]);
    failAudit();
    await expect(service.accept(sup1, "app-1", ACCEPT)).rejects.toThrow(/audit unavailable/);
    expect(repo.attachments).toHaveLength(0);
    expect(repo.apps.get("app-1")?.status).toBe("CLAIMED");
    expect(repo.apps.get("app-1")?.attachment).toBeNull();
    expect(events).toHaveLength(0);
  });

  it("denies non-supervisors", async () => {
    const { service } = build([claimedBy("sup-1")]);
    await expect(service.accept(admin, "app-1", ACCEPT)).rejects.toThrow();
    await expect(service.accept(student, "app-1", ACCEPT)).rejects.toThrow();
  });
});

describe("ApplicationOrgService.decline", () => {
  it("declines with the reason on the row and the time recorded, and keeps the reason out of the audit", async () => {
    const { service, repo, events, notifications } = build([claimedBy("sup-1")]);
    const view = await service.decline(sup1, "app-1", { reason: "No capacity in this intake period" });
    expect(view).toMatchObject({ status: "DECLINED", declinedAt: NOW, declineReason: "No capacity in this intake period" });
    expect(repo.apps.get("app-1")?.status).toBe("DECLINED");
    expect(events[0]).toMatchObject({
      action: "APPLICATION_DECLINED",
      metadata: { fromStatus: "CLAIMED", toStatus: "DECLINED", organizationId: "org-1" },
    });
    expect(JSON.stringify(events[0]?.metadata)).not.toContain("capacity");
    expect(notifications[0]).toMatchObject({
      key: "APPLICATION_DECLINED",
      params: { recipientUserIds: ["user-student-profile-1"], actorUserId: sup1.userId, entityId: "app-1" },
    });
  });

  it("works while the organization is suspended and never consults it", async () => {
    const { service, repo } = build([claimedBy("sup-1")]);
    repo.orgs.set("org-1", "SUSPENDED");
    await expect(service.decline(sup1, "app-1", { reason: "We are pausing placements" })).resolves.toMatchObject({
      status: "DECLINED",
    });
    expect(repo.calls.some((call) => call.startsWith("orgLock"))).toBe(false);
  });

  it("refuses an application that is not CLAIMED", async () => {
    const { service } = build([record()]);
    await expect(service.decline(sup1, "app-1", { reason: "Not possible this period" })).rejects.toThrow(
      /Cannot decline/,
    );
  });

  it("lets only the claimant decline: a colleague gets 404", async () => {
    const { service, repo } = build([claimedBy("sup-1")]);
    await expect(service.decline(sup2, "app-1", { reason: "Not possible this period" })).rejects.toThrow(/not found/i);
    expect(repo.apps.get("app-1")?.status).toBe("CLAIMED");
  });
});

describe("ApplicationOrgService reads", () => {
  const world = () => [
    record({ id: "app-1" }),
    claimedBy("sup-1", { id: "app-2" }),
    claimedBy("sup-2", { id: "app-3" }),
    record({ id: "app-4", organizationId: "org-2" }),
    record({ id: "app-5", status: "UNDER_REVIEW" }),
  ];

  it("lists APPROVED applications of the supervisor's organization and their own claims only", async () => {
    const { service } = build(world());
    expect((await service.list(sup1, { limit: 10 })).map((view) => view.id).sort()).toEqual(["app-1", "app-2"]);
    expect((await service.list(sup2, { limit: 10 })).map((view) => view.id).sort()).toEqual(["app-1", "app-3"]);
    expect((await service.list(supOtherOrg, { limit: 10 })).map((view) => view.id)).toEqual(["app-4"]);
  });

  it("filters by status", async () => {
    const { service } = build(world());
    expect((await service.list(sup1, { limit: 10, status: "CLAIMED" })).map((view) => view.id)).toEqual(["app-2"]);
  });

  it("shows only the student's name, university, course and year of study", async () => {
    const { service } = build(world());
    const view = await service.get(sup1, "app-2");
    expect(view).toMatchObject({ claimedByMe: true, organization: { id: "org-1", name: "Acme Ltd" } });
    expect(Object.keys(view.student).sort()).toEqual(["course", "name", "university", "yearOfStudy"]);
    expect(view).not.toHaveProperty("reviewedById");
    expect(view).not.toHaveProperty("claimedBySupervisorId");
    expect((await service.get(sup1, "app-1")).claimedByMe).toBe(false);
  });

  it("returns 404 for a colleague's claim, another organization's application and an unreviewed one", async () => {
    const { service } = build(world());
    await expect(service.get(sup1, "app-3")).rejects.toThrow(/not found/i);
    await expect(service.get(sup1, "app-4")).rejects.toThrow(/not found/i);
    await expect(service.get(sup1, "app-5")).rejects.toThrow(/not found/i);
  });

  it("denies non-supervisors", async () => {
    const { service } = build(world());
    await expect(service.list(admin, { limit: 10 })).rejects.toThrow();
    await expect(service.get(student, "app-1")).rejects.toThrow();
  });
});

describe("ApplicationOrgService.accept: replacement linking", () => {
  it("links the new attachment to the student's ENDED_EARLY attachment and audits the link", async () => {
    const { service, repo, events } = build([claimedBy("sup-1")]);
    repo.replaceable = "att-prev";
    await service.accept(sup1, "app-1", ACCEPT);
    expect(repo.attachments[0]).toMatchObject({ previousAttachmentId: "att-prev" });
    expect(events[1]?.metadata).toMatchObject({ previousAttachmentId: "att-prev" });
    const order = (call: string) => repo.calls.indexOf(call);
    expect(order("orgLock:org-1")).toBeLessThan(order("previousLock"));
    expect(order("previousLock")).toBeLessThan(order("attachment"));
  });

  it("creates an unlinked attachment when the student has nothing to replace", async () => {
    const { service, repo, events } = build([claimedBy("sup-1")]);
    await service.accept(sup1, "app-1", ACCEPT);
    expect(repo.attachments[0]).toMatchObject({ previousAttachmentId: null });
    expect(events[1]?.metadata).not.toHaveProperty("previousAttachmentId");
  });

  it("does not look for a previous attachment when acceptance is refused earlier", async () => {
    const { service, repo } = build([claimedBy("sup-1")]);
    repo.orgs.set("org-1", "SUSPENDED");
    repo.replaceable = "att-prev";
    await expect(service.accept(sup1, "app-1", ACCEPT)).rejects.toThrow(/not accepting applications/);
    expect(repo.calls).not.toContain("previousLock");
    expect(repo.attachments).toHaveLength(0);
  });

  it("turns a concurrent replacement link (unique violation) into a conflict and creates nothing", async () => {
    const { service, repo } = build([claimedBy("sup-1")]);
    repo.replaceable = "att-prev";
    repo.attachmentError = new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" });
    await expect(service.accept(sup1, "app-1", ACCEPT)).rejects.toThrow(/already exists/);
    expect(repo.attachments).toHaveLength(0);
    expect(repo.apps.get("app-1")?.status).toBe("CLAIMED");
  });
});

describe("attachment date rules", () => {
  it("accepts a valid range", () => {
    expect(attachmentDateIssues(day("2026-11-18"), day("2027-05-18"), NOW)).toEqual([]);
  });

  it("rejects a start in the past but allows today", () => {
    expect(attachmentDateIssues(day("2026-11-16"), day("2027-01-16"), NOW)).toEqual([
      expect.objectContaining({ path: "startDate" }),
    ]);
    expect(attachmentDateIssues(day("2026-11-17"), day("2027-01-17"), NOW)).toEqual([]);
  });

  it("rejects an end that is not strictly after the start", () => {
    expect(attachmentDateIssues(day("2026-11-18"), day("2026-11-18"), NOW)).toEqual([
      expect.objectContaining({ path: "endDate" }),
    ]);
    expect(attachmentDateIssues(day("2026-11-18"), day("2026-11-17"), NOW)).toEqual([
      expect.objectContaining({ path: "endDate" }),
    ]);
  });

  it("applies the 12-month cap exactly", () => {
    expect(attachmentDateIssues(day("2026-11-18"), day("2027-11-18"), NOW)).toEqual([]);
    expect(attachmentDateIssues(day("2026-11-18"), day("2027-11-19"), NOW)).toEqual([
      expect.objectContaining({ path: "endDate" }),
    ]);
  });

  it("clamps month arithmetic to the end of a shorter month", () => {
    expect(addMonthsUtc(day("2028-02-29"), 12)).toEqual(day("2029-02-28"));
    expect(addMonthsUtc(day("2026-01-31"), 1)).toEqual(day("2026-02-28"));
  });
});

describe("organization application validation", () => {
  it("parses calendar dates to midnight UTC", () => {
    const parsed = acceptBodySchema.parse({ startDate: "2026-11-18", endDate: "2027-05-18" });
    expect(parsed.startDate).toEqual(day("2026-11-18"));
    expect(parsed.endDate).toEqual(day("2027-05-18"));
  });

  it("rejects bad formats, impossible dates and extra keys", () => {
    expect(acceptBodySchema.safeParse({ startDate: "18/11/2026", endDate: "2027-05-18" }).success).toBe(false);
    expect(acceptBodySchema.safeParse({ startDate: "2026-02-30", endDate: "2027-05-18" }).success).toBe(false);
    expect(acceptBodySchema.safeParse({ startDate: "2026-11-18", endDate: "2027-05-18", note: "x" }).success).toBe(false);
    expect(acceptBodySchema.safeParse({ startDate: "2026-11-18" }).success).toBe(false);
  });

  it("requires the end to be after the start", () => {
    expect(acceptBodySchema.safeParse({ startDate: "2026-11-18", endDate: "2026-11-18" }).success).toBe(false);
    expect(acceptBodySchema.safeParse({ startDate: "2026-11-18", endDate: "2026-11-19" }).success).toBe(true);
  });

  it("requires a trimmed reason of 10 to 500 characters to decline", () => {
    expect(declineBodySchema.parse({ reason: "  Not possible this period  " })).toEqual({
      reason: "Not possible this period",
    });
    expect(declineBodySchema.safeParse({}).success).toBe(false);
    expect(declineBodySchema.safeParse({ reason: "too short" }).success).toBe(false);
    expect(declineBodySchema.safeParse({ reason: "x".repeat(501) }).success).toBe(false);
  });

  it("validates list queries", () => {
    expect(orgListQuerySchema.parse({})).toMatchObject({ limit: 50 });
    expect(orgListQuerySchema.safeParse({ status: "UNDER_REVIEW" }).success).toBe(false);
    expect(orgListQuerySchema.safeParse({ status: "CLAIMED" }).success).toBe(true);
  });
});
