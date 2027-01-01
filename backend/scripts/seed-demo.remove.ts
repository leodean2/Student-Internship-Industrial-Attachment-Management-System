import type { Prisma } from "@prisma/client";

const DEMO_USERS = [
  { email: "demo.admin@example.test", name: "Demo Admin", role: "ADMIN" },
  { email: "demo.university@example.test", name: "Demo University Supervisor", role: "UNIVERSITY_SUPERVISOR" },
  { email: "demo.org1@example.test", name: "Demo Organization Supervisor 1", role: "ORGANIZATION_SUPERVISOR" },
  { email: "demo.org2@example.test", name: "Demo Organization Supervisor 2", role: "ORGANIZATION_SUPERVISOR" },
  { email: "demo.student1@example.test", name: "Demo Student 1", role: "STUDENT" },
  { email: "demo.student2@example.test", name: "Demo Student 2", role: "STUDENT" },
  { email: "demo.pending@example.test", name: "Demo Pending Student", role: "STUDENT" },
] as const;

const DOCUMENT_TYPES = [
  { category: "APPLICATION_SUPPORTING", code: "DEMO_APP", name: "Demo application document", isRequired: true },
  { category: "APPLICATION_SUPPORTING", code: "DEMO_APP_OPTIONAL", name: "Demo optional application document", isRequired: false },
  { category: "ATTACHMENT_PERIOD", code: "DEMO_LOG", name: "Demo log document", isRequired: true },
  { category: "ATTACHMENT_PERIOD", code: "DEMO_PERIOD_OPTIONAL", name: "Demo optional period document", isRequired: false },
] as const;

const TERMINATION_REASONS = [
  { code: "DEMO_CLEARANCE", name: "Demo clearance required", requiresAdminClearanceForReapplication: true },
  { code: "DEMO_NO_CLEARANCE", name: "Demo no clearance", requiresAdminClearanceForReapplication: false },
] as const;

const COUNT_RELATIONS = [
  "applicationsCreated",
  "applicationsReviewed",
  "cancelledApplications",
  "auditLogEntries",
  "documentVersionsUploaded",
  "emailOutboxEntries",
  "emailVerificationTokens",
  "finalEvaluationsPerformed",
  "industryEvaluationsSubmitted",
  "invitationsSent",
  "notifications",
  "organizationSupervisorProfiles",
  "organizationsApproved",
  "organizationsProposed",
  "rejectedOrganizations",
  "suspendedOrganizations",
  "passwordResetTokens",
  "registrationReviewerAssignments",
  "registrationReviewersGranted",
  "registrationReviewersRevoked",
  "rosterImports",
  "refreshTokens",
  "registrationDecisionsMade",
  "supervisionVisitsConducted",
  "terminationsCleared",
  "terminationsInitiated",
  "createdTerminationReasons",
  "createdDocumentTypes",
  "updatedReportingConfigs",
  "createdEvaluationCriteria",
  "roles",
  "weeklyLogsVerified",
  "weeklyLogsReviewed",
] as const;

const demoUserInclude = {
  roles: true,
  adminProfile: true,
  universitySupervisorProfile: {
    include: { _count: { select: { attachments: true } } },
  },
  organizationSupervisorProfiles: {
    include: { _count: { select: { attachments: true, claimedApplications: true } } },
  },
  studentProfile: {
    include: { _count: { select: { applications: true, attachments: true } } },
  },
  invitationAccepted: true,
  _count: { select: Object.fromEntries(COUNT_RELATIONS.map((relation) => [relation, true])) },
} satisfies Prisma.UserInclude;

type DemoUser = Prisma.UserGetPayload<{ include: typeof demoUserInclude }>;

const applicationInclude = {
  documents: { include: { versions: true } },
  attachment: {
    include: {
      documents: { include: { versions: true } },
      weeklyLogs: { include: { versions: true } },
      supervisionVisits: true,
      terminationRecord: true,
      industryEvaluation: { include: { ratings: true, versions: true } },
      finalEvaluations: { include: { ratings: true } },
    },
  },
} satisfies Prisma.AttachmentApplicationInclude;

type DemoApplication = Prisma.AttachmentApplicationGetPayload<{ include: typeof applicationInclude }>;
type DemoAttachment = NonNullable<DemoApplication["attachment"]>;

export interface DemoApplicationRemovalPlan {
  applications: DemoApplication[];
  attachments: DemoAttachment[];
  appDocuments: DemoApplication["documents"];
  attachmentDocuments: DemoAttachment["documents"];
  documents: DemoApplication["documents"];
  documentVersions: DemoApplication["documents"][number]["versions"];
  weeklyLogs: DemoAttachment["weeklyLogs"];
  weeklyLogVersions: DemoAttachment["weeklyLogs"][number]["versions"];
  visits: DemoAttachment["supervisionVisits"];
  terminationRecords: Exclude<DemoAttachment["terminationRecord"], null>[];
  industryEvaluations: Exclude<DemoAttachment["industryEvaluation"], null>[];
  industryRatings: DemoAttachment["industryEvaluation"] extends infer E
    ? E extends { ratings: infer R } ? R : never
    : never;
  industryVersions: DemoAttachment["industryEvaluation"] extends infer E
    ? E extends { versions: infer V } ? V : never
    : never;
  finalEvaluations: DemoAttachment["finalEvaluations"];
  finalRatings: DemoAttachment["finalEvaluations"][number]["ratings"];
}

