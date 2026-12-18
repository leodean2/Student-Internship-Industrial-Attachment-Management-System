import type { ActorContext } from "../auth/actor-context";
import type { TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import type { NotificationRecord, NotificationRepository } from "./notification.repository";

export interface NotificationInboxServiceDeps {
  repo: NotificationRepository;
  runTx: TxRunner;
}

export function toNotificationView(record: NotificationRecord) {
  return {
    id: record.id,
    type: record.type,
    title: record.title,
    message: record.message,
    relatedEntityType: record.relatedEntityType,
    relatedEntityId: record.relatedEntityId,
    readAt: record.readAt,
    createdAt: record.createdAt,
  };
}
export type NotificationView = ReturnType<typeof toNotificationView>;

export class NotificationInboxService {
  constructor(private readonly deps: NotificationInboxServiceDeps) {}

  async list(actor: ActorContext, query: { limit: number; unread?: boolean; cursor?: string }) {
    return this.deps.runTx(async (tx) =>
      (await this.deps.repo.list(tx, actor.userId, query)).map(toNotificationView),
    );
  }

  async unreadCount(actor: ActorContext): Promise<{ count: number }> {
    return this.deps.runTx(async (tx) => ({ count: await this.deps.repo.countUnread(tx, actor.userId) }));
  }

  async markRead(actor: ActorContext, id: string): Promise<{ id: string; read: true }> {
    return this.deps.runTx(async (tx) => {
      const result = await this.deps.repo.markRead(tx, actor.userId, id);
      if (result === "NOT_FOUND") throw Errors.notFound("Notification not found.");
      return { id, read: true as const };
    });
  }

  async markAllRead(actor: ActorContext): Promise<{ updated: number }> {
    return this.deps.runTx(async (tx) => ({ updated: await this.deps.repo.markAllRead(tx, actor.userId) }));
  }
}
