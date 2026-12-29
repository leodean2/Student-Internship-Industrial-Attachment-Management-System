import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/http";
import { RegisterPage } from "./RegisterPage";

vi.mock("../api/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/http")>()),
  api: vi.fn(),
}));

async function fillForm(confirm: string) {
  const user = userEvent.setup();
  render(<MemoryRouter><RegisterPage /></MemoryRouter>);
  await user.type(screen.getByLabelText("Full name"), "Test Student");
  await user.type(screen.getByLabelText("Email"), "student@example.test");
  await user.type(screen.getByLabelText("Registration number"), "CIT-221-029/2023");
  await user.type(screen.getByLabelText("Password"), "a-long-password-1");
  await user.type(screen.getByLabelText("Confirm password"), confirm);
  await user.click(screen.getByRole("button", { name: "Create account" }));
}

describe("RegisterPage", () => {
  beforeEach(() => vi.mocked(api).mockReset());
  it("does not call the server when passwords differ", async () => {
    await fillForm("different");
    expect(await screen.findByText("Passwords do not match.")).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });
  it("registers and tells the student to check email", async () => {
    vi.mocked(api).mockResolvedValueOnce(undefined);
    await fillForm("a-long-password-1");
    expect(await screen.findByText("Check your email")).toBeInTheDocument();
  });
});
