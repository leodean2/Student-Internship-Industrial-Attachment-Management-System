import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ReasonForm } from "./ReasonForm";

describe("ReasonForm", () => {
  it("keeps confirm disabled until the reason is long enough, then sends it trimmed", async () => {
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    render(<ReasonForm label="Reason" confirmLabel="Reject" onConfirm={onConfirm} onBack={() => undefined} />);
    const confirm = screen.getByRole("button", { name: "Reject" });
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText("Reason"), "  Not eligible  ");
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith("Not eligible");
  });
});
