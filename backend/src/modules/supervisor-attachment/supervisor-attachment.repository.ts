import type { AttachmentStatus, Prisma } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";

const supervisorAttachmentInclude = {
  organization: { select: { id: true, name: true } },
  student: {
    select: {
      id: true,
      registrationNumber: true,
      university: true,
      faculty: true,
      department: true,
      course: true,
      yearOfStudy: true,
      user: { select: { name: true } },
    },
  },
  universitySupervisor: { select: { user: { select: { name: true } } } },
  organizationSupervisor: { select: { user: { select: { name: true } } } },
} as const;

export type SupervisorAttachmentRecord = Prisma.AttachmentGetPayload<{
  include: typeof supervisorAttachmentInclude;
}>;

export interface SupervisorAttachmentFilter {
  status?: AttachmentStatus;
  limit: number;
  cursor?: string;
}

export type SupervisorAttachmentKind = "university" | "organization";

export interface SupervisorAttachmentScope {
  kind: SupervisorAttachmentKind;
  supervisorProfileIds: readonly string[];
  studentProfileId?: string;
}

export interface SupervisorAttachmentRepository {
  listAssigned(
    tx: Tx,
    input: SupervisorAttachmentScope & { filter: SupervisorAttachmentFilter },
  ): Promise<SupervisorAttachmentRecord[]>;
  findAssigned(
    tx: Tx,
    input: SupervisorAttachmentScope & { id: string },
  ): Promise<SupervisorAttachmentRecord | null>;
}

export class PrismaSupervisorAttachmentRepository implements SupervisorAttachmentRepository {
  async listAssigned(
    tx: Tx,
    input: SupervisorAttachmentScope & { filter: SupervisorAttachmentFilter },
  ): Promise<SupervisorAttachmentRecord[]> {
    const { filter } = input;
    return tx.attachment.findMany({
      where: {
        ...(input.kind === "university"
          ? { universitySupervisorId: { in: [...input.supervisorProfileIds] } }
          : { organizationSupervisorId: { in: [...input.supervisorProfileIds] } }),
        ...(input.studentProfileId ? { studentId: { not: input.studentProfileId } } : {}),
        ...(filter.status ? { status: filter.status } : {}),
      },
      include: supervisorAttachmentInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: filter.limit,
      ...(filter.cursor ? { cursor: { id: filter.cursor }, skip: 1 } : {}),
    });
  }

  async findAssigned(
    tx: Tx,
    input: SupervisorAttachmentScope & { id: string },
  ): Promise<SupervisorAttachmentRecord | null> {
    return tx.attachment.findFirst({
      where: {
        id: input.id,
        ...(input.kind === "university"
          ? { universitySupervisorId: { in: [...input.supervisorProfileIds] } }
          : { organizationSupervisorId: { in: [...input.supervisorProfileIds] } }),
        ...(input.studentProfileId ? { studentId: { not: input.studentProfileId } } : {}),
      },
      include: supervisorAttachmentInclude,
    });
  }
}
