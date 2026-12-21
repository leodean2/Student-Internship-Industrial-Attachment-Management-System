import type { Tx } from "../../infrastructure/transaction";
import type { ActorContext } from "../auth/actor-context";
import type { AuditRepository } from "./audit.repository";

/** Call from the service layer after authorization, inside the same transaction as the read (D55). */
export async function recordAdminRead(
  audit: Pick<AuditRepository, "record">,
  tx: Tx,
  actor: ActorContext,
  read: { action: string; targetType: string; targetId: string; metadata?: Record<string, unknown> },
): Promise<void> {
  await audit.record(tx, { actorUserId: actor.userId, ...read });
}
