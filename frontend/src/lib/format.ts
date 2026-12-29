export const humanize = (value: string): string =>
  value.toLowerCase().replace(/_/g, " ").replace(/^./, (character) => character.toUpperCase());

export function formatDate(value: unknown): string {
  return typeof value === "string" && value !== ""
    ? new Date(value).toLocaleDateString()
    : "—";
}

export function pickName(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value !== "object" || value === null) return "—";
  const record = value as Record<string, unknown>;
  if (typeof record.name === "string") return record.name;
  const user = record.user;
  if (typeof user === "object" && user !== null) {
    const name = (user as Record<string, unknown>).name;
    if (typeof name === "string") return name;
  }
  return "—";
}
