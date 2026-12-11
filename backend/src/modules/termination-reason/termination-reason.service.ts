import { Prisma, type TerminationReasonCategory } from "@prisma/client";
import type { ActorContext } from "../auth/actor-context";
import { hasRole } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import type { Tx, TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import type { TerminationReasonRepository } from "./termination-reason.repository";
import type { CreateInput, ListQuery, UpdateInput } from "./termination-reason.validation";

export interface TerminationReasonServiceDeps {
  repo: TerminationReasonRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
}

const NOT_FOUND = "Termination reason not found.";
const CHANGED = "This termination reason was changed by someone else. Reload and try again.";
const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

export class TerminationReasonService {
  constructor(private readonly deps: TerminationReasonServiceDeps) {}

  async list(actor: ActorContext, query: ListQuery): Promise<TerminationReasonCategory[]> {
    this.assertAdmin(actor);
    return this.deps.runTx((tx) => this.deps.repo.list(tx, query));
  }

  async get(actor: ActorContext, id: string): Promise<TerminationReasonCategory> {
    this.assertAdmin(actor);
    return this.deps.runTx((tx) => this.load(tx, id));
  }

  async create(actor: ActorContext, input: CreateInput): Promise<TerminationReasonCategory> {
    this.assertAdmin(actor);
    const { repo, audit, runTx } = this.deps;
    try {
      return await runTx(async (tx) => {
        const created = await repo.insert(tx, { ...input, createdByUserId: actor.userId });
        await audit.record(tx, {
          actorUserId: actor.userId,
          action: "TERMINATION_REASON_CREATED",
          targetType: "TerminationReasonCategory",
          targetId: created.id,
          metadata: { code: created.code },
        });
        return created;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw Errors.conflict("A termination reason with this code already exists.");
      throw error;
    }
  }

  async update(actor: ActorContext, id: string, input: UpdateInput): Promise<TerminationReasonCategory> {
    this.assertAdmin(actor);
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      let current = await this.load(tx, id);
      if (
        input.requiresAdminClearanceForReapplication !== undefined &&
        input.requiresAdminClearanceForReapplication !== current.requiresAdminClearanceForReapplication
      ) {
        const locked = await repo.lockById(tx, id);
        if (!locked) throw Errors.notFound(NOT_FOUND);
        current = locked;
        if (
          input.requiresAdminClearanceForReapplication !== current.requiresAdminClearanceForReapplication &&
          (await repo.hasTerminationRecords(tx, id))
        ) {
          throw Errors.conflict("The reapplication-clearance setting cannot change after this reason has been used.");
        }
      }

      const data: { name?: string; requiresAdminClearanceForReapplication?: boolean } = {};
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (input.name !== undefined && input.name !== current.name) {
        data.name = input.name;
        changes.name = { from: current.name, to: input.name };
      }
      const flag = input.requiresAdminClearanceForReapplication;
      if (flag !== undefined && flag !== current.requiresAdminClearanceForReapplication) {
        data.requiresAdminClearanceForReapplication = flag;
        changes.requiresAdminClearanceForReapplication = {
          from: current.requiresAdminClearanceForReapplication,
          to: flag,
        };
      }
      if (Object.keys(changes).length === 0) return current;

      if (!(await repo.update(tx, id, data))) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "TERMINATION_REASON_UPDATED",
        targetType: "TerminationReasonCategory",
        targetId: id,
        metadata: { code: current.code, changes },
      });
      return this.load(tx, id);
    });
  }

  deactivate(actor: ActorContext, id: string): Promise<TerminationReasonCategory> {
    return this.setActive(actor, id, false);
  }

  reactivate(actor: ActorContext, id: string): Promise<TerminationReasonCategory> {
    return this.setActive(actor, id, true);
  }

  private async setActive(actor: ActorContext, id: string, active: boolean): Promise<TerminationReasonCategory> {
    this.assertAdmin(actor);
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const current = await this.load(tx, id);
      if (current.isActive === active) {
        throw Errors.conflict(`This termination reason is already ${active ? "active" : "inactive"}.`);
      }
      if (!(await repo.setActive(tx, id, active))) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: active ? "TERMINATION_REASON_REACTIVATED" : "TERMINATION_REASON_DEACTIVATED",
        targetType: "TerminationReasonCategory",
        targetId: id,
        metadata: { code: current.code },
      });
      return this.load(tx, id);
    });
  }

  private async load(tx: Tx, id: string): Promise<TerminationReasonCategory> {
    const row = await this.deps.repo.findById(tx, id);
    if (!row) throw Errors.notFound(NOT_FOUND);
    return row;
  }

  private assertAdmin(actor: ActorContext): void {
    if (!hasRole(actor, "ADMIN")) throw Errors.forbidden();
  }
}
