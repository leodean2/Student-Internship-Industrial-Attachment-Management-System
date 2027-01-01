import cors from "cors";
import express, { type Express, Router } from "express";
import helmet from "helmet";
import type { Logger } from "./infrastructure/logger";
import { createAuthenticate, requireRole } from "./modules/auth/auth.middleware";
import { createAuthRouter } from "./modules/auth/auth.routes";
import type { ActorContextService } from "./modules/auth/actor-context.service";
import { createLoginRouter } from "./modules/auth/login.routes";
import type { LoginService } from "./modules/auth/login.service";
import { createInvitationRouter } from "./modules/invitations/invitation.routes";
import type { InvitationService } from "./modules/invitations/invitation.service";
import { createStudentRegistrationRouter } from "./modules/student-registration/student-registration.routes";
import type { StudentRegistrationService } from "./modules/student-registration/student-registration.service";
import { createRegistrationReviewerRouter } from "./modules/registration-reviewer/registration-reviewer.routes";
import type { RegistrationReviewerService } from "./modules/registration-reviewer/registration-reviewer.service";
import { createStudentRosterRouter } from "./modules/student-roster/student-roster.routes";
import type { StudentRosterService } from "./modules/student-roster/student-roster.service";
import { createRegistrationReviewRouter } from "./modules/registration-review/registration-review.routes";
import type { RegistrationReviewService } from "./modules/registration-review/registration-review.service";
import { createStudentProfileRouter } from "./modules/student-profile/student-profile.routes";
import type { StudentProfileService } from "./modules/student-profile/student-profile.service";
import { createAccountDeactivationRouter } from "./modules/account-deactivation/account-deactivation.routes";
import type { AccountDeactivationService } from "./modules/account-deactivation/account-deactivation.service";
import { createOrganizationRouter } from "./modules/organization/organization.routes";
import type { OrganizationService } from "./modules/organization/organization.service";
import { createApplicationRouter } from "./modules/application/application.routes";
import type { ApplicationService } from "./modules/application/application.service";
import { createApplicationAdminRouter } from "./modules/application/application-admin.routes";
import type { ApplicationAdminService } from "./modules/application/application-admin.service";
import { createApplicationOrgRouter } from "./modules/application/application-org.routes";
import type { ApplicationOrgService } from "./modules/application/application-org.service";
import { createEvaluationCriteriaRouter } from "./modules/evaluation-criterion/evaluation-criteria.routes";
import type { EvaluationCriteriaService } from "./modules/evaluation-criterion/evaluation-criteria.service";
import {
  createIndustryEvaluationOrgRouter,
  createIndustryEvaluationUniversityRouter,
} from "./modules/industry-evaluation/industry-evaluation.routes";
import type { IndustryEvaluationService } from "./modules/industry-evaluation/industry-evaluation.service";
import { createFinalEvaluationRouter } from "./modules/final-evaluation/final-evaluation.routes";
import type { FinalEvaluationService } from "./modules/final-evaluation/final-evaluation.service";
import {
  createFinalEvaluationAdminRouter,
  createFinalEvaluationStudentRouter,
} from "./modules/final-evaluation/final-evaluation-results.routes";
import type { FinalEvaluationAdminService } from "./modules/final-evaluation/final-evaluation-admin.service";
import type { FinalEvaluationStudentService } from "./modules/final-evaluation/final-evaluation-student.service";
import { createNotificationRouter } from "./modules/notification/notification.routes";
import type { NotificationInboxService } from "./modules/notification/notification-inbox.service";
import { createReportingScheduleRouter } from "./modules/reporting-schedule/reporting-schedule.routes";
import type { ReportingScheduleService } from "./modules/reporting-schedule/reporting-schedule.service";
import { createTerminationReasonRouter } from "./modules/termination-reason/termination-reason.routes";
import type { TerminationReasonService } from "./modules/termination-reason/termination-reason.service";
import { createDocumentTypeRouter } from "./modules/document-type/document-type.routes";
import type { DocumentTypeService } from "./modules/document-type/document-type.service";
import { createAttachmentAdminRouter, createAttachmentStudentRouter } from "./modules/attachment/attachment.routes";
import type { AttachmentService } from "./modules/attachment/attachment.service";
import { createTerminationAdminRouter, createTerminationRouter } from "./modules/attachment-termination/termination.routes";
import type { TerminationService } from "./modules/attachment-termination/termination.service";
import { createWeeklyLogRouter } from "./modules/weekly-log/weekly-log.routes";
import type { WeeklyLogService } from "./modules/weekly-log/weekly-log.service";
import { createWeeklyLogReviewRouter } from "./modules/weekly-log/weekly-log-review.routes";
import type { WeeklyLogReviewService } from "./modules/weekly-log/weekly-log-review.service";
import { createWeeklyLogOrgRouter } from "./modules/weekly-log/weekly-log-org.routes";
import type { WeeklyLogOrgService } from "./modules/weekly-log/weekly-log-org.service";
import { createWeeklyLogAdminRouter } from "./modules/weekly-log/weekly-log-admin.routes";
import type { WeeklyLogAdminService } from "./modules/weekly-log/weekly-log-admin.service";
import {
  createSupervisionVisitStudentRouter,
  createSupervisionVisitUniversityRouter,
} from "./modules/supervision-visit/supervision-visit.routes";
import type { SupervisionVisitService } from "./modules/supervision-visit/supervision-visit.service";
import { createDocumentRouter } from "./modules/document/document.routes";
import type { DocumentService } from "./modules/document/document.service";
import type { DocumentAccessService } from "./modules/document/document-access.service";
import { createPasswordResetRouter } from "./modules/auth/password-reset.routes";
import type { PasswordResetService } from "./modules/auth/password-reset.service";
import { createSessionRouter } from "./modules/auth/session.routes";
import type { CookieConfig } from "./modules/auth/session.config";
import type { SessionService } from "./modules/auth/session.service";
import type { TokenService } from "./modules/auth/token";
import { createDashboardRouter } from "./modules/dashboard/dashboard.routes";
import type { DashboardService } from "./modules/dashboard/dashboard.service";
import { createCorrectionRouter } from "./modules/correction/correction.routes";
import type { CorrectionService } from "./modules/correction/correction.service";
import { createLookupRouter } from "./modules/lookup/lookup.routes";
import type { LookupService } from "./modules/lookup/lookup.service";
import { createSupervisorAttachmentRouter } from "./modules/supervisor-attachment/supervisor-attachment.routes";
import type { SupervisorAttachmentService } from "./modules/supervisor-attachment/supervisor-attachment.service";
import { errorHandler, notFoundHandler } from "./shared/http/error-handler";
import { requestContext, requestLogger } from "./shared/http/request-context";

