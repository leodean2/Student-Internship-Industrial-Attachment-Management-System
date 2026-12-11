import type { ReportingScheduleConfig } from "@prisma/client";
import type { ActorContext } from "../auth/actor-context";
import { hasRole } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import type { TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import { REPORTING_SCHEDULE_ID, type ReportingScheduleRepository } from "./reporting-schedule.repository";
import type { UpdateInput } from "./reporting-schedule.validation";

export interface ReportingScheduleServiceDeps {
  repo: ReportingScheduleRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
}

const NOT_CONFIGURED = "The reporting schedule is not configured.";

export class ReportingScheduleService {
  constructor(private readonly deps: ReportingScheduleServiceDeps) {}

  async get(actor: ActorContext): Promise<ReportingScheduleConfig> {
    this.assertAdmin(actor);
    return this.deps.runTx(async (tx) => {
      const row = await this.deps.repo.find(tx);
      if (!row) throw Errors.notFound(NOT_CONFIGURED);
      return row;
    });
  }

  async updateOffset(actor: ActorContext, input: UpdateInput): Promise<ReportingScheduleConfig> {
    this.assertAdmin(actor);
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const current = await repo.lock(tx);
      if (!current) throw Errors.notFound(NOT_CONFIGURED);
      const next = input.submissionDeadlineOffsetDays;
      if (current.submissionDeadlineOffsetDays === next) return current;

      const updated = await repo.updateOffset(tx, { offsetDays: next, updatedByUserId: actor.userId });
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "REPORTING_SCHEDULE_UPDATED",
        targetType: "ReportingScheduleConfig",
        targetId: String(REPORTING_SCHEDULE_ID),
        metadata: { fromOffsetDays: current.submissionDeadlineOffsetDays, toOffsetDays: next },
      });
      return updated;
    });
  }

  private assertAdmin(actor: ActorContext): void {
    if (!hasRole(actor, "ADMIN")) throw Errors.forbidden();
  }
}
