import type { Organization, OrganizationStatus, Prisma } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";

export type OrganizationStatusName = OrganizationStatus;

export interface OrganizationListQuery {
  status?: OrganizationStatusName;
  limit: number;
  cursor?: string;
}

export interface OrganizationRepository {
  findById(tx: Tx, id: string): Promise<Organization | null>;
  lockById(tx: Tx, id: string): Promise<Organization | null>;
  list(tx: Tx, query: OrganizationListQuery): Promise<Organization[]>;
  insert(tx: Tx, input: { name: string; proposedByUserId: string }): Promise<Organization>;
  approve(tx: Tx, input: { id: string; adminId: string }): Promise<Date | null>;
  reject(tx: Tx, input: { id: string; adminId: string; reason: string }): Promise<Date | null>;
  activate(tx: Tx, input: { id: string }): Promise<boolean>;
  suspend(tx: Tx, input: { id: string; adminId: string; reason: string }): Promise<Date | null>;
  reinstate(tx: Tx, input: { id: string }): Promise<Date | null>;
}

export class PrismaOrganizationRepository implements OrganizationRepository {
  async findById(tx: Tx, id: string): Promise<Organization | null> {
    return tx.organization.findUnique({ where: { id } });
  }

  async lockById(tx: Tx, id: string): Promise<Organization | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "organizations" WHERE "id" = ${id} FOR UPDATE`;
    return rows.length === 0 ? null : this.findById(tx, id);
  }

  async list(tx: Tx, query: OrganizationListQuery): Promise<Organization[]> {
    const where: Prisma.OrganizationWhereInput = {
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.cursor === undefined ? {} : { id: { gt: query.cursor } }),
    };
    return tx.organization.findMany({
      where,
      orderBy: { id: "asc" },
      take: query.limit,
    });
  }

  async insert(tx: Tx, input: { name: string; proposedByUserId: string }): Promise<Organization> {
    return tx.organization.create({
      data: { name: input.name, proposedByUserId: input.proposedByUserId, status: "PROPOSED" },
    });
  }

  async approve(tx: Tx, input: { id: string; adminId: string }): Promise<Date | null> {
    const rows = await tx.$queryRaw<{ at: Date }[]>`
      UPDATE "organizations"
         SET "status" = 'APPROVED',
             "approvedByUserId" = ${input.adminId},
             "approvedAt" = CURRENT_TIMESTAMP(3),
             "updatedAt" = CURRENT_TIMESTAMP(3)
       WHERE "id" = ${input.id} AND "status" = 'PROPOSED'
   RETURNING "approvedAt" AS "at"`;
    return rows[0]?.at ?? null;
  }

  async reject(tx: Tx, input: { id: string; adminId: string; reason: string }): Promise<Date | null> {
    const rows = await tx.$queryRaw<{ at: Date }[]>`
      UPDATE "organizations"
         SET "status" = 'REJECTED',
             "rejectedByUserId" = ${input.adminId},
             "rejectedAt" = CURRENT_TIMESTAMP(3),
             "rejectionReason" = ${input.reason},
             "updatedAt" = CURRENT_TIMESTAMP(3)
       WHERE "id" = ${input.id} AND "status" = 'PROPOSED'
   RETURNING "rejectedAt" AS "at"`;
    return rows[0]?.at ?? null;
  }

  async activate(tx: Tx, input: { id: string }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE "organizations"
         SET "status" = 'ACTIVE',
             "updatedAt" = CURRENT_TIMESTAMP(3)
       WHERE "id" = ${input.id}
         AND "status" = 'APPROVED'
         AND "approvedByUserId" IS NOT NULL
         AND "approvedAt" IS NOT NULL
   RETURNING "id"`;
    return rows.length === 1;
  }

  async suspend(tx: Tx, input: { id: string; adminId: string; reason: string }): Promise<Date | null> {
    const rows = await tx.$queryRaw<{ at: Date }[]>`
      UPDATE "organizations"
         SET "status" = 'SUSPENDED',
             "suspendedByUserId" = ${input.adminId},
             "suspendedAt" = CURRENT_TIMESTAMP(3),
             "suspensionReason" = ${input.reason},
             "updatedAt" = CURRENT_TIMESTAMP(3)
       WHERE "id" = ${input.id} AND "status" = 'ACTIVE'
   RETURNING "suspendedAt" AS "at"`;
    return rows[0]?.at ?? null;
  }

  async reinstate(tx: Tx, input: { id: string }): Promise<Date | null> {
    const rows = await tx.$queryRaw<{ at: Date }[]>`
      UPDATE "organizations"
         SET "status" = 'ACTIVE',
             "reinstatedAt" = CURRENT_TIMESTAMP(3),
             "updatedAt" = CURRENT_TIMESTAMP(3)
       WHERE "id" = ${input.id} AND "status" = 'SUSPENDED'
   RETURNING "reinstatedAt" AS "at"`;
    return rows[0]?.at ?? null;
  }
}
