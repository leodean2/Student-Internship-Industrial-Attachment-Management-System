import type { Tx } from "../../infrastructure/transaction";

export interface OrganizationOption { id: string; name: string }
export interface TerminationReasonOption { id: string; code: string; name: string }
export interface CriterionOption { id: string; code: string; name: string; weight: string }
export interface UniversitySupervisorEntry { id: string; userId: string; name: string; email: string; staffId: string | null }
export interface OrganizationSupervisorEntry { id: string; userId: string; name: string; email: string; organizationId: string }
export interface StudentEntry { id: string; userId: string; name: string; email: string; registrationNumber: string | null; course: string | null }
export interface DirectoryPaging { search?: string; limit: number; cursor?: string }

export interface LookupRepository {
  activeOrganizations(tx: Tx): Promise<OrganizationOption[]>;
  activeTerminationReasons(tx: Tx): Promise<TerminationReasonOption[]>;
  industryCriteria(tx: Tx): Promise<CriterionOption[]>;
  universitySupervisors(tx: Tx, paging: DirectoryPaging): Promise<UniversitySupervisorEntry[]>;
  organizationSupervisors(tx: Tx, organizationId: string): Promise<OrganizationSupervisorEntry[]>;
  students(tx: Tx, paging: DirectoryPaging): Promise<StudentEntry[]>;
}

export class PrismaLookupRepository implements LookupRepository {
  async activeOrganizations(tx: Tx): Promise<OrganizationOption[]> {
    return tx.organization.findMany({
      where: { status: "ACTIVE" },
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: 500,
    });
  }

  async activeTerminationReasons(tx: Tx): Promise<TerminationReasonOption[]> {
    return tx.terminationReasonCategory.findMany({
      where: { isActive: true },
      select: { id: true, code: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
  }

  async industryCriteria(tx: Tx): Promise<CriterionOption[]> {
    const rows = await tx.evaluationCriterion.findMany({
      where: { evaluationType: "INDUSTRY", isActive: true },
      select: { id: true, code: true, name: true, weight: true },
      orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
    });
    return rows.map((row) => ({ ...row, weight: row.weight.toFixed(2) }));
  }

  async universitySupervisors(tx: Tx, paging: DirectoryPaging): Promise<UniversitySupervisorEntry[]> {
    const where = {
      user: {
        status: "ACTIVE" as const,
        ...(paging.search ? { name: { contains: paging.search, mode: "insensitive" as const } } : {}),
      },
    };
    const rows = paging.cursor
      ? await tx.universitySupervisorProfile.findMany({
          where,
          select: { id: true, staffId: true, user: { select: { id: true, name: true, email: true } } },
          orderBy: [{ user: { name: "asc" } }, { id: "asc" }],
          take: paging.limit,
          cursor: { id: paging.cursor },
          skip: 1,
        })
      : await tx.universitySupervisorProfile.findMany({
          where,
          select: { id: true, staffId: true, user: { select: { id: true, name: true, email: true } } },
          orderBy: [{ user: { name: "asc" } }, { id: "asc" }],
          take: paging.limit,
        });
    return rows.map((row) => ({
      id: row.id,
      userId: row.user.id,
      name: row.user.name,
      email: row.user.email,
      staffId: row.staffId,
    }));
  }

  async organizationSupervisors(tx: Tx, organizationId: string): Promise<OrganizationSupervisorEntry[]> {
    const rows = await tx.organizationSupervisorProfile.findMany({
      where: { organizationId, user: { status: "ACTIVE" } },
      select: { id: true, organizationId: true, user: { select: { id: true, name: true, email: true } } },
      orderBy: [{ user: { name: "asc" } }, { id: "asc" }],
      take: 200,
    });
    return rows.map((row) => ({
      id: row.id,
      userId: row.user.id,
      name: row.user.name,
      email: row.user.email,
      organizationId: row.organizationId,
    }));
  }

  async students(tx: Tx, paging: DirectoryPaging): Promise<StudentEntry[]> {
    const search = paging.search;
    const where = {
      registrationStatus: "CONFIRMED" as const,
      user: { status: "ACTIVE" as const },
      ...(search
        ? {
            OR: [
              { registrationNumber: { contains: search, mode: "insensitive" as const } },
              { user: { name: { contains: search, mode: "insensitive" as const } } },
            ],
          }
        : {}),
    };
    const select = {
      id: true,
      registrationNumber: true,
      course: true,
      user: { select: { id: true, name: true, email: true } },
    } as const;
    const orderBy = [{ user: { name: "asc" as const } }, { id: "asc" as const }];
    const rows = paging.cursor
      ? await tx.studentProfile.findMany({
          where,
          select,
          orderBy,
          take: paging.limit,
          cursor: { id: paging.cursor },
          skip: 1,
        })
      : await tx.studentProfile.findMany({ where, select, orderBy, take: paging.limit });
    return rows.map((row) => ({
      id: row.id,
      userId: row.user.id,
      name: row.user.name,
      email: row.user.email,
      registrationNumber: row.registrationNumber,
      course: row.course,
    }));
  }
}
