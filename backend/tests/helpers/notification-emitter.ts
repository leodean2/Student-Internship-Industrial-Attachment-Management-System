import type { Tx } from "../../src/infrastructure/transaction";
import type { NotificationEmitter, EmitParams } from "../../src/modules/notification/notification.service";
import type { AttachmentParties } from "../../src/modules/notification/notification.repository";
import type { NotificationEventKey } from "../../src/modules/notification/notification.catalogue";

export interface EmittedNotification {
  key: NotificationEventKey;
  params: EmitParams;
}

export function createTestNotificationEmitter(): {
  emitter: NotificationEmitter;
  events: EmittedNotification[];
  failEmit(error: Error | null): void;
} {
  const events: EmittedNotification[] = [];
  let emitError: Error | null = null;
  const emitter: NotificationEmitter = {
    emit: async (_tx: Tx, key, params) => {
      if (emitError) throw emitError;
      events.push({ key, params });
      return params.recipientUserIds.length;
    },
    studentUserId: async (_tx, studentId) => `user-${studentId}`,
    attachmentParties: async (_tx, attachmentId): Promise<AttachmentParties> => ({
      studentUserId: `student-user-${attachmentId}`,
      universitySupervisorUserId: `university-user-${attachmentId}`,
      organizationSupervisorUserId: `organization-user-${attachmentId}`,
    }),
    organizationSupervisorUserIds: async () => ["organization-supervisor-user"],
    adminUserIds: async () => ["admin-user-1", "admin-user-2"],
  };
  return {
    emitter,
    events,
    failEmit: (error) => {
      emitError = error;
    },
  };
}
