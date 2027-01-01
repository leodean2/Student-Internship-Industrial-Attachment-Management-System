import type { ActorContext } from "../auth/actor-context";
import { hasRole } from "../auth/actor-context";
import type { TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import type {
  SupervisorAttachmentFilter,
  SupervisorAttachmentKind,
  SupervisorAttachmentRecord,
  SupervisorAttachmentRepository,
} from "./supervisor-attachment.repository";

export interface SupervisorAttachmentServiceDeps {
  repo: SupervisorAttachmentRepository;
  runTx: TxRunner;
}

export function toSupervisorAttachmentView(record: SupervisorAttachmentRecord) {
  return {
    id: record.id,
    status: record.status,
    outcome: record.outcome,
    startDate: record.startDate,
    endDate: record.endDate,
    reportingPeriodLengthDays: record.reportingPeriodLengthDays,
    organizationName: record.organization.name,
    student: {
      name: record.student.user.name,
      registrationNumber: record.student.registrationNumber,
      course: record.student.course,
      yearOfStudy: record.student.yearOfStudy,
    },
    universitySupervisorName: record.universitySupervisor?.user.name ?? null,
    organizationSupervisorName: record.organizationSupervisor.user.name,
  };
}
export type SupervisorAttachmentView = ReturnType<typeof toSupervisorAttachmentView>;

const NOT_FOUND = "Attachment not found.";

export class SupervisorAttachmentService {
  constructor(private readonly deps: SupervisorAttachmentServiceDeps) {}

  async listMine(
    actor: ActorContext,
    filter: SupervisorAttachmentFilter,
    kind: SupervisorAttachmentKind = "university",
  ): Promise<SupervisorAttachmentView[]> {
    const scope = this.scopeOf(actor, kind);
    return this.deps.runTx(async (tx) =>
      (await this.deps.repo.listAssigned(tx, { ...scope, filter })).map(
        toSupervisorAttachmentView,
      ),
    );
  }

  async getMine(
    actor: ActorContext,
    id: string,
    kind: SupervisorAttachmentKind = "university",
  ): Promise<SupervisorAttachmentView> {
    const scope = this.scopeOf(actor, kind);
    return this.deps.runTx(async (tx) => {
      const attachment = await this.deps.repo.findAssigned(tx, { ...scope, id });
      if (!attachment) throw Errors.notFound(NOT_FOUND);
      return toSupervisorAttachmentView(attachment);
    });
  }

  private scopeOf(actor: ActorContext, kind: SupervisorAttachmentKind) {
    if (kind === "university") {
      const profileId = actor.profileIds.universitySupervisor;
      if (!hasRole(actor, "UNIVERSITY_SUPERVISOR") || !profileId) throw Errors.forbidden();
      return {
        kind,
        supervisorProfileIds: [profileId],
        studentProfileId: actor.profileIds.student,
      };
    }

    const profileIds = actor.profileIds.organizationSupervisor.map((profile) => profile.profileId);
    if (!hasRole(actor, "ORGANIZATION_SUPERVISOR") || profileIds.length === 0) throw Errors.forbidden();
    return {
      kind,
      supervisorProfileIds: profileIds,
      studentProfileId: actor.profileIds.student,
    };
  }
}
