import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ApiError, api, logoutSession, refreshSession, session } from "../api/http";
import { queryClient } from "../query/queryClient";
import { AuthContext, type AuthStatus, type AuthValue } from "./auth-context";
import { normalizeMe, type CurrentUser } from "./types";

interface AuthProviderProps {
  children: ReactNode;
  bootstrap?: boolean;
}

export function AuthProvider({
  children,
  bootstrap = import.meta.env.MODE !== "test",
}: AuthProviderProps) {
  const [status, setStatus] = useState<AuthStatus>(
    bootstrap ? "loading" : "anonymous",
  );
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [hasToken, setHasToken] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const clearSession = useCallback(() => {
    session.setToken(null);
    setHasToken(false);
    setUser(null);
    setStatus("anonymous");
    queryClient.clear();
  }, []);

  const establish = useCallback(async () => {
    try {
      const me = normalizeMe(await api<unknown>("GET", "/api/v1/auth/me"));
      setUser(me);
      setStatus("authenticated");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        clearSession();
      } else {
        setStatus("unavailable");
      }
    }
  }, [clearSession]);

  const signIn = useCallback(
    async (token: string) => {
      session.setToken(token);
      setHasToken(true);
      setStatus("loading");
      await establish();
    },
    [establish],
  );

  const signOut = useCallback(async () => {
    const ok = await logoutSession();
    clearSession();
    return ok;
  }, [clearSession]);

  const retry = useCallback(() => {
    setStatus("loading");
    setAttempt((count) => count + 1);
  }, []);

  useEffect(() => session.onExpired(clearSession), [clearSession]);

  useEffect(() => {
    if (!bootstrap) return;
    let cancelled = false;
    void (async () => {
      const outcome = await refreshSession();
      if (cancelled) return;
      if (outcome.kind === "expired") {
        setStatus("anonymous");
      } else if (outcome.kind === "unavailable") {
        setStatus("unavailable");
      } else {
        session.setToken(outcome.token);
        setHasToken(true);
        await establish();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bootstrap, attempt, establish]);

  const value = useMemo<AuthValue>(
    () => ({
      status,
      user,
      hasToken,
      signIn,
      signOut,
      clearSession,
      retry,
    }),
    [status, user, hasToken, signIn, signOut, clearSession, retry],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
