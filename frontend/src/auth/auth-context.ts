import { createContext, useContext } from "react";
import type { CurrentUser } from "./types";

export type AuthStatus =
  | "loading"
  | "authenticated"
  | "anonymous"
  | "unavailable";

export interface AuthValue {
  status: AuthStatus;
  user: CurrentUser | null;
  hasToken: boolean;
  signIn(token: string): Promise<void>;
  signOut(): Promise<boolean>;
  clearSession(): void;
  retry(): void;
}

export const AuthContext = createContext<AuthValue | null>(null);

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider.");
  return value;
}
