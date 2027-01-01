import { config } from "dotenv";
config();
import { PrismaPg } from "@prisma/adapter-pg";
import { createApp } from "./app";
import { loadEnv, parseCorsOrigins } from "./config/env";
import { createLogger } from "./infrastructure/logger";
import { createPrismaClient } from "./infrastructure/prisma";
import { ActorContextService } from "./modules/auth/actor-context.service";
import { PrismaAuthRepository } from "./modules/auth/auth.repository";
import { PrismaCredentialsRepository } from "./modules/auth/credentials.repository";
import { LoginThrottle } from "./modules/auth/login-throttle";
import { LoginService } from "./modules/auth/login.service";
import { getDummyHash, verifyPassword } from "./modules/auth/password";
import { PrismaRefreshTokenRepository } from "./modules/auth/refresh-token.repository";
import { DEFAULT_SESSION_CONFIG, type CookieConfig } from "./modules/auth/session.config";
import { SessionService } from "./modules/auth/session.service";
import { createTokenService } from "./modules/auth/token";
import { prismaTxRunner } from "./infrastructure/transaction";
import { PrismaAuditRepository } from "./modules/audit/audit.repository";
import { PrismaInvitationRepository } from "./modules/invitations/invitation.repository";
import { InvitationService } from "./modules/invitations/invitation.service";
import { PrismaOutboxRepository } from "./modules/outbox/outbox.repository";
import { PrismaEmailVerificationTokenRepository } from "./modules/student-registration/email-verification-token.repository";
import { PrismaStudentRegistrationRepository } from "./modules/student-registration/student-registration.repository";
import { StudentRegistrationService } from "./modules/student-registration/student-registration.service";
import { RegistrationReviewerService } from "./modules/registration-reviewer/registration-reviewer.service";
import { registrationReviewerRepository } from "./modules/registration-reviewer/registration-reviewer.runtime";
import { StudentRosterService } from "./modules/student-roster/student-roster.service";
import { rosterLookup, studentRosterRepository } from "./modules/student-roster/student-roster.runtime";
import { registrationReviewPolicy } from "./modules/registration-reviewer/registration-reviewer.runtime";
import { PrismaRegistrationReviewRepository } from "./modules/registration-review/registration-review.repository";
import { RegistrationReviewService } from "./modules/registration-review/registration-review.service";
import { PasswordResetService } from "./modules/auth/password-reset.service";
import { PrismaPasswordResetTokenRepository } from "./modules/auth/password-reset-token.repository";
import { PrismaPasswordResetUserRepository } from "./modules/auth/password-reset-user.repository";
import { createThrottleKeyer } from "./shared/throttle-key";
import { AccountDeactivationService } from "./modules/account-deactivation/account-deactivation.service";
import { PrismaAccountDeactivationRepository } from "./modules/account-deactivation/account-deactivation.repository";
import { OrganizationService } from "./modules/organization/organization.service";
import { PrismaOrganizationRepository } from "./modules/organization/organization.repository";
import { ApplicationService } from "./modules/application/application.service";
import { PrismaApplicationRepository } from "./modules/application/application.repository";
import { ApplicationAdminService } from "./modules/application/application-admin.service";
import { PrismaApplicationAdminRepository } from "./modules/application/application-admin.repository";
import { ApplicationOrgService } from "./modules/application/application-org.service";
import { PrismaApplicationOrgRepository } from "./modules/application/application-org.repository";
import { EvaluationCriteriaService } from "./modules/evaluation-criterion/evaluation-criteria.service";
import { PrismaEvaluationCriterionRepository } from "./modules/evaluation-criterion/evaluation-criteria.repository";
import { IndustryEvaluationService } from "./modules/industry-evaluation/industry-evaluation.service";
import { PrismaIndustryEvaluationRepository } from "./modules/industry-evaluation/industry-evaluation.repository";
import { FinalEvaluationService } from "./modules/final-evaluation/final-evaluation.service";
import { PrismaFinalEvaluationRepository } from "./modules/final-evaluation/final-evaluation.repository";
import { PrismaFinalEvaluationResultsRepository } from "./modules/final-evaluation/final-evaluation-results.repository";
import { FinalEvaluationStudentService } from "./modules/final-evaluation/final-evaluation-student.service";
import { FinalEvaluationAdminService } from "./modules/final-evaluation/final-evaluation-admin.service";
import { PrismaNotificationRepository } from "./modules/notification/notification.repository";
import { NotificationService } from "./modules/notification/notification.service";
import { NotificationInboxService } from "./modules/notification/notification-inbox.service";
import { ReportingScheduleService } from "./modules/reporting-schedule/reporting-schedule.service";
import { PrismaReportingScheduleRepository } from "./modules/reporting-schedule/reporting-schedule.repository";
import { TerminationReasonService } from "./modules/termination-reason/termination-reason.service";
import { PrismaTerminationReasonRepository } from "./modules/termination-reason/termination-reason.repository";
import { DocumentTypeService } from "./modules/document-type/document-type.service";
import { PrismaDocumentTypeRepository } from "./modules/document-type/document-type.repository";
import { AttachmentService } from "./modules/attachment/attachment.service";
import { PrismaAttachmentRepository } from "./modules/attachment/attachment.repository";
import { PrismaReapplicationClearanceGate } from "./modules/attachment-termination/termination.clearance";
import { TerminationService } from "./modules/attachment-termination/termination.service";
import { PrismaTerminationRepository } from "./modules/attachment-termination/termination.repository";
import { WeeklyLogService } from "./modules/weekly-log/weekly-log.service";
import { PrismaWeeklyLogRepository } from "./modules/weekly-log/weekly-log.repository";
import { WeeklyLogReviewService } from "./modules/weekly-log/weekly-log-review.service";
import { PrismaWeeklyLogReviewRepository } from "./modules/weekly-log/weekly-log-review.repository";
import { WeeklyLogOrgService } from "./modules/weekly-log/weekly-log-org.service";
import { PrismaWeeklyLogOrgRepository } from "./modules/weekly-log/weekly-log-org.repository";
import { WeeklyLogAdminService } from "./modules/weekly-log/weekly-log-admin.service";
import { PrismaWeeklyLogAdminRepository } from "./modules/weekly-log/weekly-log-admin.repository";
import { PrismaSupervisionVisitRepository } from "./modules/supervision-visit/supervision-visit.repository";
import { SupervisionVisitService } from "./modules/supervision-visit/supervision-visit.service";
import { PrismaDocumentRepository } from "./modules/document/document.repository";
import { DocumentService } from "./modules/document/document.service";
import { PrismaDocumentAccessRepository } from "./modules/document/document-access.repository";
import { DocumentAccessService } from "./modules/document/document-access.service";
import { R2ObjectStorage } from "./modules/document/document.storage";
import { DashboardService } from "./modules/dashboard/dashboard.service";
import { PrismaDashboardRepository } from "./modules/dashboard/dashboard.repository";
import { CorrectionService } from "./modules/correction/correction.service";
import { PrismaCorrectionRepository } from "./modules/correction/correction.repository";
import { LookupService } from "./modules/lookup/lookup.service";
import { PrismaLookupRepository } from "./modules/lookup/lookup.repository";
import { PrismaSupervisorAttachmentRepository } from "./modules/supervisor-attachment/supervisor-attachment.repository";
import { SupervisorAttachmentService } from "./modules/supervisor-attachment/supervisor-attachment.service";

