import { DocumentCategory, UserRoleName, UserStatus } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { AuditRepository } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { Tx } from "../../src/infrastructure/transaction";
import {
  DocumentService,
  type DocumentRepository,
  type DocumentTypeRow,
  type ParentForDocument,
} from "../../src/modules/document";
import type { DocumentRecord } from "../../src/modules/document/document.repository";
import { InMemoryObjectStorage } from "../helpers/in-memory-object-storage";

const student: ActorContext = {
  userId: "u1",
  status: UserStatus.ACTIVE,
  roles: new Set([UserRoleName.STUDENT]),
  profileIds: { student: "s1", organizationSupervisor: [] },
};

const file = {
  buffer: Buffer.from("%PDF-1.7"),
  sizeBytes: 8,
  sha256: "a".repeat(64),
  mimeType: "application/pdf",
  originalFilename: "transcript.pdf",
};
const application = { kind: "application", id: "p1" } as const;
const type: DocumentTypeRow = {
  id: "t1",
  category: DocumentCategory.APPLICATION_SUPPORTING,
  code: "TRANSCRIPT",
  name: "Transcript",
  isRequired: true,
  isActive: true,
};
const saved: DocumentRecord = {
  id: "d1",
  attachmentApplicationId: "p1",
  attachmentId: null,
  documentTypeId: "t1",
  createdAt: new Date(),
  documentType: { id: "t1", code: "TRANSCRIPT", name: "Transcript", isRequired: true },
  versions: [
    {
      id: "v2",
      documentId: "d1",
      versionNumber: 2,
      storageKey: "private/documents/key-1",
      originalFilename: "transcript.pdf",
      mimeType: "application/pdf",
      sizeBytes: 8n,
      sha256: "a".repeat(64),
      uploadedByUserId: "u1",
      uploadedAt: new Date(),
      isCurrent: true,
    },
  ],
};

interface SetupOptions {
  parent?: Partial<ParentForDocument> | null;
  lockedParent?: Partial<ParentForDocument> | null;
  type?: Partial<DocumentTypeRow> | null;
  lockType?: Partial<DocumentTypeRow> | null;
}

function setup(options: SetupOptions = {}) {
  const calls: string[] = [];
  const storage = new InMemoryObjectStorage();
  const put = storage.put.bind(storage);
  storage.put = async (...args) => {
    calls.push("put");
    await put(...args);
  };
  const found =
    options.parent === null ? null : { id: "p1", studentId: "s1", status: "DRAFT", ...options.parent };
  const locked =
    options.lockedParent === null
      ? null
      : { ...found, id: "p1", studentId: "s1", status: "DRAFT", ...options.lockedParent };
  const foundType = options.type === null ? null : { ...type, ...options.type };
  const lockedType = options.lockType === null ? null : { ...type, ...options.lockType };
  const inserted: Parameters<DocumentRepository["insertVersion"]>[1][] = [];
  const repo = {
    findParent: vi.fn(async (_tx: Tx, _parent: Parameters<DocumentRepository["findParent"]>[1]) => {
      calls.push("findParent");
      return found;
    }),
    lockParentForShare: vi.fn(
      async (_tx: Tx, _parent: Parameters<DocumentRepository["lockParentForShare"]>[1]) => {
        calls.push("lockParent");
        return locked;
      },
    ),
    findType: vi.fn(async (_tx: Tx, _id: string) => {
      calls.push("findType");
      return foundType;
    }),
    lockTypeForShare: vi.fn(async (_tx: Tx, _id: string) => {
      calls.push("lockType");
      return lockedType;
    }),
    listActiveTypes: vi.fn(async (_tx: Tx, _category: DocumentTypeRow["category"]) => [type]),
    ensureDocument: vi.fn(async () => {
      calls.push("ensure");
    }),
    lockDocument: vi.fn(async () => {
      calls.push("lockDocument");
      return { id: "d1" };
    }),
    nextVersionNumber: vi.fn(async () => {
      calls.push("next");
      return 2;
    }),
    retireCurrentVersion: vi.fn(async () => {
      calls.push("retire");
    }),
    insertVersion: vi.fn(async (_tx: Tx, input: Parameters<DocumentRepository["insertVersion"]>[1]) => {
      calls.push("insert");
      inserted.push(input);
    }),
    findDocument: vi.fn(async () => {
      calls.push("findDocument");
      return saved;
    }),
    listDocuments: vi.fn(async () => [saved]),
  } satisfies DocumentRepository;
  const auditRecords: Parameters<AuditRepository["record"]>[1][] = [];
  const audit: Pick<AuditRepository, "record"> = {
    record: async (_tx, record) => {
      calls.push("audit");
      auditRecords.push(record);
    },
  };
  const service = new DocumentService({
    repo,
    storage,
    audit,
    runTx: async <T>(fn: (tx: Tx) => Promise<T>) => fn({} as Tx),
    newStorageKey: () => "documents/key-1",
  });
  return { calls, storage, repo, inserted, auditRecords, service };
}

