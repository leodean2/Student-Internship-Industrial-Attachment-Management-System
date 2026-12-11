import type { Organization, OrganizationStatus } from "@prisma/client";
import type { Tx, TxRunner } from "../../infrastructure/transaction";
import type { AuditRepository } from "../audit/audit.repository";
import type { ActorContext } from "../auth/actor-context";
import { hasRole } from "../auth/actor-context";
import { Errors } from "../../shared/errors";
import type { OrganizationListQuery, OrganizationRepository } from "./organization.repository";
import type { CreateInput, RejectInput, SuspendInput } from "./organization.validation";

export interface OrganizationServiceDeps {
  repo: OrganizationRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
}

export interface TransitionOutcome {
  organizationId: string;
  status: OrganizationStatus;
  at: Date | null;
}

const NOT_FOUND = "Organization not found.";
const CHANGED = "This organization was changed by someone else. Reload and try again.";

export class OrganizationService {
  constructor(private readonly deps: OrganizationServiceDeps) {}

  async create(actor: ActorContext, input: CreateInput): Promise<Organization> {
    this.assertAdmin(actor);
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const org = await repo.insert(tx, { name: input.name, proposedByUserId: actor.userId });
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "ORGANIZATION_PROPOSED",
        targetType: "Organization",
        targetId: org.id,
        metadata: { toStatus: "PROPOSED" },
      });
      return org;
    });
  }

  async get(actor: ActorContext, id: string): Promise<Organization> {
    this.assertAdmin(actor);
    return this.deps.runTx(async (tx) => {
      const org = await this.deps.repo.findById(tx, id);
      if (!org) throw Errors.notFound(NOT_FOUND);
      return org;
    });
  }

  async list(actor: ActorContext, query: OrganizationListQuery): Promise<Organization[]> {
    this.assertAdmin(actor);
    return this.deps.runTx((tx) => this.deps.repo.list(tx, query));
  }

  async approve(actor: ActorContext, id: string): Promise<TransitionOutcome> {
    this.assertAdmin(actor);
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const org = await this.lockOrThrow(tx, id);
      this.requireStatus(org, "PROPOSED", "approve");
      const at = await repo.approve(tx, { id, adminId: actor.userId });
      if (!at) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "ORGANIZATION_APPROVED",
        targetType: "Organization",
        targetId: id,
        metadata: { fromStatus: "PROPOSED", toStatus: "APPROVED" },
      });
      return { organizationId: id, status: "APPROVED", at };
    });
  }

  async reject(actor: ActorContext, id: string, input: RejectInput): Promise<TransitionOutcome> {
    this.assertAdmin(actor);
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const org = await this.lockOrThrow(tx, id);
      this.requireStatus(org, "PROPOSED", "reject");
      const at = await repo.reject(tx, { id, adminId: actor.userId, reason: input.reason });
      if (!at) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "ORGANIZATION_REJECTED",
        targetType: "Organization",
        targetId: id,
        metadata: { fromStatus: "PROPOSED", toStatus: "REJECTED" },
      });
      return { organizationId: id, status: "REJECTED", at };
    });
  }

  async activate(actor: ActorContext, id: string): Promise<TransitionOutcome> {
    this.assertAdmin(actor);
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const org = await this.lockOrThrow(tx, id);
      this.requireStatus(org, "APPROVED", "activate");
      if (!org.approvedByUserId || !org.approvedAt) {
        throw Errors.conflict("This organization has no valid approval record.");
      }
      if (!(await repo.activate(tx, { id }))) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "ORGANIZATION_ACTIVATED",
        targetType: "Organization",
        targetId: id,
        metadata: { fromStatus: "APPROVED", toStatus: "ACTIVE" },
      });
      return { organizationId: id, status: "ACTIVE", at: null };
    });
  }

  async suspend(actor: ActorContext, id: string, input: SuspendInput): Promise<TransitionOutcome> {
    this.assertAdmin(actor);
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const org = await this.lockOrThrow(tx, id);
      this.requireStatus(org, "ACTIVE", "suspend");
      const at = await repo.suspend(tx, { id, adminId: actor.userId, reason: input.reason });
      if (!at) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "ORGANIZATION_SUSPENDED",
        targetType: "Organization",
        targetId: id,
        metadata: { fromStatus: "ACTIVE", toStatus: "SUSPENDED" },
      });
      return { organizationId: id, status: "SUSPENDED", at };
    });
  }

  async reinstate(actor: ActorContext, id: string): Promise<TransitionOutcome> {
    this.assertAdmin(actor);
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const org = await this.lockOrThrow(tx, id);
      this.requireStatus(org, "SUSPENDED", "reinstate");
      const at = await repo.reinstate(tx, { id });
      if (!at) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "ORGANIZATION_REINSTATED",
        targetType: "Organization",
        targetId: id,
        metadata: { fromStatus: "SUSPENDED", toStatus: "ACTIVE" },
      });
      return { organizationId: id, status: "ACTIVE", at };
    });
  }

  private async lockOrThrow(tx: Tx, id: string): Promise<Organization> {
    const org = await this.deps.repo.lockById(tx, id);
    if (!org) throw Errors.notFound(NOT_FOUND);
    return org;
  }

  private requireStatus(org: Organization, expected: OrganizationStatus, verb: string): void {
    if (org.status !== expected) {
      throw Errors.conflict(`Cannot ${verb} an organization that is ${org.status}.`);
    }
  }

  private assertAdmin(actor: ActorContext): void {
    if (!hasRole(actor, "ADMIN")) throw Errors.forbidden();
  }
}
