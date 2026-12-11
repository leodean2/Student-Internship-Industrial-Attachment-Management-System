import { OrganizationStatus } from "@prisma/client";

/** Only ACTIVE organizations accept new applications. PROPOSED, APPROVED, REJECTED and SUSPENDED do not. */
export const canAcceptApplications = (org: { status: OrganizationStatus }): boolean =>
  org.status === OrganizationStatus.ACTIVE;

/** Supervisor invitations are a separate workflow: allowed for APPROVED or ACTIVE organizations. */
export const canReceiveSupervisorInvitation = (org: { status: OrganizationStatus }): boolean =>
  org.status === OrganizationStatus.APPROVED || org.status === OrganizationStatus.ACTIVE;
