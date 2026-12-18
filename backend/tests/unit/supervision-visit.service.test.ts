import { describe, expect, it } from "vitest";
import express, { type RequestHandler } from "express";
import request from "supertest";
import type { SupervisionVisit } from "@prisma/client";
import { createSupervisionVisitStudentRouter } from "../../src/modules/supervision-visit/supervision-visit.routes";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { AuditEvent } from "../../src/modules/audit/audit.repository";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import { errorHandler } from "../../src/shared/http/error-handler";
import type {
  AttachmentForVisit,
  SupervisionVisitRepository,
  VisitForAcknowledgement,
} from "../../src/modules/supervision-visit/supervision-visit.repository";
import { SupervisionVisitService } from "../../src/modules/supervision-visit/supervision-visit.service";
import {
  acknowledgeVisitBodySchema,
  createVisitBodySchema,
} from "../../src/modules/supervision-visit/supervision-visit.validation";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";

const NOW = new Date("2026-12-10T09:00:00.000Z");
const supervisor: ActorContext = {
  userId: "supervisor-user",
  status: "ACTIVE",
  roles: new Set(["UNIVERSITY_SUPERVISOR"]),
  profileIds: { universitySupervisor: "supervisor-profile", organizationSupervisor: [] },
};
const otherSupervisor: ActorContext = {
  ...supervisor,
  userId: "other-supervisor-user",
  profileIds: { universitySupervisor: "other-supervisor-profile", organizationSupervisor: [] },
};
const student: ActorContext = {
  userId: "student-user",
  status: "ACTIVE",
  roles: new Set(["STUDENT"]),
  profileIds: { student: "student-profile", organizationSupervisor: [] },
};
const otherStudent: ActorContext = {
  ...student,
  userId: "other-student-user",
  profileIds: { student: "other-student-profile", organizationSupervisor: [] },
};
const admin: ActorContext = {
  userId: "admin-user",
  status: "ACTIVE",
  roles: new Set(["ADMIN"]),
  profileIds: { admin: "admin-profile", organizationSupervisor: [] },
};

const visitInput = createVisitBodySchema.parse({
  visitDate: "2026-12-09T10:00:00.000Z",
  visitType: "  On-site  ",
  summary: "  Discussed progress. ",
  observations: " Student completed the assigned work. ",
  recommendations: "Continue documenting the work.",
});

function attachment(overrides: Partial<AttachmentForVisit> = {}): AttachmentForVisit {
  return {
    id: "attachment-1",
    status: "ACTIVE",
    studentId: "student-profile",
    universitySupervisorId: "supervisor-profile",
    ...overrides,
  };
}

function visit(overrides: Partial<SupervisionVisit> = {}): SupervisionVisit {
  return {
    id: "visit-1",
    attachmentId: "attachment-1",
    universitySupervisorId: "supervisor-user",
    visitDate: new Date("2026-12-09T10:00:00.000Z"),
    visitType: "On-site",
    summary: "Discussed progress.",
    observations: "Student completed the assigned work.",
    recommendations: "Continue documenting the work.",
    studentAcknowledgedAt: null,
    studentComment: null,
    createdAt: NOW,
    ...overrides,
  };
}

class FakeRepo implements SupervisionVisitRepository {
  attachments = new Map<string, AttachmentForVisit>();
  visits = new Map<string, SupervisionVisit>();
  private nextId = 1;

  async findAttachment(_tx: Tx, attachmentId: string) {
    return this.attachments.get(attachmentId) ?? null;
  }
  async lockAttachmentForShare(_tx: Tx, attachmentId: string) {
    return this.findAttachment(_tx, attachmentId);
  }
  async createVisit(_tx: Tx, input: Parameters<SupervisionVisitRepository["createVisit"]>[1]) {
    const row = visit({
      id: `visit-${this.nextId++}`,
      ...input,
    });
    this.visits.set(row.id, row);
    return row;
  }
  async listVisits(_tx: Tx, attachmentId: string) {
    return [...this.visits.values()].filter((row) => row.attachmentId === attachmentId);
  }
  async lockVisit(_tx: Tx, visitId: string): Promise<VisitForAcknowledgement | null> {
    const row = this.visits.get(visitId);
    const linked = row && this.attachments.get(row.attachmentId);
    return row && linked ? ({ ...row, attachment: { studentId: linked.studentId } } as VisitForAcknowledgement) : null;
  }
  async acknowledge(_tx: Tx, input: { visitId: string; comment: string | null }) {
    const row = this.visits.get(input.visitId);
    if (!row || row.studentAcknowledgedAt !== null) return false;
    this.visits.set(row.id, { ...row, studentAcknowledgedAt: NOW, studentComment: input.comment });
    return true;
  }
}

function build() {
  const repo = new FakeRepo();
  repo.attachments.set("attachment-1", attachment());
  const events: AuditEvent[] = [];
  let auditFails = false;
  const audit = {
    record: async (_tx: Tx, event: AuditEvent) => {
      if (auditFails) throw new Error("audit unavailable");
      events.push(event);
    },
  };
  const notifications = createTestNotificationEmitter();
  const runTx: TxRunner = async (fn) => {
    const visits = new Map(repo.visits);
    const eventCount = events.length;
    const notificationCount = notifications.events.length;
    try {
      return await fn({} as Tx);
    } catch (error) {
      repo.visits = visits;
      events.length = eventCount;
      notifications.events.length = notificationCount;
      throw error;
    }
  };
  return {
    repo,
    events,
    notifications,
    service: new SupervisionVisitService({ repo, audit, runTx, notifications: notifications.emitter }),
    failAudit: () => (auditFails = true),
  };
}

