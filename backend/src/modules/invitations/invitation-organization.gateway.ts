import type { OrganizationStatus } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";

export interface InvitationOrganizationGateway {
  /**
   * Locks the organization row FOR SHARE: lifecycle transitions (which take FOR UPDATE)
   * wait until this transaction ends, so the status cannot change under the check.
   */
  lockForInvitation(tx: Tx, organizationId: string): Promise<{ status: OrganizationStatus } | null>;
  insertSupervisorProfile(tx: Tx, data: { id: string; userId: string; organizationId: string }): Promise<void>;
}

export class PrismaInvitationOrganizationGateway implements InvitationOrganizationGateway {
  async lockForInvitation(tx: Tx, organizationId: string): Promise<{ status: OrganizationStatus } | null> {
    const rows = await tx.$queryRaw<{ status: OrganizationStatus }[]>`
      SELECT status::text AS status FROM organizations WHERE id = ${organizationId} FOR SHARE`;
    return rows[0] ?? null;
  }

  async insertSupervisorProfile(
    tx: Tx,
    data: { id: string; userId: string; organizationId: string },
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO organization_supervisor_profiles ("id", "userId", "organizationId")
      VALUES (${data.id}, ${data.userId}, ${data.organizationId})`;
  }
}