export function buildDemoApplicationRemovalPlan(
  applications: DemoApplication[],
  ownership: {
    demoStudentIds: ReadonlySet<string>;
    demoUserIds: ReadonlySet<string>;
    organizationSupervisorOrganizationById: ReadonlyMap<string, string>;
    universitySupervisorProfileId: string | null;
  },
): DemoApplicationRemovalPlan {
  const attachments = applications.flatMap((application) => application.attachment ? [application.attachment] : []);
  const appDocuments = applications.flatMap((application) => application.documents);
  const attachmentDocuments = attachments.flatMap((attachment) => attachment.documents);
  const documents = [...appDocuments, ...attachmentDocuments];
  for (const application of applications) {
    if (!ownership.demoStudentIds.has(application.studentId)) refuse("an application has an unexpected student owner");
    requireDemoActor(application.createdById, ownership.demoUserIds, "application creator");
    requireDemoActor(application.reviewedById, ownership.demoUserIds, "application reviewer");
    requireDemoActor(application.cancelledById, ownership.demoUserIds, "application canceller");
    if (
      application.claimedBySupervisorId &&
      ownership.organizationSupervisorOrganizationById.get(application.claimedBySupervisorId) !== application.organizationId
    ) refuse("an application is claimed by a non-demo supervisor");
    for (const document of application.documents) {
      if (document.attachmentApplicationId !== application.id || document.attachmentId !== null) {
        refuse("an application document has ambiguous ownership");
      }
    }
    const attachment = application.attachment;
    if (!attachment) continue;
    if (
      attachment.applicationId !== application.id ||
      attachment.studentId !== application.studentId ||
      attachment.organizationId !== application.organizationId ||
      ownership.organizationSupervisorOrganizationById.get(attachment.organizationSupervisorId) !== attachment.organizationId ||
      (attachment.universitySupervisorId !== null &&
        attachment.universitySupervisorId !== ownership.universitySupervisorProfileId)
    ) refuse("an application attachment has cross-owned references");
    for (const document of attachment.documents) {
      if (document.attachmentId !== attachment.id || document.attachmentApplicationId !== null) {
        refuse("an attachment document has ambiguous ownership");
      }
    }
  }
  const industryEvaluations = attachments.flatMap((attachment) =>
    attachment.industryEvaluation ? [attachment.industryEvaluation] : [],
  );
  const finalEvaluations = attachments.flatMap((attachment) => attachment.finalEvaluations);
  return {
    applications,
    attachments,
    appDocuments,
    attachmentDocuments,
    documents,
    documentVersions: documents.flatMap((document) => document.versions),
    weeklyLogs: attachments.flatMap((attachment) => attachment.weeklyLogs),
    weeklyLogVersions: attachments.flatMap((attachment) =>
      attachment.weeklyLogs.flatMap((log) => log.versions),
    ),
    visits: attachments.flatMap((attachment) => attachment.supervisionVisits),
    terminationRecords: attachments.flatMap((attachment) =>
      attachment.terminationRecord ? [attachment.terminationRecord] : [],
    ),
    industryEvaluations,
    industryRatings: industryEvaluations.flatMap((evaluation) => evaluation.ratings),
    industryVersions: industryEvaluations.flatMap((evaluation) => evaluation.versions),
    finalEvaluations,
    finalRatings: finalEvaluations.flatMap((evaluation) => evaluation.ratings),
  };
}

function refuse(reason: string): never {
  throw new Error(`Refusing demo removal: ${reason}`);
}

