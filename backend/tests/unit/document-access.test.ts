import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { accessRoleFor, buildChecklist } from "../../src/modules/document/document-access.policy";
import { DocumentAccessService } from "../../src/modules/document/document-access.service";
import { contentDisposition } from "../../src/modules/document/document.http";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const actorWith = (roles: string[], profileIds: object = {}) =>
  ({
    userId: "u1",
    status: "ACTIVE",
    roles: new Set(roles),
    profileIds: { organizationSupervisor: [], ...profileIds },
  }) as any;

const facts = (over: object = {}) =>
  ({
    kind: "attachment",
    id: "a1",
    studentId: "s1",
    status: "ACTIVE",
    claimedBySupervisorId: null,
    universitySupervisorId: "us1",
    organizationSupervisorId: "os1",
    ...over,
  }) as any;

const orgSupervisor = actorWith(["ORGANIZATION_SUPERVISOR"], {
  organizationSupervisor: [{ profileId: "os1", organizationId: "o1" }],
});

// ---------------------------------------------------------------------------
// accessRoleFor
// ---------------------------------------------------------------------------

describe("accessRoleFor", () => {
  it.each([
    // Students
    ["a student on their own parent", actorWith(["STUDENT"], { student: "s1" }), facts(), "STUDENT"],
    ["a student on someone else's parent", actorWith(["STUDENT"], { student: "other" }), facts(), null],

    // University Supervisors
    [
      "the assigned University Supervisor on an attachment",
      actorWith(["UNIVERSITY_SUPERVISOR"], { universitySupervisor: "us1" }),
      facts(),
      "UNIVERSITY_SUPERVISOR",
    ],
    [
      "another University Supervisor on an attachment",
      actorWith(["UNIVERSITY_SUPERVISOR"], { universitySupervisor: "us2" }),
      facts(),
      null,
    ],
    [
      "a University Supervisor on application documents",
      actorWith(["UNIVERSITY_SUPERVISOR"], { universitySupervisor: "us1" }),
      facts({ kind: "application" }),
      null,
    ],

    // Organization Supervisors
    [
      "the claiming Organization Supervisor on an application",
      orgSupervisor,
      facts({ kind: "application", claimedBySupervisorId: "os1" }),
      "ORGANIZATION_SUPERVISOR",
    ],
    [
      "an Organization Supervisor on an unclaimed application",
      orgSupervisor,
      facts({ kind: "application", claimedBySupervisorId: null }),
      null,
    ],
    [
      "an Organization Supervisor on a colleague's claim",
      orgSupervisor,
      facts({ kind: "application", claimedBySupervisorId: "os2" }),
      null,
    ],
    [
      "the assigned Organization Supervisor on an attachment",
      orgSupervisor,
      facts(),
      "ORGANIZATION_SUPERVISOR",
    ],
    [
      "an Organization Supervisor on another supervisor's attachment",
      orgSupervisor,
      facts({ organizationSupervisorId: "os2" }),
      null,
    ],

    // Admin
    ["an Admin on anything", actorWith(["ADMIN"]), facts(), "ADMIN"],

    // Role precedence: STUDENT wins over ADMIN when both apply
    [
      "a student who is also an Admin, on their own parent",
      actorWith(["STUDENT", "ADMIN"], { student: "s1" }),
      facts(),
      "STUDENT",
    ],

    // No role
    ["a user with no matching role", actorWith([]), facts(), null],
  ])("gives %s the right access", (_label, actor, parent, expected) => {
    expect(accessRoleFor(actor, parent)).toBe(expected);
  });
});

// ---------------------------------------------------------------------------
// buildChecklist
// ---------------------------------------------------------------------------

