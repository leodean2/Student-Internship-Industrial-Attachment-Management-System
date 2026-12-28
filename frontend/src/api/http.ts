import { API_BASE_URL } from "../config";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly requestId: string | null;
  readonly retryAfterSeconds: number | null;
  readonly details: unknown;

  constructor(
    status: number,
    code: string | null,
    message: string,
    requestId: string | null,
    retryAfterSeconds: number | null,
    details: unknown = null,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.retryAfterSeconds = retryAfterSeconds;
    this.details = details;
  }
}

let accessToken: string | null = null;
const expiredListeners = new Set<() => void>();

export const session = {
  getToken: (): string | null => accessToken,
  setToken: (token: string | null): void => {
    accessToken = token;
  },
  onExpired(listener: () => void): () => void {
    expiredListeners.add(listener);
    return () => {
      expiredListeners.delete(listener);
    };
  },
};

export type RefreshOutcome =
  | { kind: "ok"; token: string }
  | { kind: "expired" }
  | { kind: "unavailable" };

const REFRESH_RETRY_DELAY_MS = 400;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function readAccessToken(response: Response): Promise<string | null> {
  const data: unknown = await response.json().catch(() => null);
  if (typeof data !== "object" || data === null) return null;
  const record = data as Record<string, unknown>;
  return typeof record.accessToken === "string" && record.accessToken.length > 0
    ? record.accessToken
    : null;
}

async function callRefresh(): Promise<RefreshOutcome> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(`${API_BASE_URL}/api/v1/auth/refresh`, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
      });
    } catch {
      return { kind: "unavailable" };
    }

    if (response.status === 409 && attempt === 0) {
      await sleep(REFRESH_RETRY_DELAY_MS);
      continue;
    }
    if (response.status === 401 || response.status === 409) return { kind: "expired" };
    if (!response.ok) return { kind: "unavailable" };
    const token = await readAccessToken(response);
    return token ? { kind: "ok", token } : { kind: "unavailable" };
  }
  return { kind: "expired" };
}

let refreshing: Promise<RefreshOutcome> | null = null;

export function refreshSession(): Promise<RefreshOutcome> {
  refreshing ??= callRefresh().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

export async function logoutSession(): Promise<boolean> {
  try {
    const response = await fetch(`${API_BASE_URL}/api/v1/auth/logout`, {
      method: "POST",
      credentials: "include",
      cache: "no-store",
    });
    return response.ok;
  } catch {
    return false;
  }
}

export interface RequestOptions {
  body?: unknown;
  form?: FormData;
  query?: Record<string, string | number | boolean | undefined>;
  signal?: AbortSignal;
  auth?: boolean;
}

async function send(method: string, path: string, options: RequestOptions, token: string | null): Promise<Response> {
  const url = new URL(`${API_BASE_URL}${path}`, window.location.origin);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }

  const headers = new Headers();
  if (token) headers.set("Authorization", `Bearer ${token}`);

  let body: BodyInit | undefined;
  if (options.form) {
    body = options.form;
  } else if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(options.body);
  }

  try {
    return await fetch(url.toString(), {
      method,
      headers,
      body,
      credentials: "omit",
      cache: "no-store",
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, "NETWORK", "Cannot reach the server.", null, null);
  }
}

async function toApiError(response: Response): Promise<ApiError> {
  const body: unknown = await response.json().catch(() => null);
  const bodyRecord = typeof body === "object" && body !== null
    ? (body as Record<string, unknown>)
    : {};
  const record = typeof bodyRecord.error === "object" && bodyRecord.error !== null
    ? (bodyRecord.error as Record<string, unknown>)
    : bodyRecord;
  const retryHeader = response.headers.get("Retry-After");
  const retry = retryHeader === null ? NaN : Number(retryHeader);
  return new ApiError(
    response.status,
    typeof record.code === "string" ? record.code : null,
    typeof record.message === "string" ? record.message : `Request failed (${response.status}).`,
    typeof record.requestId === "string" ? record.requestId : null,
    Number.isInteger(retry) && retry >= 0 ? retry : null,
    record.details ?? record.issues ?? null,
  );
}

async function finish<T>(response: Response): Promise<T> {
  if (!response.ok) throw await toApiError(response);
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export async function api<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
  const usedToken = options.auth === false ? null : accessToken;
  const first = await send(method, path, options, usedToken);
  if (first.status !== 401 || options.auth === false) return finish<T>(first);

  const latest = accessToken;
  if (latest && latest !== usedToken) {
    return finish<T>(await send(method, path, options, latest));
  }

  const outcome = await refreshSession();
  if (outcome.kind === "ok") {
    accessToken = outcome.token;
    return finish<T>(await send(method, path, options, outcome.token));
  }
  if (outcome.kind === "expired") {
    accessToken = null;
    for (const listener of expiredListeners) listener();
  }
  return finish<T>(first);
}
