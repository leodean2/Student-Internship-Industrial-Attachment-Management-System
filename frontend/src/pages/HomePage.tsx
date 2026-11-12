import { useRef, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { postJson } from "../api/client";
import { Page } from "../components/Page";

export const SIGN_OUT_FAILURE_MESSAGE =
  "Your local session has been cleared, but we could not confirm sign-out on the server. Close this browser if you are on a shared device.";

export function HomePage({
  isSignedIn,
  onSignOut,
  onSignOutError,
  signOutError,
}: {
  isSignedIn: boolean;
  onSignOut: () => void;
  onSignOutError: () => void;
  signOutError: boolean;
}) {
  if (!isSignedIn && !signOutError) return <Navigate to="/login" replace />;

  if (signOutError) {
    return (
      <Page title="Sign in">
        <p role="alert" className="error">{SIGN_OUT_FAILURE_MESSAGE}</p>
      </Page>
    );
  }

  return <SignedInView onSignOut={onSignOut} onSignOutError={onSignOutError} />;
}

function SignedInView({ onSignOut, onSignOutError }: { onSignOut: () => void; onSignOutError: () => void }) {
  const [status, setStatus] = useState<"idle" | "signing_out">("idle");
  const inFlight = useRef(false);
  const navigate = useNavigate();

  async function handleSignOut() {
    if (inFlight.current) return;
    inFlight.current = true;
    setStatus("signing_out");

    const result = await postJson("/api/v1/auth/logout", {}, { credentials: "include" });

    if (result.ok) {
      onSignOut();
      navigate("/login");
    } else {
      // Clear the token locally and surface the error — server session may still be live.
      onSignOutError();
    }
  }

  return (
    <Page title="Home">
      <p role="status">You are signed in.</p>
      <button
        type="button"
        onClick={handleSignOut}
        disabled={status === "signing_out"}
      >
        {status === "signing_out" ? "Signing out…" : "Sign out"}
      </button>
    </Page>
  );
}
