import { QueryClientProvider } from "@tanstack/react-query";
import { Route, Routes } from "react-router-dom";
import { AuthProvider } from "./auth/AuthProvider";
import { useAuth } from "./auth/auth-context";
import { RequireAuth, RequireRole, RoleRedirect, RootRedirect } from "./auth/guards";
import { DashboardPage } from "./features/dashboard/DashboardPage";
import { NotificationsPage } from "./features/notifications/NotificationsPage";
import { AppLayout } from "./layouts/AppLayout";
import { AcceptInvitationPage } from "./pages/AcceptInvitationPage";
import { ForgotPasswordPage } from "./pages/ForgotPasswordPage";
import { LoginPage } from "./pages/LoginPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { ResetPasswordPage } from "./pages/ResetPasswordPage";
import { VerifyEmailPage } from "./pages/VerifyEmailPage";
import { queryClient } from "./query/queryClient";

function AppRoutes() {
  const auth = useAuth();
  return (
    <Routes>
      <Route path="/" element={<RootRedirect />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
      <Route path="/login" element={<LoginPage onLogin={(token) => void auth.signIn(token)} />} />

      <Route path="/app" element={<RequireAuth />}>
        <Route element={<AppLayout />}>
          <Route index element={<RoleRedirect />} />
          <Route path="notifications" element={<NotificationsPage />} />
          <Route element={<RequireRole role="STUDENT" />}>
            <Route path="student" element={<DashboardPage endpoint="student" title="Student dashboard" />} />
          </Route>
          <Route element={<RequireRole role="UNIVERSITY_SUPERVISOR" />}>
            <Route path="university" element={<DashboardPage endpoint="university" title="University Supervisor dashboard" />} />
          </Route>
          <Route element={<RequireRole role="ORGANIZATION_SUPERVISOR" />}>
            <Route path="organization" element={<DashboardPage endpoint="organization" title="Organization Supervisor dashboard" />} />
          </Route>
          <Route element={<RequireRole role="ADMIN" />}>
            <Route path="admin" element={<DashboardPage endpoint="admin" title="Admin dashboard" />} />
          </Route>
        </Route>
      </Route>

      <Route path="/home" element={<RootRedirect />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </QueryClientProvider>
  );
}