describe("supervision visit validation", () => {
  it("trims visit text, permits an optional type, and bounds the comment", () => {
    expect(visitInput).toMatchObject({
      visitType: "On-site",
      summary: "Discussed progress.",
      observations: "Student completed the assigned work.",
    });
    expect(acknowledgeVisitBodySchema.parse({ comment: "  Looks accurate. " })).toEqual({
      comment: "Looks accurate.",
    });
    expect(() => createVisitBodySchema.parse({ ...visitInput, summary: "  " })).toThrow();
    expect(() => acknowledgeVisitBodySchema.parse({ comment: "x".repeat(2001) })).toThrow();
  });
});

describe("SupervisionVisitService", () => {
  it("creates and lists visits only for the assigned supervisor and student", async () => {
    const { service, repo, events, notifications } = build();
    const created = await service.create(supervisor, "attachment-1", visitInput);
    expect(created).toMatchObject({ attachmentId: "attachment-1", visitType: "On-site" });
    await expect(service.listForSupervisor(otherSupervisor, "attachment-1")).rejects.toMatchObject({ status: 404 });
    await expect(service.listForSupervisor(student, "attachment-1")).rejects.toMatchObject({ status: 404 });
    expect(await service.listForSupervisor(supervisor, "attachment-1")).toHaveLength(1);
    expect(await service.listForStudent(student, "attachment-1")).toHaveLength(1);
    await expect(service.listForStudent(otherStudent, "attachment-1")).rejects.toMatchObject({ status: 404 });
    await expect(service.listForStudent(admin, "attachment-1")).rejects.toMatchObject({ status: 404 });
    expect(JSON.stringify(events[0]?.metadata)).not.toContain("progress");
    expect(repo.visits.size).toBe(1);
    expect(notifications.events[0]).toMatchObject({
      key: "SUPERVISION_VISIT_CREATED",
      params: {
        recipientUserIds: ["user-student-profile"],
        actorUserId: supervisor.userId,
        entityId: created.id,
      },
    });
  });

  it("refuses visits for attachments outside the createable statuses", async () => {
    const { service, repo, notifications } = build();
    repo.attachments.set("attachment-1", attachment({ status: "COMPLETED" }));
    await expect(service.create(supervisor, "attachment-1", visitInput)).rejects.toMatchObject({ status: 409 });
    expect(repo.visits.size).toBe(0);
    expect(notifications.events).toHaveLength(0);
  });

  it("acknowledges once and audits identifiers without the comment", async () => {
    const { service, repo, events, notifications } = build();
    repo.visits.set("visit-1", visit());
    const result = await service.acknowledge(student, "visit-1", acknowledgeVisitBodySchema.parse({ comment: "Accurate." }));
    expect(result).toMatchObject({ studentAcknowledgedAt: NOW, studentComment: "Accurate." });
    await expect(service.acknowledge(student, "visit-1", { comment: null })).rejects.toMatchObject({ status: 409 });
    await expect(service.acknowledge(admin, "visit-1", { comment: null })).rejects.toMatchObject({ status: 404 });
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events[0]?.metadata)).not.toContain("Accurate");
    expect(notifications.events[0]).toMatchObject({
      key: "SUPERVISION_VISIT_ACKNOWLEDGED",
      params: {
        recipientUserIds: [supervisor.userId],
        actorUserId: student.userId,
        entityId: "visit-1",
      },
    });
    expect(notifications.events).toHaveLength(1);
  });

  it("rolls back acknowledgement when its audit write fails", async () => {
    const { service, repo, events, failAudit } = build();
    repo.visits.set("visit-1", visit());
    failAudit();
    await expect(
      service.acknowledge(student, "visit-1", acknowledgeVisitBodySchema.parse({ comment: "Accurate." })),
    ).rejects.toThrow("audit unavailable");
    expect(repo.visits.get("visit-1")?.studentAcknowledgedAt).toBeNull();
    expect(events).toHaveLength(0);
  });

  it("rolls back visit creation when its notification write fails", async () => {
    const { service, repo, notifications } = build();
    notifications.failEmit(new Error("notification unavailable"));
    await expect(service.create(supervisor, "attachment-1", visitInput)).rejects.toThrow("notification unavailable");
    expect(repo.visits.size).toBe(0);
  });

  it("rolls back acknowledgement when its notification write fails", async () => {
    const { service, repo, notifications } = build();
    repo.visits.set("visit-1", visit());
    notifications.failEmit(new Error("notification unavailable"));
    await expect(service.acknowledge(student, "visit-1", { comment: null })).rejects.toThrow(
      "notification unavailable",
    );
    expect(repo.visits.get("visit-1")?.studentAcknowledgedAt).toBeNull();
  });
});

describe("supervision visit student routes", () => {
  it("serves the student's visit list and acknowledgement without caching", async () => {
    const { service, repo } = build();
    const attachmentId = "00000000-0000-4000-8000-000000000001";
    const visitId = "00000000-0000-4000-8000-000000000002";
    repo.attachments.clear();
    repo.attachments.set(attachmentId, attachment({ id: attachmentId }));
    repo.visits.set(visitId, visit({ id: visitId, attachmentId }));
    const app = express();
    app.use(express.json());
    const authenticate: RequestHandler = (req, _res, next) => {
      req.actor = student;
      next();
    };
    app.use(createSupervisionVisitStudentRouter(service, authenticate));
    app.use(errorHandler);

    await request(app)
      .get(`/attachments/${attachmentId}`)
      .expect("Cache-Control", "no-store")
      .expect(200)
      .expect(({ body }) => expect(body.items).toHaveLength(1));
    await request(app)
      .post(`/${visitId}/acknowledgement`)
      .send({ comment: "Confirmed." })
      .expect("Cache-Control", "no-store")
      .expect(200)
      .expect(({ body }) => expect(body.studentComment).toBe("Confirmed."));
  });
});
