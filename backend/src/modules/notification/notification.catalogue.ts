export type NotificationEntityType =
  | "AttachmentApplication"
  | "Attachment"
  | "WeeklyLog"
  | "SupervisionVisit"
  | "IndustryEvaluation"
  | "FinalEvaluation";

export interface NotificationTemplate {
  title: string;
  message: string;
  entityType: NotificationEntityType;
  requiresDedupeKey?: true;
}

export const NOTIFICATION_EVENTS = {
  APPLICATION_ADMIN_CREATED: {
    title: "Application created for you",
    message: "An administrator created an attachment application for you. Please review and acknowledge it.",
    entityType: "AttachmentApplication",
  },
  APPLICATION_APPROVED: {
    title: "Application ready to claim",
    message: "An approved application for your organization is available to claim.",
    entityType: "AttachmentApplication",
  },
  APPLICATION_REJECTED: {
    title: "Application not approved",
    message: "Your attachment application was not approved.",
    entityType: "AttachmentApplication",
  },
  APPLICATION_ADMIN_CANCELLED: {
    title: "Application cancelled",
    message: "An administrator cancelled your attachment application.",
    entityType: "AttachmentApplication",
  },
  APPLICATION_CLAIMED: {
    title: "Application claimed",
    message: "A supervisor at the organization claimed your application.",
    entityType: "AttachmentApplication",
  },
  APPLICATION_ACCEPTED: {
    title: "Placement confirmed",
    message: "The organization accepted your application and your attachment has been created.",
    entityType: "Attachment",
  },
  APPLICATION_DECLINED: {
    title: "Application declined",
    message: "The organization declined your application.",
    entityType: "AttachmentApplication",
  },
  ATTACHMENT_CONFIRMED: {
    title: "Attachment confirmed",
    message: "Your attachment is confirmed and will start on its start date.",
    entityType: "Attachment",
  },
  ATTACHMENT_ACTIVATED: {
    title: "Attachment started",
    message: "The attachment is now active.",
    entityType: "Attachment",
  },
  ATTACHMENT_COMPLETION_PENDING: {
    title: "Attachment ended",
    message: "The attachment reached its end date and is awaiting its final evaluation.",
    entityType: "Attachment",
  },
  UNIVERSITY_SUPERVISOR_ASSIGNED: {
    title: "University Supervisor assigned",
    message: "A University Supervisor was assigned to this attachment.",
    entityType: "Attachment",
  },
  WEEKLY_LOG_SUBMITTED: {
    title: "Weekly log submitted",
    message: "A student submitted a weekly log for your review.",
    entityType: "WeeklyLog",
  },
  WEEKLY_LOG_REVIEWED: {
    title: "Weekly log reviewed",
    message: "Your weekly log was reviewed.",
    entityType: "WeeklyLog",
  },
  WEEKLY_LOG_REVISION_REQUESTED: {
    title: "Revision requested",
    message: "Your University Supervisor asked for changes to a weekly log.",
    entityType: "WeeklyLog",
  },
  WEEKLY_LOG_ORG_VERIFIED: {
    title: "Weekly log verified",
    message: "Your organization supervisor verified a weekly log.",
    entityType: "WeeklyLog",
  },
  SUPERVISION_VISIT_CREATED: {
    title: "Supervision visit recorded",
    message: "A supervision visit was recorded. You can acknowledge it.",
    entityType: "SupervisionVisit",
  },
  SUPERVISION_VISIT_ACKNOWLEDGED: {
    title: "Visit acknowledged",
    message: "A student acknowledged a supervision visit.",
    entityType: "SupervisionVisit",
  },
  INDUSTRY_EVALUATION_FIRST_SAVED: {
    title: "Industry evaluation available",
    message: "The organization supervisor submitted an industry evaluation.",
    entityType: "IndustryEvaluation",
  },
  FINAL_EVALUATION_FINALIZED: {
    title: "Final evaluation available",
    message: "Your final evaluation has been finalized.",
    entityType: "FinalEvaluation",
  },
  FINAL_EVALUATION_REOPENED: {
    title: "Final evaluation reopened",
    message: "The final evaluation was reopened for reconsideration.",
    entityType: "FinalEvaluation",
  },
  ATTACHMENT_TERMINATED: {
    title: "Attachment ended early",
    message: "The attachment was ended early.",
    entityType: "Attachment",
  },
  ATTACHMENT_CLEARANCE_GRANTED: {
    title: "Clearance granted",
    message: "You are cleared to apply for a new attachment.",
    entityType: "Attachment",
  },
  ATTACHMENT_CLEARANCE_REQUIRED: {
    title: "Clearance needed",
    message: "A terminated attachment needs administrator clearance before the student can reapply.",
    entityType: "Attachment",
    requiresDedupeKey: true,
  },
  ATTACHMENT_DATES_CORRECTED: {
    title: "Attachment dates corrected",
    message: "An administrator corrected the start or end date of this attachment.",
    entityType: "Attachment",
  },
  ORGANIZATION_SUPERVISOR_ASSIGNED: {
    title: "Attachment assigned to you",
    message: "An administrator assigned you as the organization supervisor for an attachment.",
    entityType: "Attachment",
  },
  ORGANIZATION_SUPERVISOR_REMOVED: {
    title: "Attachment reassigned",
    message: "An administrator assigned this attachment to a different organization supervisor.",
    entityType: "Attachment",
  },
  ATTACHMENT_BLOCKED_NO_SUPERVISOR: {
    title: "Attachment cannot start",
    message: "An attachment is past its start date but has no University Supervisor assigned.",
    entityType: "Attachment",
    requiresDedupeKey: true,
  },
  ATTACHMENT_BLOCKED_STUDENT_INACTIVE: {
    title: "Attachment cannot start",
    message: "An attachment is past its start date but the student's account is not active.",
    entityType: "Attachment",
    requiresDedupeKey: true,
  },
} as const satisfies Record<string, NotificationTemplate>;

export type NotificationEventKey = keyof typeof NOTIFICATION_EVENTS;