const env = loadEnv();
const logger = createLogger(env.LOG_LEVEL);
const prisma = createPrismaClient({
  adapter: new PrismaPg({ connectionString: env.DATABASE_URL }),
});

const tokens = createTokenService(env.JWT_ACCESS_SECRET);
const actors = new ActorContextService(new PrismaAuthRepository(prisma));
const cookie: CookieConfig = {
  name: "refresh_token",
  path: "/api/v1/auth",
  sameSite: env.REFRESH_COOKIE_SAMESITE,
  secure: env.NODE_ENV === "production" || env.REFRESH_COOKIE_SAMESITE === "none",
};
const sessions = new SessionService({
  repo: new PrismaRefreshTokenRepository(),
  actors,
  tokens,
  runTx: prismaTxRunner(prisma),
  config: DEFAULT_SESSION_CONFIG,
  logger,
});

const login = new LoginService({
  credentials: new PrismaCredentialsRepository(prisma),
  actors,
  sessions,
  tokens,
  throttle: new LoginThrottle(),
  passwords: { verify: verifyPassword, dummyHash: getDummyHash },
  refreshTtlSeconds: DEFAULT_SESSION_CONFIG.refreshTtlSeconds,
  logger,
});
const invitations = new InvitationService({
  repo: new PrismaInvitationRepository(),
  audit: new PrismaAuditRepository(),
  outbox: new PrismaOutboxRepository(),
  appBaseUrl: env.APP_BASE_URL,
  runTx: prismaTxRunner(prisma),
  logger,
});
const studentRegistration = new StudentRegistrationService({
  users: new PrismaStudentRegistrationRepository(),
  tokens: new PrismaEmailVerificationTokenRepository(),
  outbox: new PrismaOutboxRepository(),
  audit: new PrismaAuditRepository(),
  appBaseUrl: env.APP_BASE_URL,
  runTx: prismaTxRunner(prisma),
  verifyAttemptLimit: env.EMAIL_VERIFY_FAILED_ATTEMPT_LIMIT,
  verifyWindowMs: env.EMAIL_VERIFY_WINDOW_MS,
});
const registrationReviewers = new RegistrationReviewerService({
  repo: registrationReviewerRepository,
  audit: new PrismaAuditRepository(),
  runTx: prismaTxRunner(prisma),
});
const studentRoster = new StudentRosterService({
  repo: studentRosterRepository,
  audit: new PrismaAuditRepository(),
  runTx: prismaTxRunner(prisma),
});
const registrationReviews = new RegistrationReviewService({
  repo: new PrismaRegistrationReviewRepository(),
  policy: registrationReviewPolicy,
  roster: rosterLookup,
  rosterRepo: studentRosterRepository,
  audit: new PrismaAuditRepository(),
  outbox: new PrismaOutboxRepository(),
  appBaseUrl: env.APP_BASE_URL,
  runTx: prismaTxRunner(prisma),
});
void getDummyHash().catch((err) => logger.error({ err }, "could not prepare the dummy password hash"));

