import type { TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import { hasRole, type ActorContext } from "../auth/actor-context";
import type { LookupRepository } from "./lookup.repository";
import type { DirectoryQuery } from "./lookup.validation";

type RoleName = Parameters<typeof hasRole>[1];

export interface LookupServiceDeps {
  repo: LookupRepository;
  runTx: TxRunner;
}

export class LookupService {
  constructor(private readonly deps: LookupServiceDeps) {}

  availableOrganizations(actor: ActorContext) {
    this.require(actor, "STUDENT", "ADMIN");
    return this.deps.runTx(async (tx) => ({ items: await this.deps.repo.activeOrganizations(tx) }));
  }

  terminationReasons(actor: ActorContext) {
    this.require(actor, "STUDENT", "ORGANIZATION_SUPERVISOR", "UNIVERSITY_SUPERVISOR", "ADMIN");
    return this.deps.runTx(async (tx) => ({ items: await this.deps.repo.activeTerminationReasons(tx) }));
  }

  industryCriteria(actor: ActorContext) {
    this.require(actor, "ORGANIZATION_SUPERVISOR");
    return this.deps.runTx(async (tx) => ({ items: await this.deps.repo.industryCriteria(tx) }));
  }

  universitySupervisors(actor: ActorContext, query: DirectoryQuery) {
    this.require(actor, "ADMIN");
    return this.deps.runTx((tx) => this.deps.repo.universitySupervisors(tx, query));
  }

  organizationSupervisors(actor: ActorContext, organizationId: string) {
    this.require(actor, "ADMIN");
    return this.deps.runTx(async (tx) => ({ items: await this.deps.repo.organizationSupervisors(tx, organizationId) }));
  }

  students(actor: ActorContext, query: DirectoryQuery) {
    this.require(actor, "ADMIN");
    return this.deps.runTx((tx) => this.deps.repo.students(tx, query));
  }

  private require(actor: ActorContext, ...roles: RoleName[]): void {
    if (!roles.some((role) => hasRole(actor, role))) throw Errors.forbidden();
  }
}
