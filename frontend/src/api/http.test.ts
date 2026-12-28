import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, session } from "./http";

const fetchMock = vi.fn();
const json = (
  status: number,
  body: unknown = {},
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
const urlOf = (call: unknown[]) => String(call[0]);
const authOf = (call: unknown[]) =>
  new Headers((call[1] as RequestInit).headers).get("Authorization");
const refreshCalls = () =>
  fetchMock.mock.calls.filter((call) =>
    urlOf(call).includes("/auth/refresh"),
  );

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  session.setToken(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("api", () => {
  it("sends the bearer token and returns the JSON body", async () => {
    session.setToken("tok");
    fetchMock.mockResolvedValueOnce(json(200, { hello: "world" }));
    await expect(api("GET", "/api/v1/things")).resolves.toEqual({ hello: "world" });
    expect(authOf(fetchMock.mock.calls[0]!)).toBe("Bearer tok");
  });

  it("refreshes once on a 401 and retries with the new token", async () => {
    session.setToken("old");
    fetchMock
      .mockResolvedValueOnce(json(401))
      .mockResolvedValueOnce(json(200, { accessToken: "new" }))
      .mockResolvedValueOnce(json(200, { ok: true }));
    await expect(api("GET", "/api/v1/things")).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls.map((call) =>
      urlOf(call).includes("/auth/refresh"),
    )).toEqual([false, true, false]);
    expect(authOf(fetchMock.mock.calls[2]!)).toBe("Bearer new");
    expect(session.getToken()).toBe("new");
  });

  it("shares a single refresh between concurrent 401s", async () => {
    session.setToken("old");
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (String(url).includes("/auth/refresh")) {
        return json(200, { accessToken: "new" });
      }
      return new Headers(init.headers).get("Authorization") === "Bearer new"
        ? json(200, { ok: true })
        : json(401);
    });
    await Promise.all([
      api("GET", "/a"),
      api("GET", "/b"),
      api("GET", "/c"),
    ]);
    expect(refreshCalls()).toHaveLength(1);
  });

  it("retries a refresh once after a 409 from another tab", async () => {
    vi.useFakeTimers();
    session.setToken("old");
    fetchMock
      .mockResolvedValueOnce(json(401))
      .mockResolvedValueOnce(json(409))
      .mockResolvedValueOnce(json(200, { accessToken: "new" }))
      .mockResolvedValueOnce(json(200, { ok: true }));
    const result = api("GET", "/api/v1/things");
    await vi.advanceTimersByTimeAsync(500);
    await expect(result).resolves.toEqual({ ok: true });
    expect(refreshCalls()).toHaveLength(2);
  });

  it("signals an expired session when refresh is rejected", async () => {
    const expired = vi.fn();
    const unsubscribe = session.onExpired(expired);
    session.setToken("old");
    fetchMock
      .mockResolvedValueOnce(json(401, { error: {
        code: "UNAUTHENTICATED",
        message: "Sign in again.",
        requestId: "r1",
      } }))
      .mockResolvedValueOnce(json(401));
    await expect(api("GET", "/api/v1/things")).rejects.toMatchObject({
      status: 401,
      code: "UNAUTHENTICATED",
      requestId: "r1",
    });
    expect(expired).toHaveBeenCalledTimes(1);
    expect(session.getToken()).toBeNull();
    unsubscribe();
  });

  it("does not try to refresh public requests", async () => {
    fetchMock.mockResolvedValueOnce(json(401));
    await expect(api("POST", "/api/v1/auth/login", {
      auth: false,
      body: {},
    })).rejects.toMatchObject({ status: 401 });
    expect(refreshCalls()).toHaveLength(0);
  });

  it("maps error bodies and Retry-After", async () => {
    session.setToken("tok");
    fetchMock.mockResolvedValueOnce(json(429, { error: {
      code: "RATE_LIMITED",
      message: "Slow down.",
      requestId: "r2",
      details: [{ path: "item", message: "Too many requests." }],
    } }, { "Retry-After": "30" }));
    await expect(api("GET", "/api/v1/things")).rejects.toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
      message: "Slow down.",
      requestId: "r2",
      retryAfterSeconds: 30,
      details: [{ path: "item", message: "Too many requests." }],
    });
  });

  it("reports network failures as status 0", async () => {
    session.setToken("tok");
    fetchMock.mockRejectedValueOnce(new TypeError("failed"));
    await expect(api("GET", "/api/v1/things")).rejects.toMatchObject({
      status: 0,
      code: "NETWORK",
    });
  });
});
