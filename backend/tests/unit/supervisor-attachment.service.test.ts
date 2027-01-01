import { describe, expect, it } from "vitest";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import type {
  SupervisorAttachmentFilter,
  SupervisorAttachmentRecord,
  SupervisorAttachmentRepository,
} from "../../src/modules/supervisor-attachment/supervisor-attachment.repository";
import { SupervisorAttachmentService } from "../../src/modules/supervisor-attachment/supervisor-attachment.service";

const actor = (userId: string, roles: string[], profileIds: Record<string, unknown> = {}) =>
  ({
    userId,
    status: "ACTIVE",
    roles: new Set(roles),
    profileIds: { organizationSupervisor: [], ...profileIds },
  }) as unknown as ActorContext;

const record = (
  id: string,
  studentId: string,
  supervisorProfileId = "supervisor-a",
  organizationSupervisorProfileId = "organization-supervisor-a",
): SupervisorAttachmentRecord =>
  ({
    id,
    studentId,
    universitySupervisorId: supervisorProfileId,
    organizationSupervisorId: organizationSupervisorProfileId,
    status: "ACTIVE",
    outcome: null,
    startDate: new Date("2026-12-01T00:00:00.000Z"),
    endDate: new Date("2027-02-28T00:00:00.000Z"),
    reportingPeriodLengthDays: 7,
    applicationId: `application-${id}`,
    previousAttachmentId: null,
    createdAt: new Date("2026-11-01T00:00:00.000Z"),
    updatedAt: new Date("2026-11-02T00:00:00.000Z"),
    organization: { id: "organization-a", name: "Example Organization" },
    universitySupervisor: { user: { name: "University Supervisor" } },
    organizationSupervisor: { user: { name: "Organization Supervisor" } },
    student: {
      id: studentId,
      registrationNumber: "CIT-123",
      university: "Example University",
      faculty: "Computing",
      department: "Information Technology",
      course: "BSc IT",
      yearOfStudy: 3,
      user: { name: "Example Student", email: "private@example.test" },
    },
  }) as unknown as SupervisorAttachmentRecord;

class FakeRepository implements SupervisorAttachmentRepository {
  readonly rows = [
    record("assigned-to-a", "student-b"),
    record("assigned-to-b", "student-c", "supervisor-b", "organization-supervisor-b"),
    record("own-student", "student-a"),
  ];
  listInput?: {
    kind: "university" | "organization";
    supervisorProfileIds: readonly string[];
    studentProfileId?: string;
    filter: SupervisorAttachmentFilter;
  };
  findInput?: {
    kind: "university" | "organization";
    supervisorProfileIds: readonly string[];
    id: string;
    studentProfileId?: string;
  };

  async listAssigned(
    _tx: Tx,
    input: {
      kind: "university" | "organization";
      supervisorProfileIds: readonly string[];
      studentProfileId?: string;
      filter: SupervisorAttachmentFilter;
    },
  ) {
    this.listInput = input;
    return this.rows.filter(
      (row) =>
        (input.kind === "university"
          ? row.universitySupervisorId !== null && input.supervisorProfileIds.includes(row.universitySupervisorId)
          : input.supervisorProfileIds.includes(row.organizationSupervisorId)) &&
        row.studentId !== input.studentProfileId,
    );
  }

  async findAssigned(
    _tx: Tx,
    input: {
      kind: "university" | "organization";
      supervisorProfileIds: readonly string[];
      id: string;
      studentProfileId?: string;
    },
  ) {
    this.findInput = input;
    return (
      this.rows.find(
        (row) =>
          row.id === input.id &&
          (input.kind === "university"
            ? row.universitySupervisorId !== null && input.supervisorProfileIds.includes(row.universitySupervisorId)
            : input.supervisorProfileIds.includes(row.organizationSupervisorId)) &&
          row.studentId !== input.studentProfileId,
      ) ?? null
    );
  }
}

function setup() {
  const repo = new FakeRepository();
  const runTx: TxRunner = (fn) => fn({} as Tx);
  return { repo, service: new SupervisorAttachmentService({ repo, runTx }) };
}

describe("SupervisorAttachmentService", () => {
  const dualRoleSupervisor = actor("user-a", ["UNIVERSITY_SUPERVISOR", "STUDENT"], {
    universitySupervisor: "supervisor-a",
    student: "student-a",
  });

  it("lists only this supervisor's assigned attachments and excludes their own student attachment", async () => {
    const { repo, service } = setup();
    const items = await service.listMine(dualRoleSupervisor, { limit: 10 });

    expect(items.map((item) => item.id)).toEqual(["assigned-to-a"]);
    expect(repo.listInput).toMatchObject({
      kind: "university",
      supervisorProfileIds: ["supervisor-a"],
      studentProfileId: "student-a",
      filter: { limit: 10 },
    });
    expect(items[0]).not.toHaveProperty("student.email");
    expect(items[0]).not.toHaveProperty("student.id");
  });

  it("returns 404 for another supervisor's attachment and for the supervisor's own student attachment", async () => {
    const { service } = setup();
    await expect(service.getMine(dualRoleSupervisor, "assigned-to-b")).rejects.toMatchObject({ status: 404 });
    await expect(service.getMine(dualRoleSupervisor, "own-student")).rejects.toMatchObject({ status: 404 });

    const supervisorWithStudentProfile = actor("user-a", ["UNIVERSITY_SUPERVISOR"], {
      universitySupervisor: "supervisor-a",
      student: "student-a",
    });
    await expect(service.getMine(supervisorWithStudentProfile, "own-student")).rejects.toMatchObject({ status: 404 });
  });

  it("requires a University Supervisor role and profile", async () => {
    const { service } = setup();
    await expect(service.listMine(actor("student", ["STUDENT"], { student: "student-a" }), { limit: 10 }))
      .rejects.toMatchObject({ status: 403 });
    await expect(service.listMine(actor("supervisor", ["UNIVERSITY_SUPERVISOR"]), { limit: 10 }))
      .rejects.toMatchObject({ status: 403 });
  });

  it("scopes Organization Supervisors to their affiliations and hides their own student attachment", async () => {
    const { repo, service } = setup();
    const organizationActor = actor("org-user", ["ORGANIZATION_SUPERVISOR", "STUDENT"], {
      organizationSupervisor: [
        { profileId: "organization-supervisor-a", organizationId: "organization-a" },
      ],
      student: "student-a",
    });

    const items = await service.listMine(organizationActor, { limit: 10 }, "organization");
    expect(items.map((item) => item.id)).toEqual(["assigned-to-a"]);
    expect(repo.listInput).toMatchObject({
      kind: "organization",
      supervisorProfileIds: ["organization-supervisor-a"],
      studentProfileId: "student-a",
    });
    await expect(service.getMine(organizationActor, "assigned-to-b", "organization"))
      .rejects.toMatchObject({ status: 404 });
  });
});
