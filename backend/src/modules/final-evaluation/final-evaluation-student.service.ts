import { hasRole, type ActorContext } from "../auth/actor-context";
import type { TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import type { FinalEvaluationResultsRepository } from "./final-evaluation-results.repository";
import { toResultView, type ResultView } from "./final-evaluation-results.view";

export interface FinalEvaluationStudentServiceDeps {
  repo: Pick<FinalEvaluationResultsRepository, "findFinalizedForStudent">;
  runTx: TxRunner;
}

export class FinalEvaluationStudentService {
  constructor(private readonly deps: FinalEvaluationStudentServiceDeps) {}

  async get(actor: ActorContext, attachmentId: string): Promise<ResultView> {
    const studentId = actor.profileIds.student;
    if (!hasRole(actor, "STUDENT") || !studentId) throw Errors.forbidden();
    return this.deps.runTx(async (tx) => {
      const record = await this.deps.repo.findFinalizedForStudent(tx, studentId, attachmentId);
      if (!record) throw Errors.notFound("Evaluation not found.");
      return toResultView(record);
    });
  }
}
