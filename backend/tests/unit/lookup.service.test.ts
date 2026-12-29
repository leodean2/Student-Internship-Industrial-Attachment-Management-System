import { describe, expect, it, vi } from "vitest";
import { LookupService } from "../../src/modules/lookup/lookup.service";

const actorWith = (...roles: string[]) =>
  ({ userId: "u1", status: "ACTIVE", roles: new Set(roles), profileIds: { organizationSupervisor: [] } }) as any;

function setup() {
  const repo = {
    activeOrganizations: vi.fn(async () => [{ id: "o1", name: "Org" }]),
    activeTerminationReasons: vi.fn(async () => [{ id: "r1", code: "C", name: "Reason" }]),
    industryCriteria: vi.fn(async () => []),
    universitySupervisors: vi.fn(async () => []),
    organizationSupervisors: vi.fn(async () => []),
    students: vi.fn(async () => []),
  };
  return { repo, service: new LookupService({ repo: repo as any, runTx: ((fn: any) => fn({})) as any }) };
}

describe("LookupService", () => {
  it("lets students and admins read organizations but nobody else", async () => {
    const { repo, service } = setup();
    await expect(service.availableOrganizations(actorWith("STUDENT"))).resolves.toEqual({ items: [{ id: "o1", name: "Org" }] });
    await expect(service.availableOrganizations(actorWith("ADMIN"))).resolves.toBeDefined();
    expect(() => service.availableOrganizations(actorWith("ORGANIZATION_SUPERVISOR"))).toThrow();
    expect(repo.activeOrganizations).toHaveBeenCalledTimes(2);
  });

  it("lets every participant role read termination reasons but not an unrelated user", async () => {
    const { service } = setup();
    for (const role of ["STUDENT", "ORGANIZATION_SUPERVISOR", "UNIVERSITY_SUPERVISOR", "ADMIN"]) {
      await expect(service.terminationReasons(actorWith(role))).resolves.toBeDefined();
    }
    expect(() => service.terminationReasons(actorWith())).toThrow();
  });

  it("limits industry criteria to organization supervisors", async () => {
    const { service } = setup();
    await expect(service.industryCriteria(actorWith("ORGANIZATION_SUPERVISOR"))).resolves.toEqual({ items: [] });
    expect(() => service.industryCriteria(actorWith("UNIVERSITY_SUPERVISOR"))).toThrow();
  });

  it("limits the directories to admins and passes the query through", async () => {
    const { repo, service } = setup();
    await service.students(actorWith("ADMIN"), { search: "ann", limit: 21, cursor: undefined });
    expect(repo.students).toHaveBeenCalledWith({}, { search: "ann", limit: 21, cursor: undefined });
    await service.universitySupervisors(actorWith("ADMIN"), { limit: 51 });
    await service.organizationSupervisors(actorWith("ADMIN"), "o1");
    for (const call of [
      () => service.students(actorWith("STUDENT"), { limit: 1 }),
      () => service.universitySupervisors(actorWith("UNIVERSITY_SUPERVISOR"), { limit: 1 }),
      () => service.organizationSupervisors(actorWith("ORGANIZATION_SUPERVISOR"), "o1"),
    ]) {
      expect(call).toThrow();
    }
  });
});