describe("buildChecklist", () => {
  const types = [
    { id: "t1", code: "TRANSCRIPT", name: "Transcript", isRequired: true },
    { id: "t2", code: "LETTER", name: "Letter", isRequired: false },
  ];

  const uploaded = (documentTypeId: string) => ({
    documentTypeId,
    versions: [
      { versionNumber: 1, uploadedAt: new Date("2026-12-01"), isCurrent: false },
      { versionNumber: 2, uploadedAt: new Date("2026-12-02"), isCurrent: true },
    ],
  });

  it("reports the current version and correct completeness when required type is uploaded", () => {
    const result = buildChecklist(types, [uploaded("t1")]);
    expect(result.items[0]).toMatchObject({ uploaded: true, versionNumber: 2 });
    expect(result.items[1]).toMatchObject({ uploaded: false, versionNumber: null });
    expect(result.summary).toEqual({ requiredTotal: 1, requiredUploaded: 1, complete: true });
  });

  it("is incomplete while a required type has no document", () => {
    expect(buildChecklist(types, [uploaded("t2")]).summary).toEqual({
      requiredTotal: 1,
      requiredUploaded: 0,
      complete: false,
    });
  });

  it("is complete when no type is required", () => {
    const optionalOnly = [{ ...types[1]!, isRequired: false }];
    expect(buildChecklist(optionalOnly, []).summary.complete).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// contentDisposition
// ---------------------------------------------------------------------------

describe("contentDisposition", () => {
  it("quotes a plain ASCII filename", () => {
    expect(contentDisposition("report.pdf")).toBe(
      `attachment; filename="report.pdf"; filename*=UTF-8''report.pdf`,
    );
  });

  it("replaces non-ASCII and reserved chars in the fallback, encodes them in the RFC 5987 name", () => {
    const header = contentDisposition('Ré"sumé.pdf');
    // Fallback: non-ASCII → _, quote → _
    expect(header).toContain('filename="R__sum_.pdf"');
    // RFC 5987: é is %C3%A9, " is %22
    expect(header).toContain("filename*=UTF-8''R%C3%A9%22sum%C3%A9.pdf");
  });
});

// ---------------------------------------------------------------------------
// DocumentAccessService
// ---------------------------------------------------------------------------

describe("DocumentAccessService", () => {
  const makeVersion = (versionNumber: number, isCurrent: boolean) => ({
    versionNumber,
    storageKey: `documents/k${versionNumber}`,
    originalFilename: `v${versionNumber}.pdf`,
    mimeType: "application/pdf",
    sizeBytes: 12n,
    isCurrent,
  });

  function setup(options: { parentOverride?: object | null; hasBytes?: boolean } = {}) {
    const document = {
      id: "d1",
      attachmentApplicationId: null,
      attachmentId: "a1",
      documentType: { code: "FINAL_REPORT" },
      versions: [makeVersion(1, false), makeVersion(2, true)],
    };

    const repo = {
      findDocumentForDownload: vi.fn().mockResolvedValue(document),
      findParentForAccess: vi.fn().mockResolvedValue(
        options.parentOverride === null ? null : facts(options.parentOverride ?? {}),
      ),
      listDocuments: vi.fn().mockResolvedValue([]),
      listActiveTypes: vi.fn().mockResolvedValue([]),
    };

    const storage = {
      get: vi.fn(async (key: string) =>
        options.hasBytes === false
          ? null
          : { body: Readable.from(Buffer.from(`bytes-of-${key}`)), sizeBytes: 12, contentType: null },
      ),
    };

    const audit = { record: vi.fn() };

    const service = new DocumentAccessService({
      repo: repo as any,
      storage,
      audit,
      runTx: ((fn: any) => fn({})) as any,
    });

    return { repo, storage, audit, service };
  }

  const readStream = async (stream: Readable) => {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString();
  };

  const admin = actorWith(["ADMIN"]);
  const student = actorWith(["STUDENT"], { student: "s1" });

  it("audits an Admin download with version number, type code and size — no filename or storage key", async () => {
    const { audit, service } = setup();
    const file = await service.download(admin, "d1");
    expect(await readStream(file.stream)).toBe("bytes-of-documents/k2");
    const auditCall = audit.record.mock.calls[0]![1];
    expect(auditCall).toMatchObject({
      action: "DOCUMENT_ADMIN_READ",
      targetId: "d1",
      metadata: { versionNumber: 2, typeCode: "FINAL_REPORT", sizeBytes: 12 },
    });
    // Storage key and filename must not appear in the audit record
    const serialized = JSON.stringify(audit.record.mock.calls);
    expect(serialized).not.toContain("documents/k2");
    expect(serialized).not.toContain("v2.pdf");
  });

  it("serves a student a chosen earlier version without auditing", async () => {
    const { audit, service } = setup();
    const file = await service.download(student, "d1", 1);
    expect(await readStream(file.stream)).toBe("bytes-of-documents/k1");
    expect(file.filename).toBe("v1.pdf");
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("returns not found without touching storage when the user has no access", async () => {
    const { storage, service } = setup();
    await expect(
      service.download(actorWith(["STUDENT"], { student: "other" }), "d1"),
    ).rejects.toThrow(/not found/i);
    expect(storage.get).not.toHaveBeenCalled();
  });

  it("returns not found for an unknown version number", async () => {
    await expect(setup().service.download(student, "d1", 9)).rejects.toThrow(/not found/i);
  });

  it("reports missing bytes as not available", async () => {
    await expect(setup({ hasBytes: false }).service.download(student, "d1")).rejects.toThrow(/not available/i);
  });

  it("audits an Admin list with the document count but not a student's list", async () => {
    const { audit, service } = setup();
    await service.list(student, { kind: "attachment", id: "a1" });
    expect(audit.record).not.toHaveBeenCalled();

    await service.list(admin, { kind: "attachment", id: "a1" });
    expect(audit.record.mock.calls[0]![1]).toMatchObject({
      action: "DOCUMENT_ADMIN_LIST",
      targetType: "Attachment",
      metadata: { documentCount: 0 },
    });
  });

  it("lets the assigned University Supervisor see the checklist", async () => {
    const { service } = setup();
    const assigned = actorWith(["UNIVERSITY_SUPERVISOR"], { universitySupervisor: "us1" });
    await expect(
      service.checklist(assigned, { kind: "attachment", id: "a1" }),
    ).resolves.toMatchObject({ summary: { complete: true } });
  });

  it("denies an unassigned University Supervisor the checklist", async () => {
    const { service } = setup();
    const other = actorWith(["UNIVERSITY_SUPERVISOR"], { universitySupervisor: "us2" });
    await expect(
      service.checklist(other, { kind: "attachment", id: "a1" }),
    ).rejects.toThrow(/not found/i);
  });
});