function assertDemoUserOwned(
  user: DemoUser,
  adminId: string,
  organizationId: string,
  expectedCounts: Record<(typeof COUNT_RELATIONS)[number], number>,
  profileUsage: {
    studentApplications: number;
    studentAttachments: number;
    universityAttachments: number;
    organizationSupervisorUsage: Map<string, { attachments: number; applications: number }>;
  },
): void {
  const fixture = DEMO_USERS.find((candidate) => candidate.email === user.email);
  if (!fixture || user.name !== fixture.name || !user.emailVerifiedAt) refuse(`user ${user.email} does not match the demo identity`);
  const expectedStatus = user.email === "demo.pending@example.test" ? "PENDING_VERIFICATION" : "ACTIVE";
  if (user.status !== expectedStatus) refuse(`user ${user.email} has a modified status`);

  const roles = user.roles.map(({ role }) => role).sort();
  if (roles.length !== 1 || roles[0] !== fixture.role) refuse(`user ${user.email} has unexpected roles`);
  if (user.invitationAccepted) refuse(`user ${user.email} accepted an invitation`);

  for (const relation of COUNT_RELATIONS) {
    const actual = user._count[relation] ?? 0;
    if (actual !== expectedCounts[relation]) {
      refuse(`user ${user.email} has ${actual} ${relation} reference(s), expected ${expectedCounts[relation]}`);
    }
  }

  const isAdmin = fixture.role === "ADMIN";
  const isUniversity = fixture.role === "UNIVERSITY_SUPERVISOR";
  const isOrganizationSupervisor = fixture.role === "ORGANIZATION_SUPERVISOR";
  const isStudent = fixture.role === "STUDENT";
  if (Boolean(user.adminProfile) !== isAdmin) refuse(`user ${user.email} has an unexpected admin profile`);
  if (Boolean(user.universitySupervisorProfile) !== isUniversity) refuse(`user ${user.email} has an unexpected university profile`);

  const universityProfile = user.universitySupervisorProfile;
  if (isUniversity &&
    (!universityProfile ||
      universityProfile.staffId !== "DEMO-UNI-1" ||
      universityProfile.title !== "Demo Supervisor" ||
      universityProfile._count.attachments !== profileUsage.universityAttachments)) {
    refuse(`user ${user.email} has a modified university profile`);
  }

  if (isOrganizationSupervisor) {
    const [profile] = user.organizationSupervisorProfiles;
    const usage = profile ? profileUsage.organizationSupervisorUsage.get(profile.id) : undefined;
    if (
      user.organizationSupervisorProfiles.length !== 1 ||
      !profile ||
      profile.organizationId !== organizationId ||
      !usage ||
      profile._count.attachments !== usage.attachments ||
      profile._count.claimedApplications !== usage.applications
    ) refuse(`user ${user.email} has a modified or used organization profile`);
  } else if (user.organizationSupervisorProfiles.length !== 0) {
    refuse(`user ${user.email} has an unexpected organization profile`);
  }

  if (isStudent) {
    const profile = user.studentProfile;
    const pending = user.email === "demo.pending@example.test";
    if (
      !profile ||
      profile._count.applications !== profileUsage.studentApplications ||
      profile._count.attachments !== profileUsage.studentAttachments
    ) {
      refuse(`user ${user.email} has a missing or used student profile`);
    }
    if (
      profile.registrationDepartmentCode !== "CIT" ||
      profile.registrationNumber !== (pending ? "CIT-221-299/2026" : `CIT-221-29${user.email.endsWith("1@example.test") ? "1" : "2"}/2026`) ||
      profile.registrationStatus !== (pending ? "PENDING" : "CONFIRMED")
    ) refuse(`user ${user.email} has a modified student registration profile`);

    if (pending) {
      if (
        profile.registrationDecidedAt !== null ||
        profile.registrationDecidedByUserId !== null ||
        profile.registrationDecisionBasis !== null ||
        profile.registrationDecisionReason !== null ||
        profile.rejectedRegistrationNumber !== null ||
        profile.university !== null ||
        profile.faculty !== null ||
        profile.department !== null ||
        profile.course !== null ||
        profile.yearOfStudy !== null ||
        profile.phone !== null ||
        profile.expectedGraduation !== null
      ) refuse(`user ${user.email} has unexpected pending-student data`);
    } else if (
      profile.registrationDecidedByUserId !== adminId ||
      profile.registrationDecisionBasis !== "Demo seed" ||
      profile.registrationDecisionReason !== null ||
      profile.rejectedRegistrationNumber !== null ||
      !profile.registrationDecidedAt ||
      profile.university !== "Demo University" ||
      profile.faculty !== "Science" ||
      profile.department !== "CIT" ||
      profile.course !== "Information Technology" ||
      profile.yearOfStudy !== 3 ||
      profile.phone !== `+25471234567${user.email.endsWith("1@example.test") ? "0" : "1"}` ||
      profile.expectedGraduation?.toISOString() !== "2027-12-01T00:00:00.000Z"
    ) refuse(`user ${user.email} has a modified student registration profile`);
  } else if (user.studentProfile) {
    refuse(`user ${user.email} has an unexpected student profile`);
  }
}

export interface DemoRemovalCounts {
  users: number;
  roles: number;
  profiles: number;
  organization: number;
  reviewer: number;
  documentTypes: number;
  terminationReasons: number;
  reportingSchedule: number;
  applications: number;
  attachments: number;
  documents: number;
  documentVersions: number;
  weeklyLogs: number;
  weeklyLogVersions: number;
  supervisionVisits: number;
  terminationRecords: number;
  industryEvaluations: number;
  industryEvaluationRatings: number;
  industryEvaluationVersions: number;
  finalEvaluations: number;
  finalEvaluationRatings: number;
  refreshTokens: number;
  passwordResetTokens: number;
  emailVerificationTokens: number;
  notifications: number;
  auditLogs: number;
}

function ids<T extends { id: string }>(rows: readonly T[]): string[] {
  return rows.map(({ id }) => id);
}

function targetKey(type: string, id: string): string {
  return `${type}:${id}`;
}

