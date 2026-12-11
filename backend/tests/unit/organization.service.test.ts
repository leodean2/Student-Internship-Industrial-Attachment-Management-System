import { describe, expect, it } from "vitest";
import type { Organization } from "@prisma/client";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { OrganizationService } from "../../src/modules/organization/organization.service";
import type { OrganizationRepository } from "../../src/modules/organization/organization.repository";
import type { AuditRepository } from "../../src/modules/audit/audit.repository";
import { AppError } from "../../src/shared/errors";

const ADMIN_ID = "00000000-0000-0000-0000-000000000002";
const ORG_ID = "00000000-0000-0000-0000-000000000010";
const at = new Date("2026-11-14T10:00:00.000Z");

function makeActor(roles: string[] = ["ADMIN"]): ActorContext {
  return {
    userId: ADMIN_ID,
    status: "ACTIVE",
    roles: new Set(roles),
    profileIds: { organizationSupervisor: [] },
  } as ActorContext;
}

function buildService(initialStatus: Organization["status"] = "PROPOSED") {
  const org = {
    id: ORG_ID,
    name: "Example Organization",
    status: initialStatus,
    approvedByUserId: initialStatus === "APPROVED" ? ADMIN_ID : null,
    approvedAt: initialStatus === "APPROVED" ? at : null,
  } as Organization;
  const events: { action: string; metadata?: Record<string, unknown> }[] = [];
  const persistedReasons: string[] = [];
  const tx = {} as Tx;
  const runTx: TxRunner = (fn) => fn(tx);
  const repo: OrganizationRepository = {
    findById: async () => org,
    lockById: async () => org,
    list: async () => [org],
    insert: async (_tx, input) => ({ ...org, name: input.name } as Organization),
    approve: async () => {
      org.status = "APPROVED";
      org.approvedByUserId = ADMIN_ID;
      org.approvedAt = at;
      return at;
    },
    reject: async (_tx, input) => {
      persistedReasons.push(input.reason);
      org.status = "REJECTED";
      return at;
    },
    activate: async () => {
      org.status = "ACTIVE";
      return true;
    },
    suspend: async () => {
      org.status = "SUSPENDED";
      return at;
    },
    reinstate: async () => {
      org.status = "ACTIVE";
      return at;
    },
  };
  const audit: AuditRepository = {
    record: async (_tx, event) => {
      events.push({ action: event.action, metadata: event.metadata });
    },
  };
  return { service: new OrganizationService({ repo, audit, runTx }), org, events, persistedReasons };
}

async function rejection(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    return error as AppError;
  }
  throw new Error("expected promise to reject");
}

describe("OrganizationService", () => {
  it("denies non-admin users before opening a transaction", async () => {
    let transactions = 0;
    const guarded = new OrganizationService({
      repo: {
        findById: async () => null,
        lockById: async () => null,
        list: async () => [],
        insert: async () => ({} as Organization),
        approve: async () => null,
        reject: async () => null,
        activate: async () => false,
        suspend: async () => null,
        reinstate: async () => null,
      },
      audit: { record: async () => undefined },
      runTx: async (fn) => {
        transactions += 1;
        return fn({} as Tx);
      },
    });

    expect(await rejection(guarded.list(makeActor(["STUDENT"]), { limit: 50 }))).toMatchObject({ status: 403 });
    expect(transactions).toBe(0);
  });

  it("records approval and subsequent lifecycle transitions in the transaction", async () => {
    const { service, events } = buildService();

    await service.approve(makeActor(), ORG_ID);
    await service.activate(makeActor(), ORG_ID);
    await service.suspend(makeActor(), ORG_ID, { reason: "Compliance review required" });
    await service.reinstate(makeActor(), ORG_ID);

    expect(events.map((event) => event.action)).toEqual([
      "ORGANIZATION_APPROVED",
      "ORGANIZATION_ACTIVATED",
      "ORGANIZATION_SUSPENDED",
      "ORGANIZATION_REINSTATED",
    ]);
    expect(JSON.stringify(events)).not.toContain("Compliance review required");
  });

  it("rejects an invalid transition without recording an audit event", async () => {
    const { service, events } = buildService("ACTIVE");
    const error = await rejection(service.approve(makeActor(), ORG_ID));

    expect(error.status).toBe(409);
    expect(events).toHaveLength(0);
  });

  it("persists rejection reasons but excludes free-text reasons from audit metadata", async () => {
    const { service, events, persistedReasons } = buildService();
    await service.reject(makeActor(), ORG_ID, { reason: "Required compliance evidence missing" });
    expect(persistedReasons).toEqual(["Required compliance evidence missing"]);
    expect(JSON.stringify(events)).not.toContain("Required compliance evidence missing");
  });
});