export interface AppDeps {
  logger: Logger;
  /** Strict browser-origin allow-list (Decision #55). */
  corsOrigins: string[];
  tokens: TokenService;
  actors: ActorContextService;
  sessions: SessionService;
  cookie: CookieConfig;
  /** Always passed by server.ts. Optional so HTTP tests that never log in need no change. */
  login?: LoginService;
  /** Admin invitations. Optional so unrelated HTTP tests need no database-backed service. */
  invitations?: InvitationService;
  /** Public student registration and email verification. Optional so unrelated app tests remain isolated. */
  studentRegistration?: StudentRegistrationService;
  /** Admin management of department-scoped registration reviewers. */
  registrationReviewers?: RegistrationReviewerService;
  /** Admin-only student roster CSV import and history. */
  studentRoster?: StudentRosterService;
  /** Reviewer-assignment-scoped student registration review actions. */
  registrationReviews?: RegistrationReviewService;
  /** Student profile completion (C1-F). */
  studentProfile?: StudentProfileService;
  /** Password reset (C2). */
  passwordReset?: PasswordResetService;
  /** Account deactivation (C3). */
  accountDeactivation?: AccountDeactivationService;
  organizations?: OrganizationService;
  applications?: ApplicationService;
  applicationAdmin?: ApplicationAdminService;
  applicationOrg?: ApplicationOrgService;
  evaluationCriteria?: EvaluationCriteriaService;
  industryEvaluations?: IndustryEvaluationService;
  finalEvaluations?: FinalEvaluationService;
  finalEvaluationStudent?: FinalEvaluationStudentService;
  finalEvaluationAdmin?: FinalEvaluationAdminService;
  notificationInbox?: NotificationInboxService;
  reportingSchedule?: ReportingScheduleService;
  terminationReasons?: TerminationReasonService;
  documentTypes?: DocumentTypeService;
  attachments?: AttachmentService;
  terminations?: TerminationService;
  weeklyLogs?: WeeklyLogService;
  weeklyLogReviews?: WeeklyLogReviewService;
  weeklyLogOrg?: WeeklyLogOrgService;
  weeklyLogAdmin?: WeeklyLogAdminService;
  supervisionVisits?: SupervisionVisitService;
  documents?: DocumentService;
  documentAccess?: DocumentAccessService;
  dashboards?: DashboardService;
  corrections?: CorrectionService;
  lookups?: LookupService;
  supervisorAttachments?: SupervisorAttachmentService;
  /** Reverse proxies in front of the API (Render: 1). 0 = ignore X-Forwarded-For. See TRUST_PROXY_HOPS. */
  trustProxyHops?: number;
}