function requireDemoActor(userId: string | null, demoUserIds: ReadonlySet<string>, description: string): void {
  if (userId && !demoUserIds.has(userId)) refuse(`${description} refers to a non-demo user`);
}

export async function removeDemoSeed(
  tx: Prisma.TransactionClient,
  commit: boolean,
): Promise<DemoRemovalCounts> {
  const users = await tx.user.findMany({
    where: { email: { in: DEMO_USERS.map(({ email }) => email) } },
    include: demoUserInclude,
  });
  const byEmail = new Map(users.map((user) => [user.email, user]));
  const organizationRows = await tx.organization.findMany({
    where: { name: "Demo Organization" },
    include: {
      supervisorProfiles: { include: { _count: { select: { attachments: true, claimedApplications: true } } } },
      _count: { select: { applications: true, attachments: true, invitations: true } },
    },
  });
  const documentTypes = await tx.documentTypeConfig.findMany({
    where: { code: { in: DOCUMENT_TYPES.map(({ code }) => code) } },
    include: { _count: { select: { documents: true } } },
  });
  const terminationReasons = await tx.terminationReasonCategory.findMany({
    where: { code: { in: TERMINATION_REASONS.map(({ code }) => code) } },
    include: { _count: { select: { terminationRecords: true } } },
  });

  if (users.length === 0) {
    if (organizationRows.length || documentTypes.length || terminationReasons.length) {
      refuse("demo-marked rows exist without the complete demo user set");
    }
    return {
      users: 0, roles: 0, profiles: 0, organization: 0, reviewer: 0, documentTypes: 0,
      terminationReasons: 0, reportingSchedule: 0, applications: 0, attachments: 0,
      documents: 0, documentVersions: 0, weeklyLogs: 0, weeklyLogVersions: 0,
      supervisionVisits: 0, terminationRecords: 0, industryEvaluations: 0,
      industryEvaluationRatings: 0, industryEvaluationVersions: 0, finalEvaluations: 0,
      finalEvaluationRatings: 0, refreshTokens: 0, passwordResetTokens: 0,
      emailVerificationTokens: 0, notifications: 0, auditLogs: 0,
    };
  }
  if (users.length !== DEMO_USERS.length) refuse("the demo user set is incomplete");
  if (organizationRows.length !== 1) refuse("the demo organization is missing or ambiguous");
  const organization = organizationRows[0];
  const admin = byEmail.get("demo.admin@example.test");
  const university = byEmail.get("demo.university@example.test");
  if (!admin || !university || !organization) refuse("the demo administrator, university supervisor, or organization is missing");

  const userIds = new Set(ids(users));
  const userIdList = [...userIds];
  const studentProfiles = users.flatMap((user) => user.studentProfile ? [user.studentProfile] : []);
  const studentProfileIds = new Set(ids(studentProfiles));
  const organizationProfiles = users.flatMap((user) => user.organizationSupervisorProfiles);
  const demoStudentIds = new Set([
    byEmail.get("demo.student1@example.test")?.studentProfile?.id,
    byEmail.get("demo.student2@example.test")?.studentProfile?.id,
    byEmail.get("demo.pending@example.test")?.studentProfile?.id,
  ].filter((id): id is string => Boolean(id)));
  if (demoStudentIds.size !== 3) refuse("one or more demo student profiles are missing");

  const expectedSupervisorIds = [
    byEmail.get("demo.org1@example.test")!.id,
    byEmail.get("demo.org2@example.test")!.id,
  ].sort();
  const supervisorIds = organization.supervisorProfiles.map(({ userId }) => userId).sort();
  if (
    organization.status !== "ACTIVE" ||
    organization.proposedByUserId !== admin.id ||
    organization.approvedByUserId !== admin.id ||
    !organization.approvedAt ||
    organization.rejectedByUserId !== null ||
    organization.rejectedAt !== null ||
    organization.rejectionReason !== null ||
    organization.suspendedByUserId !== null ||
    organization.suspendedAt !== null ||
    organization.suspensionReason !== null ||
    organization.reinstatedAt !== null ||
    organization._count.invitations !== 0 ||
    JSON.stringify(supervisorIds) !== JSON.stringify(expectedSupervisorIds)
  ) refuse("the demo organization has unexpected or cross-owned data");

  const applications = await tx.attachmentApplication.findMany({
    where: { studentId: { in: [...demoStudentIds] } },
    include: applicationInclude,
  });
  const applicationPlan = buildDemoApplicationRemovalPlan(applications, {
    demoStudentIds,
    demoUserIds: userIds,
    organizationSupervisorOrganizationById: new Map(
      organizationProfiles.map((profile) => [profile.id, profile.organizationId]),
    ),
    universitySupervisorProfileId: university.universitySupervisorProfile?.id ?? null,
  });
  const {
    attachments, appDocuments, documents, documentVersions, weeklyLogs, weeklyLogVersions,
    visits, terminationRecords, industryEvaluations, industryRatings, industryVersions,
    finalEvaluations, finalRatings,
  } = applicationPlan;
  const applicationIds = new Set(ids(applications));
  const attachmentIds = new Set(ids(attachments));
  const documentIds = new Set(ids(documents));
  const weeklyLogIds = new Set(ids(weeklyLogs));
  const visitIds = new Set(ids(visits));
  const terminationRecordIds = new Set(ids(terminationRecords));
  const industryEvaluationIds = new Set(ids(industryEvaluations));
  const industryVersionIds = new Set(ids(industryVersions));
  const finalEvaluationIds = new Set(ids(finalEvaluations));

  for (const attachment of attachments) {
    for (const version of attachment.documents.flatMap((document) => document.versions)) {
      requireDemoActor(version.uploadedByUserId, userIds, "document uploader");
    }
    for (const log of attachment.weeklyLogs) {
      requireDemoActor(log.reviewedById, userIds, "weekly-log reviewer");
      requireDemoActor(log.orgVerifiedBy, userIds, "weekly-log verifier");
    }
    for (const visit of attachment.supervisionVisits) {
      if (visit.universitySupervisorId !== byEmail.get("demo.university@example.test")?.id) {
        refuse("a supervision visit is not owned by the demo supervisor");
      }
    }
    if (attachment.terminationRecord) {
      requireDemoActor(attachment.terminationRecord.initiatedByUserId, userIds, "termination initiator");
      requireDemoActor(attachment.terminationRecord.clearanceGrantedByAdminId, userIds, "termination clearer");
    }
    if (attachment.industryEvaluation) {
      requireDemoActor(attachment.industryEvaluation.submittedByUserId, userIds, "industry evaluation submitter");
    }
    for (const evaluation of attachment.finalEvaluations) {
      if (evaluation.universitySupervisorId !== byEmail.get("demo.university@example.test")?.id) {
        refuse("a final evaluation is not owned by the demo supervisor");
      }
      if (evaluation.industryEvaluationVersionIdUsed &&
        !industryVersions.some((version) => version.id === evaluation.industryEvaluationVersionIdUsed)) {
        refuse("a final evaluation references a non-demo industry version");
      }
      if (evaluation.supersededByFinalEvaluationId &&
        !finalEvaluationIds.has(evaluation.supersededByFinalEvaluationId)) {
        refuse("a final evaluation is linked to a non-demo evaluation");
      }
    }
  }
  for (const version of appDocuments.flatMap((document) => document.versions)) {
    requireDemoActor(version.uploadedByUserId, userIds, "document uploader");
  }

  const reviewers = await tx.registrationReviewer.findMany({
    where: { userId: university.id, departmentCode: "CIT" },
  });
  const reviewer = reviewers[0];
  if (
    reviewers.length !== 1 ||
    !reviewer ||
    reviewer.grantedByUserId !== admin.id ||
    reviewer.revokedAt !== null ||
    reviewer.revokedByUserId !== null
  ) refuse("the demo registration reviewer is missing or modified");

  if (documentTypes.length !== DOCUMENT_TYPES.length) refuse("demo document types are missing or ambiguous");
  for (const expected of DOCUMENT_TYPES) {
    const row = documentTypes.find((candidate) => candidate.code === expected.code);
    const linkedDocuments = row ? documents.filter((document) => document.documentTypeId === row.id).length : 0;
    if (
      !row ||
      row.category !== expected.category ||
      row.name !== expected.name ||
      row.isRequired !== expected.isRequired ||
      !row.isActive ||
      row.createdByUserId !== admin.id ||
      row._count.documents !== linkedDocuments
    ) refuse(`document type ${expected.code} is unowned, modified, or cross-owned`);
  }

  if (terminationReasons.length !== TERMINATION_REASONS.length) refuse("demo termination reasons are missing or ambiguous");
  for (const expected of TERMINATION_REASONS) {
    const row = terminationReasons.find((candidate) => candidate.code === expected.code);
    const linkedRecords = row ? terminationRecords.filter((record) => record.reasonCategoryId === row.id).length : 0;
    if (
      !row ||
      row.name !== expected.name ||
      row.requiresAdminClearanceForReapplication !== expected.requiresAdminClearanceForReapplication ||
      !row.isActive ||
      row.createdByUserId !== admin.id ||
      row._count.terminationRecords !== linkedRecords
    ) refuse(`termination reason ${expected.code} is unowned, modified, or cross-owned`);
  }

  const reportingSchedule = await tx.reportingScheduleConfig.findUnique({ where: { id: 1 } });
  const removeReportingSchedule = reportingSchedule?.updatedByUserId === admin.id;
  if (
    removeReportingSchedule &&
    (reportingSchedule.periodLengthDays !== 7 ||
      reportingSchedule.submissionDeadlineOffsetDays !== 7)
  ) refuse("the demo-linked reporting schedule has been modified");

  const refreshTokens = await tx.refreshToken.findMany({ where: { userId: { in: userIdList } } });
  const refreshTokenIds = new Set(ids(refreshTokens));
  const outgoingRefreshIds = [...new Set(refreshTokens.flatMap((token) => token.replacedById ? [token.replacedById] : []))];
  const replacementTokens = outgoingRefreshIds.length
    ? await tx.refreshToken.findMany({ where: { id: { in: outgoingRefreshIds } } })
    : [];
  const replacementById = new Map(replacementTokens.map((token) => [token.id, token]));
  for (const token of refreshTokens) {
    if (!token.replacedById) continue;
    const replacement = replacementById.get(token.replacedById);
    if (!replacement || replacement.userId !== token.userId) refuse("a demo refresh-token chain crosses user ownership");
  }
  const externalRefreshLinks = refreshTokenIds.size
    ? await tx.refreshToken.findMany({
      where: { replacedById: { in: [...refreshTokenIds] }, userId: { notIn: userIdList } },
      select: { id: true },
    })
    : [];
  if (externalRefreshLinks.length) refuse("a non-demo refresh token points into the demo token chain");
  const passwordResetTokens = await tx.passwordResetToken.findMany({ where: { userId: { in: userIdList } } });
  const emailVerificationTokens = await tx.emailVerificationToken.findMany({ where: { userId: { in: userIdList } } });

  const targetIds = new Set<string>();
  const targetKeys = new Set<string>();
  const addTargets = (type: string, rowIds: Iterable<string>) => {
    for (const id of rowIds) {
      targetIds.add(id);
      targetKeys.add(targetKey(type, id));
    }
  };
  addTargets("User", userIds);
  addTargets("StudentProfile", studentProfileIds);
  addTargets("AdminProfile", users.flatMap((user) => user.adminProfile ? [user.adminProfile.id] : []));
  addTargets("UniversitySupervisorProfile", users.flatMap((user) => user.universitySupervisorProfile ? [user.universitySupervisorProfile.id] : []));
  addTargets("OrganizationSupervisorProfile", ids(organizationProfiles));
  addTargets("Organization", [organization.id]);
  addTargets("RegistrationReviewer", ids(reviewers));
  addTargets("DocumentTypeConfig", ids(documentTypes));
  addTargets("TerminationReasonCategory", ids(terminationReasons));
  if (removeReportingSchedule) addTargets("ReportingScheduleConfig", ["1"]);
  addTargets("AttachmentApplication", applicationIds);
  addTargets("Attachment", attachmentIds);
  addTargets("Document", documentIds);
  addTargets("WeeklyLog", weeklyLogIds);
  addTargets("WeeklyLogVersion", ids(weeklyLogVersions));
  addTargets("SupervisionVisit", visitIds);
  addTargets("TerminationRecord", terminationRecordIds);
  addTargets("IndustryEvaluation", industryEvaluationIds);
  addTargets("IndustryEvaluationVersion", industryVersionIds);
  addTargets("FinalEvaluation", finalEvaluationIds);

  const notifications = await tx.notification.findMany({
    where: {
      OR: [
        { recipientUserId: { in: userIdList } },
        { relatedEntityId: { in: [...targetIds] } },
      ],
    },
  });
  for (const notification of notifications) {
    if (!userIds.has(notification.recipientUserId)) refuse("a notification for demo data belongs to a non-demo user");
    if ((notification.relatedEntityType === null) !== (notification.relatedEntityId === null)) {
      refuse("a demo notification has an ambiguous related entity");
    }
  }

  const auditLogs = await tx.auditLog.findMany({
    where: {
      OR: [
        { actorUserId: { in: userIdList } },
        { targetId: { in: [...targetIds] } },
      ],
    },
  });
  for (const audit of auditLogs) {
    if (!userIds.has(audit.actorUserId) || !targetKeys.has(targetKey(audit.targetType, audit.targetId))) {
      refuse("an audit record has a cross-owned or ambiguous actor/target");
    }
  }

  const outsideAttachmentLinks = attachmentIds.size
    ? await tx.attachment.findMany({
      where: { previousAttachmentId: { in: [...attachmentIds] }, id: { notIn: [...attachmentIds] } },
      select: { id: true },
    })
    : [];
  if (outsideAttachmentLinks.length) refuse("a non-demo attachment depends on a demo attachment");
  const outsideEvaluationLinks = finalEvaluationIds.size
    ? await tx.finalEvaluation.findMany({
      where: {
        OR: [
          { supersededByFinalEvaluationId: { in: [...finalEvaluationIds] }, attachmentId: { notIn: [...attachmentIds] } },
          { industryEvaluationVersionIdUsed: { in: [...industryVersionIds] }, attachmentId: { notIn: [...attachmentIds] } },
        ],
      },
      select: { id: true },
    })
    : [];
  if (outsideEvaluationLinks.length) refuse("a non-demo evaluation depends on a demo evaluation");

  const ownedOrganizationApplications = applications.filter((application) => application.organizationId === organization.id);
  const ownedOrganizationAttachments = attachments.filter((attachment) => attachment.organizationId === organization.id);
  const expectedOrganizationProfiles = new Map(
    organizationProfiles.map((profile) => [profile.id, profile.userId]),
  );
  if (
    organization._count.applications !== ownedOrganizationApplications.length ||
    organization._count.attachments !== ownedOrganizationAttachments.length ||
    organization.supervisorProfiles.length !== expectedOrganizationProfiles.size ||
    organization.supervisorProfiles.some((profile) => expectedOrganizationProfiles.get(profile.id) !== profile.userId)
  ) refuse("the demo organization has applications, attachments, or supervisors with unproven ownership");

  const organizationSupervisorUsage = new Map<string, { attachments: number; applications: number }>();
  for (const profile of organizationProfiles) {
    organizationSupervisorUsage.set(profile.id, {
      attachments: attachments.filter((attachment) => attachment.organizationSupervisorId === profile.id).length,
      applications: applications.filter((application) => application.claimedBySupervisorId === profile.id).length,
    });
  }
  for (const profile of organization.supervisorProfiles) {
    const usage = organizationSupervisorUsage.get(profile.id);
    if (
      !usage ||
      profile._count.attachments !== usage.attachments ||
      profile._count.claimedApplications !== usage.applications
    ) refuse("a demo organization-supervisor profile has cross-owned attachments or applications");
  }
  const profileUsageByUser = new Map<string, {
    studentApplications: number;
    studentAttachments: number;
    universityAttachments: number;
    organizationSupervisorUsage: Map<string, { attachments: number; applications: number }>;
  }>();
  for (const user of users) {
    const profileUsage = {
      studentApplications: user.studentProfile
        ? applications.filter((application) => application.studentId === user.studentProfile!.id).length
        : 0,
      studentAttachments: user.studentProfile
        ? attachments.filter((attachment) => attachment.studentId === user.studentProfile!.id).length
        : 0,
      universityAttachments: user.universitySupervisorProfile
        ? attachments.filter((attachment) => attachment.universitySupervisorId === user.universitySupervisorProfile!.id).length
        : 0,
      organizationSupervisorUsage,
    };
    profileUsageByUser.set(user.id, profileUsage);
  }

  const expectedCountsByUser = new Map<string, Record<(typeof COUNT_RELATIONS)[number], number>>();
  for (const user of users) {
    expectedCountsByUser.set(user.id, Object.fromEntries(COUNT_RELATIONS.map((relation) => [relation, 0])) as
      Record<(typeof COUNT_RELATIONS)[number], number>);
    expectedCountsByUser.get(user.id)!.roles = 1;
  }
  const addRef = (userId: string | null, relation: (typeof COUNT_RELATIONS)[number]) => {
    if (userId === null) return;
    const expected = expectedCountsByUser.get(userId);
    if (!expected) refuse(`${relation} references a non-demo user`);
    expected[relation] += 1;
  };
  Object.assign(expectedCountsByUser.get(admin.id)!, {
    organizationsApproved: 1,
    organizationsProposed: 1,
    registrationDecisionsMade: 2,
    registrationReviewersGranted: 1,
    createdDocumentTypes: 4,
    createdTerminationReasons: 2,
    updatedReportingConfigs: Number(removeReportingSchedule),
  });
  Object.assign(expectedCountsByUser.get(university.id)!, { registrationReviewerAssignments: 1 });
  for (const profile of organizationProfiles) addRef(profile.userId, "organizationSupervisorProfiles");
  for (const app of applications) {
    addRef(app.createdById, "applicationsCreated");
    addRef(app.reviewedById, "applicationsReviewed");
    addRef(app.cancelledById, "cancelledApplications");
  }
  for (const version of documentVersions) addRef(version.uploadedByUserId, "documentVersionsUploaded");
  for (const log of weeklyLogs) {
    addRef(log.reviewedById, "weeklyLogsReviewed");
    addRef(log.orgVerifiedBy, "weeklyLogsVerified");
  }
  for (const visit of visits) addRef(visit.universitySupervisorId, "supervisionVisitsConducted");
  for (const record of terminationRecords) {
    addRef(record.initiatedByUserId, "terminationsInitiated");
    addRef(record.clearanceGrantedByAdminId, "terminationsCleared");
  }
  for (const evaluation of industryEvaluations) addRef(evaluation.submittedByUserId, "industryEvaluationsSubmitted");
  for (const evaluation of finalEvaluations) addRef(evaluation.universitySupervisorId, "finalEvaluationsPerformed");
  for (const token of refreshTokens) addRef(token.userId, "refreshTokens");
  for (const token of passwordResetTokens) addRef(token.userId, "passwordResetTokens");
  for (const token of emailVerificationTokens) addRef(token.userId, "emailVerificationTokens");
  for (const notification of notifications) addRef(notification.recipientUserId, "notifications");
  for (const audit of auditLogs) addRef(audit.actorUserId, "auditLogEntries");

  for (const user of users) {
    assertDemoUserOwned(
      user,
      admin.id,
      organization.id,
      expectedCountsByUser.get(user.id)!,
      profileUsageByUser.get(user.id)!,
    );
  }

  const counts: DemoRemovalCounts = {
    users: users.length,
    roles: users.reduce((total, user) => total + user.roles.length, 0),
    profiles: users.reduce(
      (total, user) =>
        total +
        Number(Boolean(user.adminProfile)) +
        Number(Boolean(user.universitySupervisorProfile)) +
        user.organizationSupervisorProfiles.length +
        Number(Boolean(user.studentProfile)),
      0,
    ),
    organization: 1,
    reviewer: reviewers.length,
    documentTypes: documentTypes.length,
    terminationReasons: terminationReasons.length,
    reportingSchedule: Number(Boolean(removeReportingSchedule)),
    applications: applications.length,
    attachments: attachments.length,
    documents: documents.length,
    documentVersions: documentVersions.length,
    weeklyLogs: weeklyLogs.length,
    weeklyLogVersions: weeklyLogVersions.length,
    supervisionVisits: visits.length,
    terminationRecords: terminationRecords.length,
    industryEvaluations: industryEvaluations.length,
    industryEvaluationRatings: industryRatings.length,
    industryEvaluationVersions: industryVersions.length,
    finalEvaluations: finalEvaluations.length,
    finalEvaluationRatings: finalRatings.length,
    refreshTokens: refreshTokens.length,
    passwordResetTokens: passwordResetTokens.length,
    emailVerificationTokens: emailVerificationTokens.length,
    notifications: notifications.length,
    auditLogs: auditLogs.length,
  };
  if (!commit) return counts;

  const appIds = [...applicationIds];
  const attachmentIdList = [...attachmentIds];
  const documentIdList = [...documentIds];
  const weeklyLogIdList = [...weeklyLogIds];
  const industryEvaluationIdList = [...industryEvaluationIds];
  const finalEvaluationIdList = [...finalEvaluationIds];
  await tx.auditLog.deleteMany({ where: { id: { in: ids(auditLogs) } } });
  await tx.notification.deleteMany({ where: { id: { in: ids(notifications) } } });
  await tx.passwordResetToken.deleteMany({ where: { id: { in: ids(passwordResetTokens) } } });
  await tx.emailVerificationToken.deleteMany({ where: { id: { in: ids(emailVerificationTokens) } } });
  if (refreshTokens.length) {
    await tx.refreshToken.updateMany({ where: { id: { in: [...refreshTokenIds] } }, data: { replacedById: null } });
    await tx.refreshToken.deleteMany({ where: { id: { in: [...refreshTokenIds] } } });
  }
  await tx.finalEvaluationRating.deleteMany({ where: { finalEvaluationId: { in: finalEvaluationIdList } } });
  if (finalEvaluationIdList.length) {
    await tx.finalEvaluation.updateMany({
      where: { id: { in: finalEvaluationIdList } },
      data: { supersededByFinalEvaluationId: null },
    });
  }
  await tx.finalEvaluation.deleteMany({ where: { id: { in: finalEvaluationIdList } } });
  await tx.industryEvaluationRating.deleteMany({ where: { industryEvaluationId: { in: industryEvaluationIdList } } });
  await tx.industryEvaluationVersion.deleteMany({ where: { industryEvaluationId: { in: industryEvaluationIdList } } });
  await tx.industryEvaluation.deleteMany({ where: { id: { in: industryEvaluationIdList } } });
  await tx.terminationRecord.deleteMany({ where: { id: { in: ids(terminationRecords) } } });
  await tx.weeklyLogVersion.deleteMany({ where: { weeklyLogId: { in: weeklyLogIdList } } });
  await tx.weeklyLog.deleteMany({ where: { id: { in: weeklyLogIdList } } });
  await tx.supervisionVisit.deleteMany({ where: { id: { in: ids(visits) } } });
  await tx.documentVersion.deleteMany({ where: { documentId: { in: documentIdList } } });
  await tx.document.deleteMany({ where: { id: { in: documentIdList } } });
  if (attachmentIdList.length) {
    await tx.attachment.updateMany({
      where: { id: { in: attachmentIdList } },
      data: { previousAttachmentId: null },
    });
  }
  await tx.attachment.deleteMany({ where: { id: { in: attachmentIdList } } });
  await tx.attachmentApplication.deleteMany({ where: { id: { in: appIds } } });
  await tx.documentTypeConfig.deleteMany({ where: { id: { in: ids(documentTypes) } } });
  await tx.terminationReasonCategory.deleteMany({ where: { id: { in: ids(terminationReasons) } } });
  if (removeReportingSchedule) await tx.reportingScheduleConfig.delete({ where: { id: 1 } });
  await tx.registrationReviewer.deleteMany({ where: { id: { in: ids(reviewers) } } });
  await tx.adminProfile.deleteMany({ where: { userId: admin.id } });
  await tx.universitySupervisorProfile.deleteMany({ where: { userId: university.id } });
  await tx.organizationSupervisorProfile.deleteMany({ where: { organizationId: organization.id } });
  await tx.studentProfile.deleteMany({ where: { userId: { in: userIdList } } });
  await tx.userRole.deleteMany({ where: { userId: { in: userIdList } } });
  await tx.organization.delete({ where: { id: organization.id } });
  await tx.user.deleteMany({ where: { id: { in: userIdList } } });
  return counts;
}
