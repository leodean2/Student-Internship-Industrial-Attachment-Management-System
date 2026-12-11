import { randomUUID } from "node:crypto";
import { Prisma, type EvaluationCriterion } from "@prisma/client";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import type { EvaluationCriteriaService } from "../../src/modules/evaluation-criterion/evaluation-criteria.service";
import { buildTestApp, seededRepo } from "./helpers";

const ADMIN_ID = "00000000-0000-0000-0000-000000000022";

function build(service: Partial<EvaluationCriteriaService>) {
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
    evaluationCriteria: service as EvaluationCriteriaService,
  });
  return { app, token: ctx.tokens.sign(ADMIN_ID), studentToken: ctx.tokens.sign("stu") };
}

describe("evaluation criteria routes", () => {
  it("requires an ADMIN and validates the type path", async () => {
    const { app, token, studentToken } = build({});
    expect((await request(app).get("/api/v1/evaluation-criteria/sets/INDUSTRY")).status).toBe(401);
    expect(
      (await request(app).get("/api/v1/evaluation-criteria/sets/INDUSTRY").set("Authorization", `Bearer ${studentToken}`))
        .status,
    ).toBe(403);
    expect(
      (await request(app).get("/api/v1/evaluation-criteria/sets/OTHER").set("Authorization", `Bearer ${token}`)).status,
    ).toBe(400);
  });

  it("validates and replaces an active set", async () => {
    const criterion = {
      id: randomUUID(),
      code: "IND_A",
      evaluationType: "INDUSTRY",
      name: "Criterion A",
      weight: new Prisma.Decimal("100.00"),
      isActive: true,
      sortOrder: 0,
      createdByUserId: ADMIN_ID,
      createdAt: new Date(),
    } satisfies EvaluationCriterion;
    const { app, token } = build({
      replaceActiveSet: async () => [criterion],
    });

    const invalid = await request(app)
      .put("/api/v1/evaluation-criteria/sets/INDUSTRY")
      .set("Authorization", `Bearer ${token}`)
      .send({ criteria: [{ code: "IND_A", name: "Criterion A", weight: "99" }] });
    expect(invalid.status).toBe(400);

    const valid = await request(app)
      .put("/api/v1/evaluation-criteria/sets/INDUSTRY")
      .set("Authorization", `Bearer ${token}`)
      .send({ criteria: [{ code: "IND_A", name: "Criterion A", weight: "100" }] });
    expect(valid.status).toBe(200);
    expect(valid.body.criteria).toHaveLength(1);
  });
});
