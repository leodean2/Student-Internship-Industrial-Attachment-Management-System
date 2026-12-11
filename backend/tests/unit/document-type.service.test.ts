import { Prisma, type DocumentTypeConfig } from "@prisma/client";
import { describe, expect, it } from "vitest";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import type { AuditEvent } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { DocumentTypeRepository } from "../../src/modules/document-type/document-type.repository";
import { DocumentTypeService } from "../../src/modules/document-type/document-type.service";
import {
  createBodySchema,
  listQuerySchema,
  updateBodySchema,
} from "../../src/modules/document-type/document-type.validation";

const actor = (userId: string, roles: string[]): ActorContext =>
  ({ userId, status: "ACTIVE", roles: new Set(roles), profileIds: { organizationSupervisor: [] } }) as ActorContext;
const admin = actor("admin-1", ["ADMIN"]);
const student = actor("student-1", ["STUDENT"]);

function documentType(overrides: Partial<DocumentTypeConfig> = {}): DocumentTypeConfig {
  return {
    id: "dt1",
    category: "APPLICATION_SUPPORTING",
    code: "CV",
    name: "Curriculum vitae",
    isRequired: true,
    isActive: true,
    createdByUserId: null,
    createdAt: new Date(0),
    ...overrides,
  };
}

class FakeRepository implements DocumentTypeRepository {
  rows = new Map<string, DocumentTypeConfig>();
  insertError: Error | null = null;
  private nextId = 1;

  async list(_tx: Tx, query: { category?: DocumentTypeConfig["category"]; isActive?: boolean; limit: number }) {
    return [...this.rows.values()]
      .filter((row) => !query.category || row.category === query.category)
      .filter((row) => query.isActive === undefined || row.isActive === query.isActive)
      .slice(0, query.limit);
  }
  async findById(_tx: Tx, id: string) { return this.rows.get(id) ?? null; }
  async insert(_tx: Tx, input: {
    category: DocumentTypeConfig["category"];
    code: string;
    name: string;
    isRequired: boolean;
    createdByUserId: string;
  }) {
    if (this.insertError) throw this.insertError;
    const created = documentType({ id: `new-${this.nextId++}`, ...input, isActive: true });
    this.rows.set(created.id, created);
    return created;
  }
  async update(_tx: Tx, id: string, data: { name?: string; isRequired?: boolean }) {
    const current = this.rows.get(id);
    if (!current) return false;
    this.rows.set(id, { ...current, ...data });
    return true;
  }
  async setActive(_tx: Tx, id: string, active: boolean) {
    const current = this.rows.get(id);
    if (!current || current.isActive === active) return false;
    this.rows.set(id, { ...current, isActive: active });
    return true;
  }
}

function build(initial: DocumentTypeConfig[] = []) {
  const repo = new FakeRepository();
  initial.forEach((row) => repo.rows.set(row.id, row));
  const events: AuditEvent[] = [];
  let auditFails = false;
  const runTx: TxRunner = async (fn) => {
    const snapshot = new Map([...repo.rows].map(([id, row]) => [id, { ...row }]));
    const eventCount = events.length;
    try {
      return await fn({} as Tx);
    } catch (error) {
      repo.rows = snapshot;
      events.length = eventCount;
      throw error;
    }
  };
  const service = new DocumentTypeService({
    repo,
    audit: {
      record: async (_tx, event) => {
        if (auditFails) throw new Error("audit unavailable");
        events.push(event);
      },
    },
    runTx,
  });
  return { service, repo, events, failAudit: () => { auditFails = true; } };
}

describe("DocumentTypeService", () => {
  it("creates a document type attributed to the admin and audits it", async () => {
    const { service, repo, events } = build();
    const created = await service.create(admin, {
      category: "ATTACHMENT_PERIOD",
      code: "WEEKLY_LOG",
      name: "Weekly log",
      isRequired: true,
    });
    expect(repo.rows.get(created.id)).toMatchObject({
      category: "ATTACHMENT_PERIOD",
      createdByUserId: admin.userId,
      isActive: true,
    });
    expect(events[0]).toMatchObject({ action: "DOCUMENT_TYPE_CREATED", targetId: created.id });
  });

  it("maps duplicate keys to a conflict", async () => {
    const { service, repo } = build();
    repo.insertError = new Prisma.PrismaClientKnownRequestError("duplicate", {
      code: "P2002",
      clientVersion: "test",
    });
    await expect(
      service.create(admin, {
        category: "APPLICATION_SUPPORTING",
        code: "CV",
        name: "Curriculum vitae",
        isRequired: true,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("updates only supplied fields and leaves category and code unchanged", async () => {
    const { service, repo, events } = build([documentType()]);
    await service.update(admin, "dt1", { isRequired: false });
    expect(repo.rows.get("dt1")).toMatchObject({
      category: "APPLICATION_SUPPORTING",
      code: "CV",
      isRequired: false,
    });
    expect(events[0]?.metadata).toMatchObject({ changes: { isRequired: { from: true, to: false } } });
  });

  it("treats unchanged updates as no-ops and rejects empty updates", async () => {
    const { service, events } = build([documentType()]);
    await service.update(admin, "dt1", { name: "Curriculum vitae", isRequired: true });
    expect(events).toHaveLength(0);
    expect(updateBodySchema.safeParse({}).success).toBe(false);
  });

  it("deactivates and reactivates document types, rejecting repeated transitions", async () => {
    const { service, repo, events } = build([documentType()]);
    await service.deactivate(admin, "dt1");
    expect(repo.rows.get("dt1")?.isActive).toBe(false);
    await expect(service.deactivate(admin, "dt1")).rejects.toMatchObject({ status: 409 });
    await service.reactivate(admin, "dt1");
    expect(repo.rows.get("dt1")?.isActive).toBe(true);
    await expect(service.reactivate(admin, "dt1")).rejects.toMatchObject({ status: 409 });
    expect(events.map((event) => event.action)).toEqual(["DOCUMENT_TYPE_DEACTIVATED", "DOCUMENT_TYPE_REACTIVATED"]);
  });

  it("denies non-admins, reports missing ids, and rolls back on audit failure", async () => {
    const { service, repo, events, failAudit } = build([documentType()]);
    await expect(service.get(admin, "missing")).rejects.toMatchObject({ status: 404 });
    await expect(service.create(student, {
      category: "ATTACHMENT_PERIOD",
      code: "WEEKLY_LOG",
      name: "Weekly log",
      isRequired: true,
    })).rejects.toMatchObject({ status: 403 });
    failAudit();
    await expect(service.update(admin, "dt1", { name: "Updated name" })).rejects.toThrow("audit unavailable");
    expect(repo.rows.get("dt1")?.name).toBe("Curriculum vitae");
    expect(events).toHaveLength(0);
  });
});

describe("document type validation", () => {
  it("validates create, update and list input", () => {
    expect(createBodySchema.parse({
      category: "ATTACHMENT_PERIOD",
      code: "WEEKLY_LOG",
      name: "Weekly log",
    })).toMatchObject({ isRequired: false });
    expect(createBodySchema.safeParse({ category: "OTHER", code: "WEEKLY_LOG", name: "Weekly log" }).success).toBe(false);
    expect(updateBodySchema.safeParse({ category: "ATTACHMENT_PERIOD" }).success).toBe(false);
    expect(updateBodySchema.safeParse({ code: "NEWCODE" }).success).toBe(false);
    expect(listQuerySchema.parse({ category: "ATTACHMENT_PERIOD", isActive: "true" })).toMatchObject({
      category: "ATTACHMENT_PERIOD",
      isActive: true,
      limit: 50,
    });
  });
});