const passwordReset = new PasswordResetService({
  users: new PrismaPasswordResetUserRepository(prisma),
  tokens: new PrismaPasswordResetTokenRepository(),
  outbox: new PrismaOutboxRepository(),
  audit: new PrismaAuditRepository(),
  sessions,
  appBaseUrl: env.APP_BASE_URL,
  runTx: prismaTxRunner(prisma),
  emailLimitPerHour: env.PASSWORD_RESET_EMAIL_LIMIT_PER_HOUR,
  throttleKeyer: createThrottleKeyer(env.THROTTLE_KEY_SECRET),
});

const accountDeactivation = new AccountDeactivationService({
  repo: new PrismaAccountDeactivationRepository(),
  audit: new PrismaAuditRepository(),
  outbox: new PrismaOutboxRepository(),
  runTx: prismaTxRunner(prisma),
});

const organizations = new OrganizationService({
  repo: new PrismaOrganizationRepository(),
  audit: new PrismaAuditRepository(),
  runTx: prismaTxRunner(prisma),
});

const notificationRepo = new PrismaNotificationRepository();
const notifications = new NotificationService({ repo: notificationRepo });

const applications = new ApplicationService({
  repo: new PrismaApplicationRepository(),
  audit: new PrismaAuditRepository(),
  runTx: prismaTxRunner(prisma),
  clearance: new PrismaReapplicationClearanceGate(),
});

const applicationAdmin = new ApplicationAdminService({
  repo: new PrismaApplicationAdminRepository(),
  audit: new PrismaAuditRepository(),
  runTx: prismaTxRunner(prisma),
  clearance: new PrismaReapplicationClearanceGate(),
  notifications,
});

const applicationOrg = new ApplicationOrgService({
  repo: new PrismaApplicationOrgRepository(),
  audit: new PrismaAuditRepository(),
  runTx: prismaTxRunner(prisma),
  notifications,
});

const evaluationCriterionRepository = new PrismaEvaluationCriterionRepository();
const auditRepository = new PrismaAuditRepository();
const runAttachmentTx = prismaTxRunner(prisma);

const evaluationCriteria = new EvaluationCriteriaService({
  repo: evaluationCriterionRepository,
  audit: auditRepository,
  runTx: prismaTxRunner(prisma),
});

const industryEvaluations = new IndustryEvaluationService({
  repo: new PrismaIndustryEvaluationRepository(),
  criteria: evaluationCriterionRepository,
  audit: auditRepository,
  runTx: runAttachmentTx,
  notifications,
});

const finalEvaluations = new FinalEvaluationService({
  repo: new PrismaFinalEvaluationRepository(),
  criteria: evaluationCriterionRepository,
  audit: auditRepository,
  runTx: runAttachmentTx,
  notifications,
});

const finalResults = new PrismaFinalEvaluationResultsRepository();
const finalEvaluationStudent = new FinalEvaluationStudentService({
  repo: finalResults,
  runTx: runAttachmentTx,
});
const finalEvaluationAdmin = new FinalEvaluationAdminService({
  repo: finalResults,
  audit: auditRepository,
  runTx: runAttachmentTx,
  notifications,
});

const notificationInbox = new NotificationInboxService({
  repo: notificationRepo,
  runTx: runAttachmentTx,
});

const reportingSchedule = new ReportingScheduleService({
  repo: new PrismaReportingScheduleRepository(),
  audit: new PrismaAuditRepository(),
  runTx: prismaTxRunner(prisma),
});