describe("DocumentService.upload", () => {
  it("stores bytes before the locked database write and creates the next immutable version", async () => {
    const { calls, storage, repo, inserted, auditRecords, service } = setup();
    const view = await service.upload(student, application, { documentTypeId: "t1", file });
    expect(calls).toEqual([
      "findParent",
      "findType",
      "put",
      "lockParent",
      "lockType",
      "ensure",
      "lockDocument",
      "next",
      "retire",
      "insert",
      "audit",
      "findDocument",
    ]);
    expect(storage.objects.has("documents/key-1")).toBe(true);
    expect(inserted[0]).toMatchObject({
      versionNumber: 2,
      storageKey: "documents/key-1",
      uploadedByUserId: "u1",
    });
    expect(repo.retireCurrentVersion).toHaveBeenCalledOnce();
    expect(view.currentVersion?.sizeBytes).toBe("8");
    expect(JSON.stringify(view)).not.toContain("documents/key-1");
    expect(auditRecords[0]).toMatchObject({
      action: "DOCUMENT_UPLOADED",
      metadata: { versionNumber: 2, typeCode: "TRANSCRIPT", sizeBytes: 8 },
    });
    expect(JSON.stringify(auditRecords)).not.toContain("transcript.pdf");
    expect(JSON.stringify(auditRecords)).not.toContain("a".repeat(64));
    expect(JSON.stringify(auditRecords)).not.toContain("documents/key-1");
  });

  it("refuses another student's parent without writing bytes", async () => {
    const { storage, service } = setup({ parent: { studentId: "other" } });
    await expect(service.upload(student, application, { documentTypeId: "t1", file })).rejects.toThrow(/not found/i);
    expect(storage.objects.size).toBe(0);
  });

  it("rechecks the parent owner and status after acquiring the lock", async () => {
    const ownerChanged = setup({ lockedParent: { studentId: "other" } });
    await expect(ownerChanged.service.upload(student, application, { documentTypeId: "t1", file })).rejects.toThrow(
      /not found/i,
    );
    expect(ownerChanged.storage.objects.size).toBe(0);

    const statusChanged = setup({ lockedParent: { status: "APPROVED" } });
    await expect(statusChanged.service.upload(student, application, { documentTypeId: "t1", file })).rejects.toThrow(
      /cannot be uploaded/,
    );
    expect(statusChanged.storage.objects.size).toBe(0);
  });

  it.each([
    ["an application that left review", application, "APPROVED"],
    ["an attachment that has not started", { kind: "attachment", id: "p1" } as const, "CONFIRMED"],
  ])("refuses %s without writing bytes", async (_name, parent, status) => {
    const { storage, service } = setup({ parent: { status } });
    await expect(service.upload(student, parent, { documentTypeId: "t1", file })).rejects.toThrow(
      /cannot be uploaded/,
    );
    expect(storage.objects.size).toBe(0);
  });

  it("refuses inactive or wrong-category document types before storage", async () => {
    const inactive = setup({ type: { isActive: false } });
    await expect(inactive.service.upload(student, application, { documentTypeId: "t1", file })).rejects.toThrow();
    const wrongCategory = setup({ type: { category: DocumentCategory.ATTACHMENT_PERIOD } });
    await expect(wrongCategory.service.upload(student, application, { documentTypeId: "t1", file })).rejects.toThrow();
    expect(inactive.storage.objects.size + wrongCategory.storage.objects.size).toBe(0);
  });

  it("rechecks document type activation after acquiring its lock", async () => {
    const { storage, service } = setup({ lockType: { isActive: false } });
    await expect(service.upload(student, application, { documentTypeId: "t1", file })).rejects.toThrow();
    expect(storage.objects.size).toBe(0);
  });

  it("does not enter the database write when object storage fails", async () => {
    const { storage, repo, service } = setup();
    storage.failPut = true;
    await expect(service.upload(student, application, { documentTypeId: "t1", file })).rejects.toThrow(
      "storage unavailable",
    );
    expect(repo.lockParentForShare).not.toHaveBeenCalled();
  });

  it("removes the stored bytes when the database step fails", async () => {
    const { storage, repo, service } = setup();
    repo.insertVersion.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(service.upload(student, application, { documentTypeId: "t1", file })).rejects.toThrow(
      "database unavailable",
    );
    expect(storage.objects.size).toBe(0);
  });

  it("surfaces both the upload and cleanup failure", async () => {
    const { storage, repo, service } = setup();
    repo.insertVersion.mockRejectedValueOnce(new Error("database unavailable"));
    storage.failDelete = true;
    await expect(service.upload(student, application, { documentTypeId: "t1", file })).rejects.toThrow(
      /could not be cleaned up/,
    );
  });

  it("refuses a user who is not a student", async () => {
    const admin: ActorContext = { ...student, roles: new Set([UserRoleName.ADMIN]) };
    const { storage, service } = setup();
    await expect(service.upload(admin, application, { documentTypeId: "t1", file })).rejects.toThrow();
    expect(storage.objects.size).toBe(0);
  });
});

describe("DocumentService reads", () => {
  it("lists metadata only for the student's own parent", async () => {
    const { service } = setup();
    const items = await service.list(student, application);
    expect(items[0]!.versions[0]).not.toHaveProperty("storageKey");
    const other = setup({ parent: { studentId: "other" } });
    await expect(other.service.list(student, application)).rejects.toThrow(/not found/i);
  });
});
