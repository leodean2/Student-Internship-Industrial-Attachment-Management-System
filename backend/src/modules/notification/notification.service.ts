import type { Tx } from "../../infrastructure/transaction";
import { NOTIFICATION_EVENTS, type NotificationEventKey, type NotificationTemplate } from "./notification.catalogue";
import type { AttachmentParties, NotificationRepository } from "./notification.repository";

export interface NotificationServiceDeps {
  repo: NotificationRepository;
}

export interface EmitParams {
  recipientUserIds: readonly string[];
  actorUserId?: string;
  entityId: string;
  dedupeKey?: string;
}

export interface NotificationEmitter {
  emit(tx: Tx, key: NotificationEventKey, params: EmitParams): Promise<number>;
  studentUserId(tx: Tx, studentId: string): Promise<string | null>;
  attachmentParties(tx: Tx, attachmentId: string): Promise<AttachmentParties | null>;
  organizationSupervisorUserIds(tx: Tx, organizationId: string): Promise<string[]>;
  adminUserIds(tx: Tx): Promise<string[]>;
}

export class NotificationService {
  constructor(private readonly deps: NotificationServiceDeps) {}

  async emit(tx: Tx, key: NotificationEventKey, params: EmitParams): Promise<number> {
    const template: NotificationTemplate = NOTIFICATION_EVENTS[key];
    if (template.requiresDedupeKey && !params.dedupeKey) {
      throw new Error(`Notification ${key} requires a dedupe key.`);
    }
    const candidates = [...new Set(params.recipientUserIds)].filter((id) => id !== params.actorUserId);
    if (candidates.length === 0) return 0;

    const recipients = await this.deps.repo.filterActiveUserIds(tx, candidates);
    if (recipients.length === 0) return 0;

    return this.deps.repo.insertMany(
      tx,
      recipients.map((recipientUserId) => ({
        recipientUserId,
        type: key,
        title: template.title,
        message: template.message,
        relatedEntityType: template.entityType,
        relatedEntityId: params.entityId,
        dedupeKey: params.dedupeKey ? `${key}:${params.dedupeKey}` : null,
      })),
    );
  }

  attachmentParties(tx: Tx, attachmentId: string): Promise<AttachmentParties | null> {
    return this.deps.repo.findAttachmentParties(tx, attachmentId);
  }

  studentUserId(tx: Tx, studentId: string): Promise<string | null> {
    return this.deps.repo.findStudentUserId(tx, studentId);
  }

  organizationSupervisorUserIds(tx: Tx, organizationId: string): Promise<string[]> {
    return this.deps.repo.findActiveOrganizationSupervisorUserIds(tx, organizationId);
  }

  adminUserIds(tx: Tx): Promise<string[]> {
    return this.deps.repo.findActiveAdminUserIds(tx);
  }
}
