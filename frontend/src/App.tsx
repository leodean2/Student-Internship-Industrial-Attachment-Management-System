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
import { RegisterPage } from "./pages/RegisterPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { ResetPasswordPage } from "./pages/ResetPasswordPage";
import { VerifyEmailPage } from "./pages/VerifyEmailPage";
import { queryClient } from "./query/queryClient";
import { StudentLayout } from "./features/student/StudentLayout";
import { ProfilePage } from "./features/student/ProfilePage";
import { ApplicationsListPage } from "./features/student/ApplicationsListPage";
import { NewApplicationPage } from "./features/student/NewApplicationPage";
import { ApplicationDetailPage } from "./features/student/ApplicationDetailPage";
import { OrganizationLayout } from "./features/organization/OrganizationLayout";
import { OrgApplicationsPage } from "./features/organization/OrgApplicationsPage";
import { OrgApplicationDetailPage } from "./features/organization/OrgApplicationDetailPage";
import { AdminLayout } from "./features/admin/AdminLayout";
import { AdminApplicationsPage } from "./features/admin/AdminApplicationsPage";
import { AdminApplicationDetailPage } from "./features/admin/AdminApplicationDetailPage";
import { AdminNewApplicationPage } from "./features/admin/AdminNewApplicationPage";
import { AdminAttachmentsPage } from "./features/admin/AdminAttachmentsPage";
import { AdminAttachmentDetailPage } from "./features/admin/AdminAttachmentDetailPage";

function AppRoutes() {
  const auth = useAuth();
  return (
    <Routes>
      <Route path="/" element={<RootRedirect />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/login" element={<LoginPage onLogin={(token) => void auth.signIn(token)} />} />

      <Route path="/app" element={<RequireAuth />}>
        <Route element={<AppLayout />}>
          <Route index element={<RoleRedirect />} />
          <Route path="notifications" element={<NotificationsPage />} />
          <Route element={<RequireRole role="STUDENT" />}>
            <Route path="student" element={<StudentLayout />}>
              <Route index element={<DashboardPage endpoint="student" title="Student dashboard" />} />
              <Route path="profile" element={<ProfilePage />} />
              <Route path="applications" element={<ApplicationsListPage />} />
              <Route path="applications/new" element={<NewApplicationPage />} />
              <Route path="applications/:id" element={<ApplicationDetailPage />} />
            </Route>
          </Route>
          <Route element={<RequireRole role="UNIVERSITY_SUPERVISOR" />}>
            <Route path="university" element={<DashboardPage endpoint="university" title="University Supervisor dashboard" />} />
          </Route>
          <Route element={<RequireRole role="ORGANIZATION_SUPERVISOR" />}>
            <Route path="organization" element={<OrganizationLayout />}>
              <Route index element={<DashboardPage endpoint="organization" title="Organization Supervisor dashboard" />} />
              <Route path="applications" element={<OrgApplicationsPage />} />
              <Route path="applications/:id" element={<OrgApplicationDetailPage />} />
            </Route>
          </Route>
          <Route element={<RequireRole role="ADMIN" />}>
            <Route path="admin" element={<AdminLayout />}>
              <Route index element={<DashboardPage endpoint="admin" title="Admin dashboard" />} />
              <Route path="applications" element={<AdminApplicationsPage />} />
              <Route path="applications/new" element={<AdminNewApplicationPage />} />
              <Route path="applications/:id" element={<AdminApplicationDetailPage />} />
              <Route path="attachments" element={<AdminAttachmentsPage />} />
              <Route path="attachments/:id" element={<AdminAttachmentDetailPage />} />
            </Route>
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
