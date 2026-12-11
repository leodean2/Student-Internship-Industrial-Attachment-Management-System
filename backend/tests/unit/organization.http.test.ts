import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import type { Organization } from "@prisma/client";
import type { OrganizationService } from "../../src/modules/organization/organization.service";
import { buildTestApp, seededRepo } from "./helpers";

const ADMIN_ID = "00000000-0000-0000-0000-000000000002";

function build(service: Partial<OrganizationService>) {
  const authRepo = seededRepo();
  authRepo.put({ id: ADMIN_ID, roles: ["ADMIN"], adminProfileId: "admin-profile" });
  const ctx = buildTestApp(authRepo);
  const app = createApp({
    logger: ctx.logger,
    corsOrigins: ["https://app.example.com"],
    tokens: ctx.tokens,
    actors: ctx.actors,
    sessions: ctx.sessions,
    cookie: ctx.cookie,
    organizations: service as OrganizationService,
  });
  return { app, token: ctx.tokens.sign(ADMIN_ID), studentToken: ctx.tokens.sign("stu") };
}

describe("organization routes", () => {
  it("requires an authenticated ADMIN", async () => {
    const { app, studentToken } = build({});
    const id = randomUUID();

    expect((await request(app).get(`/api/v1/admin/organizations/${id}`)).status).toBe(401);
    expect(
      (
        await request(app)
          .get(`/api/v1/admin/organizations/${id}`)
          .set("Authorization", `Bearer ${studentToken}`)
      ).status,
    ).toBe(403);
  });

  it("validates create payloads and returns created organizations", async () => {
    const now = new Date();
    const created = {
      id: randomUUID(),
      name: "Example Organization",
      status: "PROPOSED",
      proposedByUserId: ADMIN_ID,
      approvedByUserId: null,
      approvedAt: null,
      rejectedByUserId: null,
      rejectedAt: null,
      rejectionReason: null,
      suspendedByUserId: null,
      suspendedAt: null,
      suspensionReason: null,
      reinstatedAt: null,
      createdAt: now,
      updatedAt: now,
    } satisfies Organization;
    const { app, token } = build({ create: async () => created });

    const invalid = await request(app)
      .post("/api/v1/admin/organizations")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: " " });
    expect(invalid.status).toBe(400);

    const response = await request(app)
      .post("/api/v1/admin/organizations")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: "Example Organization" });
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ id: created.id, name: created.name, status: created.status });
  });
});
