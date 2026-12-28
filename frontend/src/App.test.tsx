import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { App } from "./App";

const ACCESS_TOKEN = "private-access-token";
const STUDENT = {
  userId: "student-1",
  status: "ACTIVE",
  roles: ["STUDENT"],
  profileIds: { student: "profile-1", organizationSupervisor: [] },
};

function renderApp(path: string) {
  window.history.replaceState(null, "", path);
  return render(<BrowserRouter><App /></BrowserRouter>);
}

function loginResponse() {
  return new Response(
    JSON.stringify({ accessToken: ACCESS_TOKEN, tokenType: "Bearer", expiresIn: 900 }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function meResponse() {
  return new Response(JSON.stringify(STUDENT), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function dashboardResponse() {
  return new Response(JSON.stringify({
    currentAttachment: null,
    missingPeriods: { count: 0, items: [], truncated: false },
  }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function appFetch(loginCalls = 1) {
  let loginCount = 0;
  return vi.fn(async (...args: Parameters<typeof fetch>) => {
    const [input] = args;
    const url = String(input);
    if (url.includes("/auth/login")) {
      loginCount += 1;
      if (loginCount <= loginCalls) return loginResponse();
    }
    if (url.includes("/auth/me")) return meResponse();
    if (url.includes("/dashboards/student")) return dashboardResponse();
    if (url.includes("/auth/logout")) return new Response(null, { status: 204 });
    if (url.includes("/notifications")) return new Response(JSON.stringify({ count: 0 }), { status: 200 });
    return new Response(null, { status: 404 });
  });
}

async function signIn() {
  await userEvent.type(screen.getByLabelText("Email address"), "student@example.test");
  await userEvent.type(screen.getByLabelText("Password"), "Correct-Horse-9!");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("heading", { name: "Student dashboard" });
}

describe("App sign-in flow", () => {
  it("keeps the access token in memory and navigates to the student dashboard", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    vi.stubGlobal("fetch", appFetch());

    renderApp("/login");
    await signIn();

    expect(await screen.findByRole("heading", { name: "Student dashboard" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/app/student");
    expect(screen.queryByText(ACCESS_TOKEN)).not.toBeInTheDocument();
    expect(window.location.href).not.toContain(ACCESS_TOKEN);
    expect(JSON.stringify(window.history.state ?? "")).not.toContain(ACCESS_TOKEN);
    expect(document.cookie).not.toContain(ACCESS_TOKEN);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(setItem).not.toHaveBeenCalled();
  });

  it("redirects a direct app visit to sign in when there is no in-memory token", () => {
    renderApp("/app");
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByLabelText("Email address")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows no token on the student dashboard", async () => {
    vi.stubGlobal("fetch", appFetch());

    renderApp("/login");
    await signIn();

    await screen.findByRole("heading", { name: "Student dashboard" });
    expect(screen.queryByText(ACCESS_TOKEN)).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(ACCESS_TOKEN);
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  });
});

describe("App sign-out flow", () => {
  it("calls the logout endpoint with credentials and navigates to /login on success", async () => {
    const fetchMock = appFetch();
    vi.stubGlobal("fetch", fetchMock);

    renderApp("/login");
    await signIn();
    await screen.findByRole("heading", { name: "Student dashboard" });
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/login");

    const logoutCall = fetchMock.mock.calls.find((call) =>
      String(call[0]).includes("/api/v1/auth/logout"),
    )!;
    expect(String(logoutCall[0])).toContain("/api/v1/auth/logout");
    expect((logoutCall[1] as RequestInit).credentials).toBe("include");
  });

  it("clears the in-memory token even when the logout request fails", async () => {
    const fetchMock = appFetch();
    const original = fetchMock.getMockImplementation();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/auth/logout")) {
        return new Response(null, { status: 500 });
      }
      return original!(input);
    }));

    renderApp("/login");
    await signIn();
    await screen.findByRole("heading", { name: "Student dashboard" });

    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/login");
    expect(screen.getByLabelText("Email address")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sign out/i })).not.toBeInTheDocument();
  });

  it("does not send multiple logout requests when the button is clicked repeatedly", async () => {
    let finishLogout!: (r: Response) => void;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/auth/login")) return loginResponse();
      if (url.includes("/auth/me")) return meResponse();
      if (url.includes("/dashboards/student")) return dashboardResponse();
      if (url.includes("/notifications")) return new Response(JSON.stringify({ count: 0 }), { status: 200 });
      if (url.includes("/auth/logout")) {
        return new Promise<Response>((resolve) => { finishLogout = resolve; });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderApp("/login");
    await signIn();
    await screen.findByRole("heading", { name: "Student dashboard" });

    await userEvent.dblClick(screen.getByRole("button", { name: "Sign out" }));
    const logoutCalls = fetchMock.mock.calls.filter((call) =>
      String(call[0]).includes("/auth/logout"),
    );
    expect(logoutCalls).toHaveLength(1);

    finishLogout(new Response(null, { status: 200 }));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter((call) =>
      String(call[0]).includes("/auth/logout"),
    )).toHaveLength(1);
  });
});
