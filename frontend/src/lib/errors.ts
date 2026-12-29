import { ApiError } from "../api/http";

export function messageFor(error: unknown, fallback = "Something went wrong. Please try again."): string {
  if (!(error instanceof ApiError)) return fallback;
  if (error.status === 0) return "Cannot reach the server. Check your connection.";
  if (error.status === 429) {
    return error.retryAfterSeconds
      ? `Too many attempts. Try again in ${error.retryAfterSeconds} seconds.`
      : "Too many attempts. Please wait and try again.";
  }
  if (error.status >= 500) return "The server had a problem. Please try again shortly.";
  return error.message;
}

export function fieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  const raw = error.details;
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : typeof raw === "object" && raw !== null && Array.isArray((raw as { issues?: unknown }).issues)
      ? (raw as { issues: unknown[] }).issues
      : [];
  const result: Record<string, string> = {};
  for (const entry of list) {
    if (typeof entry !== "object" || entry === null) continue;
    const { path, message } = entry as { path?: unknown; message?: unknown };
    const key = Array.isArray(path)
      ? String(path[path.length - 1] ?? "")
      : typeof path === "string"
        ? path.split(".").pop() ?? ""
        : "";
    if (key && typeof message === "string" && !(key in result)) result[key] = message;
  }
  return result;
}
