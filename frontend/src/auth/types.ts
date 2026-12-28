import { isRole, type Role } from "./roles";

export interface CurrentUser {
  userId: string | null;
  name: string | null;
  email: string | null;
  roles: Role[];
}

export function normalizeMe(data: unknown): CurrentUser {
  const record =
    typeof data === "object" && data !== null
      ? (data as Record<string, unknown>)
      : {};
  const text = (value: unknown) =>
    typeof value === "string" ? value : null;
  const roles = Array.isArray(record.roles)
    ? record.roles.filter(isRole)
    : [];
  return {
    userId: text(record.userId) ?? text(record.id),
    name: text(record.name),
    email: text(record.email),
    roles,
  };
}
