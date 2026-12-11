import { Prisma, type DocumentTypeConfig } from "@prisma/client";
import type { ActorContext } from "../auth/actor-context";
import { hasRole } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import type { Tx, TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import type { DocumentTypeRepository } from "./document-type.repository";
import type { CreateInput, ListQuery, UpdateInput } from "./document-type.validation";

export interface DocumentTypeServiceDeps {
  repo: DocumentTypeRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
}

const NOT_FOUND = "Document type not found.";
const CHANGED = "This document type was changed by someone else. Reload and try again.";
const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

export class DocumentTypeService {
  constructor(private readonly deps: DocumentTypeServiceDeps) {}

  async list(actor: ActorContext, query: ListQuery): Promise<DocumentTypeConfig[]> {
    this.assertAdmin(actor);
    return this.deps.runTx((tx) => this.deps.repo.list(tx, query));
  }

  async get(actor: ActorContext, id: string): Promise<DocumentTypeConfig> {
    this.assertAdmin(actor);
    return this.deps.runTx((tx) => this.load(tx, id));
  }

  async create(actor: ActorContext, input: CreateInput): Promise<DocumentTypeConfig> {
    this.assertAdmin(actor);
    const { repo, audit, runTx } = this.deps;
    try {
      return await runTx(async (tx) => {
        const created = await repo.insert(tx, { ...input, createdByUserId: actor.userId });
        await audit.record(tx, {
          actorUserId: actor.userId,
          action: "DOCUMENT_TYPE_CREATED",
          targetType: "DocumentTypeConfig",
          targetId: created.id,
          metadata: { category: created.category, code: created.code, isRequired: created.isRequired },
        });
        return created;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw Errors.conflict("A document type with this code already exists in this category.");
      }
      throw error;
    }
  }

  async update(actor: ActorContext, id: string, input: UpdateInput): Promise<DocumentTypeConfig> {
    this.assertAdmin(actor);
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const current = await this.load(tx, id);
      const data: { name?: string; isRequired?: boolean } = {};
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (input.name !== undefined && input.name !== current.name) {
        data.name = input.name;
        changes.name = { from: current.name, to: input.name };
      }
      if (input.isRequired !== undefined && input.isRequired !== current.isRequired) {
        data.isRequired = input.isRequired;
        changes.isRequired = { from: current.isRequired, to: input.isRequired };
      }
      if (Object.keys(changes).length === 0) return current;

      if (!(await repo.update(tx, id, data))) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "DOCUMENT_TYPE_UPDATED",
        targetType: "DocumentTypeConfig",
        targetId: id,
        metadata: { category: current.category, code: current.code, changes },
      });
      return this.load(tx, id);
    });
  }

  deactivate(actor: ActorContext, id: string): Promise<DocumentTypeConfig> {
    return this.setActive(actor, id, false);
  }

  reactivate(actor: ActorContext, id: string): Promise<DocumentTypeConfig> {
    return this.setActive(actor, id, true);
  }

  private async setActive(actor: ActorContext, id: string, active: boolean): Promise<DocumentTypeConfig> {
    this.assertAdmin(actor);
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const current = await this.load(tx, id);
      if (current.isActive === active) {
        throw Errors.conflict(`This document type is already ${active ? "active" : "inactive"}.`);
      }
      if (!(await repo.setActive(tx, id, active))) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: active ? "DOCUMENT_TYPE_REACTIVATED" : "DOCUMENT_TYPE_DEACTIVATED",
        targetType: "DocumentTypeConfig",
        targetId: id,
        metadata: { category: current.category, code: current.code },
      });
      return this.load(tx, id);
    });
  }

  private async load(tx: Tx, id: string): Promise<DocumentTypeConfig> {
    const row = await this.deps.repo.findById(tx, id);
    if (!row) throw Errors.notFound(NOT_FOUND);
    return row;
  }

  private assertAdmin(actor: ActorContext): void {
    if (!hasRole(actor, "ADMIN")) throw Errors.forbidden();
  }
}
