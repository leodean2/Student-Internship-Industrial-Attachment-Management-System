import { z } from "zod";

export const ATTACHMENT_STATUSES = ["CONFIRMED", "ACTIVE", "COMPLETION_PENDING", "COMPLETED", "ENDED_EARLY"] as const;

export const attachmentIdSchema = z.string().uuid();

/** universitySupervisorId is the UniversitySupervisorProfile id. */
export const assignSupervisorBodySchema = z.strictObject({ universitySupervisorId: z.string().uuid() });
export type AssignSupervisorInput = z.infer<typeof assignSupervisorBodySchema>;

export const adminAttachmentListQuerySchema = z
  .strictObject({
    status: z.enum(ATTACHMENT_STATUSES).optional(),
    studentId: z.string().uuid().optional(),
    organizationId: z.string().uuid().optional(),
    universitySupervisorId: z.string().uuid().optional(),
    /** unassigned=true lists attachments that have no University Supervisor yet. */
    unassigned: z
      .enum(["true"])
      .transform(() => true as const)
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().uuid().optional(),
  })
  .refine((query) => !(query.unassigned && query.universitySupervisorId), {
    path: ["unassigned"],
    message: "Use either unassigned or universitySupervisorId, not both.",
  });
export type AdminAttachmentListQuery = z.infer<typeof adminAttachmentListQuerySchema>;

export const studentAttachmentListQuerySchema = z.strictObject({
  status: z.enum(ATTACHMENT_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});
export type StudentAttachmentListQuery = z.infer<typeof studentAttachmentListQuerySchema>;
