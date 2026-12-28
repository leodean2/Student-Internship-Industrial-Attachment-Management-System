export const ROLES = [
  "ADMIN",
  "UNIVERSITY_SUPERVISOR",
  "ORGANIZATION_SUPERVISOR",
  "STUDENT",
] as const;

export type Role = (typeof ROLES)[number];

export const ROLE_PATH: Record<Role, string> = {
  ADMIN: "admin",
  UNIVERSITY_SUPERVISOR: "university",
  ORGANIZATION_SUPERVISOR: "organization",
  STUDENT: "student",
};

export const ROLE_LABEL: Record<Role, string> = {
  ADMIN: "Admin",
  UNIVERSITY_SUPERVISOR: "University Supervisor",
  ORGANIZATION_SUPERVISOR: "Organization Supervisor",
  STUDENT: "Student",
};

export const isRole = (value: unknown): value is Role =>
  typeof value === "string" && (ROLES as readonly string[]).includes(value);

export const primaryRole = (roles: readonly Role[]): Role | null =>
  ROLES.find((role) => roles.includes(role)) ?? null;
