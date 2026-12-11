export const UNIVERSITY_SUPERVISOR_ROLE = "UNIVERSITY_SUPERVISOR" as const;
export const ORGANIZATION_SUPERVISOR_ROLE = "ORGANIZATION_SUPERVISOR" as const;

export const INVITATION_ROLES = [UNIVERSITY_SUPERVISOR_ROLE, ORGANIZATION_SUPERVISOR_ROLE] as const;
export type InvitationRole = (typeof INVITATION_ROLES)[number];

export const isInvitationRole = (value: string): value is InvitationRole =>
  (INVITATION_ROLES as readonly string[]).includes(value);
