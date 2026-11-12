import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { App } from "./App";

const ACCESS_TOKEN = "private-access-token";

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

async function signIn() {
  await userEvent.type(screen.getByLabelText("Email address"), "student@example.test");
  await userEvent.type(screen.getByLabelText("Password"), "Correct-Horse-9!");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("status");
}

describe("App sign-in flow", () => {
  it("keeps the access token in memory and navigates to the home placeholder", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    vi.stubGlobal("fetch", vi.fn(async () => loginResponse()));

    renderApp("/login");
    await signIn();

    expect(screen.getByRole("status")).toHaveTextContent("You are signed in.");
    expect(screen.getByRole("heading", { name: "Home" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/home");
    expect(screen.queryByText(ACCESS_TOKEN)).not.toBeInTheDocument();
    expect(screen.queryByText("student@example.test")).not.toBeInTheDocument();
    expect(window.location.href).not.toContain(ACCESS_TOKEN);
    expect(JSON.stringify(window.history.state ?? "")).not.toContain(ACCESS_TOKEN);
    expect(document.cookie).not.toContain(ACCESS_TOKEN);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(setItem).not.toHaveBeenCalled();
  });

  it("redirects a direct home visit to sign in when there is no in-memory token", () => {
    renderApp("/home");
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByLabelText("Email address")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows no user data and never displays the token on the home page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => loginResponse()));

    renderApp("/login");
    await signIn();

    // The token value must not appear anywhere in the rendered output.
    expect(screen.queryByText(ACCESS_TOKEN)).not.toBeInTheDocument();
    // No element contains the token string in any attribute or text node.
    expect(document.body.innerHTML).not.toContain(ACCESS_TOKEN);
    // The page shows the sign-out button but no account details.
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(screen.queryByText("student@example.test")).not.toBeInTheDocument();
  });
});

describe("App sign-out flow", () => {
  it("calls the logout endpoint with credentials and navigates to /login on success", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(loginResponse())            // login
      .mockResolvedValueOnce(new Response(null, { status: 200 })); // logout
    vi.stubGlobal("fetch", fetchMock);

    renderApp("/login");
    await signIn();

    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/login");

    const logoutCall = fetchMock.mock.calls[1]!;
    expect(String(logoutCall[0])).toContain("/api/v1/auth/logout");
    expect((logoutCall[1] as RequestInit).credentials).toBe("include");
  });

  it("clears the in-memory token even when the logout request fails", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(loginResponse())
      .mockResolvedValueOnce(new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    renderApp("/login");
    await signIn();

    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    // The error message is shown — server session could not be confirmed cleared.
    expect(await screen.findByRole("alert")).toHaveTextContent(/local session has been cleared/i);
    // The sign-in form is NOT shown — user is on the error page, not the login page.
    expect(screen.queryByLabelText("Email address")).not.toBeInTheDocument();
    // The sign-out button is gone — the signed-in view is no longer rendered.
    expect(screen.queryByRole("button", { name: /sign out/i })).not.toBeInTheDocument();
  });

  it("does not send multiple logout requests when the button is clicked repeatedly", async () => {
    let finishLogout!: (r: Response) => void;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(loginResponse())
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { finishLogout = resolve; }));
    vi.stubGlobal("fetch", fetchMock);

    renderApp("/login");
    await signIn();

    await userEvent.dblClick(screen.getByRole("button", { name: "Sign out" }));
    expect(fetchMock).toHaveBeenCalledTimes(2); // login + one logout

    finishLogout(new Response(null, { status: 200 }));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