const terminationReasons = new TerminationReasonService({
  repo: new PrismaTerminationReasonRepository(),
  audit: new PrismaAuditRepository(),
  runTx: prismaTxRunner(prisma),
});

const documentTypes = new DocumentTypeService({
  repo: new PrismaDocumentTypeRepository(),
  audit: new PrismaAuditRepository(),
  runTx: prismaTxRunner(prisma),
});

const attachments = new AttachmentService({
  repo: new PrismaAttachmentRepository(),
  audit: new PrismaAuditRepository(),
  runTx: prismaTxRunner(prisma),
  notifications,
});

const terminations = new TerminationService({
  repo: new PrismaTerminationRepository(),
  audit: new PrismaAuditRepository(),
  runTx: prismaTxRunner(prisma),
  notifications,
});

const weeklyLogs = new WeeklyLogService({
  repo: new PrismaWeeklyLogRepository(),
  audit: new PrismaAuditRepository(),
  runTx: prismaTxRunner(prisma),
  notifications,
});

const weeklyLogReviews = new WeeklyLogReviewService({
  repo: new PrismaWeeklyLogReviewRepository(),
  audit: new PrismaAuditRepository(),
  runTx: prismaTxRunner(prisma),
  notifications,
});

const weeklyLogOrg = new WeeklyLogOrgService({
  repo: new PrismaWeeklyLogOrgRepository(),
  audit: new PrismaAuditRepository(),
  runTx: prismaTxRunner(prisma),
  notifications,
});

const weeklyLogAdmin = new WeeklyLogAdminService({
  repo: new PrismaWeeklyLogAdminRepository(),
  runTx: prismaTxRunner(prisma),
});

const supervisionVisits = new SupervisionVisitService({
  repo: new PrismaSupervisionVisitRepository(),
  audit: new PrismaAuditRepository(),
  runTx: prismaTxRunner(prisma),
  notifications,
});

const dashboards = new DashboardService({
  repo: new PrismaDashboardRepository(),
  runTx: prismaTxRunner(prisma),
  startingSoonDays: env.DASHBOARD_STARTING_SOON_DAYS,
});

const corrections = new CorrectionService({
  repo: new PrismaCorrectionRepository(),
  audit: new PrismaAuditRepository(),
  notifications,
  runTx: prismaTxRunner(prisma),
});

const lookups = new LookupService({ repo: new PrismaLookupRepository(), runTx: prismaTxRunner(prisma) });
const supervisorAttachments = new SupervisorAttachmentService({
  repo: new PrismaSupervisorAttachmentRepository(),
  runTx: prismaTxRunner(prisma),
});

const documentStorage =
  env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_BUCKET_NAME
    ? new R2ObjectStorage({
        accountId: env.R2_ACCOUNT_ID,
        accessKeyId: env.R2_ACCESS_KEY_ID,
        secretAccessKey: env.R2_SECRET_ACCESS_KEY,
        bucket: env.R2_BUCKET_NAME,
      })
    : undefined;

const documents = documentStorage
  ? new DocumentService({
      repo: new PrismaDocumentRepository(),
      storage: documentStorage,
      audit: new PrismaAuditRepository(),
      runTx: prismaTxRunner(prisma),
    })
  : undefined;

const documentAccess = documentStorage
  ? new DocumentAccessService({
      repo: new PrismaDocumentAccessRepository(),
      storage: documentStorage,
      audit: new PrismaAuditRepository(),
      runTx: prismaTxRunner(prisma),
    })
  : undefined;

const app = createApp({
  logger,
  corsOrigins: parseCorsOrigins(env.CORS_ORIGIN),
  tokens,
  actors,
  sessions,
  cookie,
  login,
  invitations,
  studentRegistration,
  registrationReviewers,
  studentRoster,
  registrationReviews,
  passwordReset,
  accountDeactivation,
  organizations,
  applications,
  applicationAdmin,
  applicationOrg,
  evaluationCriteria,
  industryEvaluations,
  finalEvaluations,
  finalEvaluationStudent,
  finalEvaluationAdmin,
  notificationInbox,
  reportingSchedule,
  terminationReasons,
  documentTypes,
  attachments,
  terminations,
  weeklyLogs,
  weeklyLogReviews,
  weeklyLogOrg,
  weeklyLogAdmin,
  supervisionVisits,
  dashboards,
  corrections,
  lookups,
  supervisorAttachments,
  documents,
  documentAccess,
  trustProxyHops: env.TRUST_PROXY_HOPS,
});

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, "API listening");
});

async function shutdown(signal: string) {
  logger.info({ signal }, "shutting down");
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref(); // do not hang a deploy
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