/**
 * The API process (#49). Dependencies are injected so tests can run the real HTTP stack
 * without a database. Order matters: correlation id first so even rejected requests are traceable.
 */
export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", deps.trustProxyHops ?? 0);

  app.use(requestContext(deps.logger));
  app.use(requestLogger());
  app.use(helmet());
  app.use(
    cors({
      origin: (origin, callback) => callback(null, origin !== undefined && deps.corsOrigins.includes(origin)),
      credentials: true, // needed later for the httpOnly refresh cookie (#51/#55)
    }),
  );
  app.use(express.json({ limit: "100kb" }));

  const authenticate = createAuthenticate({ tokens: deps.tokens, actors: deps.actors });

  const api = Router();
  api.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  api.use("/auth", createAuthRouter(authenticate, deps.actors));
  api.use("/auth", createSessionRouter({ sessions: deps.sessions, cookie: deps.cookie, corsOrigins: deps.corsOrigins }));
  if (deps.login) {
    api.use("/auth", createLoginRouter({ login: deps.login, cookie: deps.cookie, corsOrigins: deps.corsOrigins }));
  }
  if (deps.studentRegistration) {
    api.use("/auth", createStudentRegistrationRouter(deps.studentRegistration, deps.corsOrigins));
  }
  if (deps.invitations) {
    api.use(
      "/invitations",
      createInvitationRouter({ invitations: deps.invitations, authenticate, corsOrigins: deps.corsOrigins }),
    );
  }
  if (deps.registrationReviewers) {
    api.use(
      "/admin/registration-reviewers",
      createRegistrationReviewerRouter(deps.registrationReviewers, authenticate),
    );
  }
  if (deps.studentRoster) {
    api.use("/admin/student-roster", createStudentRosterRouter(deps.studentRoster, authenticate));
  }
  if (deps.registrationReviews) {
    api.use("/registration-reviews", createRegistrationReviewRouter(deps.registrationReviews, authenticate));
  }
  if (deps.studentProfile) {
    api.use("/students/me", createStudentProfileRouter(deps.studentProfile, authenticate));
  }
  if (deps.passwordReset) {
    api.use("/auth", createPasswordResetRouter({ passwordReset: deps.passwordReset, corsOrigins: deps.corsOrigins }));
  }
  if (deps.accountDeactivation) {
    api.use("/admin/users", createAccountDeactivationRouter(deps.accountDeactivation, authenticate));
  }
  if (deps.organizations) {
    api.use("/admin/organizations", createOrganizationRouter(deps.organizations, authenticate));
  }
  if (deps.applications) {
    api.use("/applications", createApplicationRouter(deps.applications, authenticate, requireRole("STUDENT")));
  }
  if (deps.applicationAdmin) {
    api.use(
      "/admin/applications",
      createApplicationAdminRouter(deps.applicationAdmin, authenticate, requireRole("ADMIN")),
    );
  }
  if (deps.applicationOrg) {
    api.use(
      "/organization/applications",
      createApplicationOrgRouter(deps.applicationOrg, authenticate, requireRole("ORGANIZATION_SUPERVISOR")),
    );
  }
  if (deps.evaluationCriteria) {
    api.use("/evaluation-criteria", createEvaluationCriteriaRouter(deps.evaluationCriteria, authenticate));
  }
  if (deps.industryEvaluations) {
    api.use(
      "/organization-supervisor/industry-evaluations",
      createIndustryEvaluationOrgRouter(
        deps.industryEvaluations,
        authenticate,
        requireRole("ORGANIZATION_SUPERVISOR"),
      ),
    );
    api.use(
      "/university/industry-evaluations",
      createIndustryEvaluationUniversityRouter(
        deps.industryEvaluations,
        authenticate,
        requireRole("UNIVERSITY_SUPERVISOR"),
      ),
    );
  }
  if (deps.finalEvaluations) {
    api.use(
      "/university/final-evaluations",
      createFinalEvaluationRouter(
        deps.finalEvaluations,
        authenticate,
        requireRole("UNIVERSITY_SUPERVISOR"),
      ),
    );
  }
  if (deps.finalEvaluationStudent) {
    api.use(
      "/final-evaluations",
      createFinalEvaluationStudentRouter(
        deps.finalEvaluationStudent,
        authenticate,
        requireRole("STUDENT"),
      ),
    );
  }
  if (deps.finalEvaluationAdmin) {
    api.use(
      "/admin/final-evaluations",
      createFinalEvaluationAdminRouter(
        deps.finalEvaluationAdmin,
        authenticate,
        requireRole("ADMIN"),
      ),
    );
  }
  if (deps.notificationInbox) {
    api.use("/notifications", createNotificationRouter(deps.notificationInbox, authenticate));
  }
  if (deps.reportingSchedule) {
    api.use("/reporting-schedule", createReportingScheduleRouter(deps.reportingSchedule, authenticate));
  }
  if (deps.terminationReasons) {
    api.use("/termination-reasons", createTerminationReasonRouter(deps.terminationReasons, authenticate));
  }
  if (deps.documentTypes) {
    api.use("/document-types", createDocumentTypeRouter(deps.documentTypes, authenticate));
  }
  if (deps.dashboards) {
    api.use("/dashboards", createDashboardRouter(deps.dashboards, authenticate));
  }
  if (deps.corrections) {
    api.use("/admin/corrections", createCorrectionRouter(deps.corrections, authenticate, requireRole("ADMIN")));
  }
  if (deps.lookups) {
    api.use("/lookups", createLookupRouter(deps.lookups, authenticate, requireRole));
  }
  if (deps.documents && deps.documentAccess) {
    api.use(
      "/documents",
      createDocumentRouter(
        deps.documents,
        deps.documentAccess,
        authenticate,
        requireRole("STUDENT"),
        requireRole("STUDENT", "UNIVERSITY_SUPERVISOR", "ORGANIZATION_SUPERVISOR", "ADMIN"),
      ),
    );
  }
  if (deps.attachments) {
    api.use(
      "/admin/attachments",
      createAttachmentAdminRouter(deps.attachments, authenticate, requireRole("ADMIN")),
    );
    api.use(
      "/attachments",
      createAttachmentStudentRouter(deps.attachments, authenticate, requireRole("STUDENT")),
    );
  }
  if (deps.terminations) {
    api.use(
      "/terminations",
      createTerminationRouter(
        deps.terminations,
        authenticate,
        requireRole("STUDENT", "ORGANIZATION_SUPERVISOR", "UNIVERSITY_SUPERVISOR", "ADMIN"),
      ),
    );
    api.use(
      "/admin/terminations",
      createTerminationAdminRouter(deps.terminations, authenticate, requireRole("ADMIN")),
    );
  }
  if (deps.weeklyLogs) {
    api.use("/weekly-logs", createWeeklyLogRouter(deps.weeklyLogs, authenticate, requireRole("STUDENT")));
  }
  if (deps.weeklyLogReviews) {
    api.use(
      "/university/weekly-logs",
      createWeeklyLogReviewRouter(deps.weeklyLogReviews, authenticate, requireRole("UNIVERSITY_SUPERVISOR")),
    );
  }
  if (deps.weeklyLogOrg) {
    api.use(
      "/organization-supervisor/weekly-logs",
      createWeeklyLogOrgRouter(deps.weeklyLogOrg, authenticate, requireRole("ORGANIZATION_SUPERVISOR")),
    );
  }
  if (deps.weeklyLogAdmin) {
    api.use(
      "/admin/weekly-logs",
      createWeeklyLogAdminRouter(deps.weeklyLogAdmin, authenticate, requireRole("ADMIN")),
    );
  }
  if (deps.supervisionVisits) {
    api.use(
      "/university/supervision-visits",
      createSupervisionVisitUniversityRouter(deps.supervisionVisits, authenticate),
    );
    api.use(
      "/supervision-visits",
      createSupervisionVisitStudentRouter(deps.supervisionVisits, authenticate),
    );
  }
  if (deps.supervisorAttachments) {
    api.use(
      "/university/attachments",
      createSupervisorAttachmentRouter(
        deps.supervisorAttachments,
        authenticate,
        requireRole("UNIVERSITY_SUPERVISOR"),
        "university",
      ),
    );
    api.use(
      "/organization-supervisor/attachments",
      createSupervisorAttachmentRouter(
        deps.supervisorAttachments,
        authenticate,
        requireRole("ORGANIZATION_SUPERVISOR"),
        "organization",
      ),
    );
  }
  app.use("/api/v1", api); // #55: version prefix only, no versioning scheme

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
