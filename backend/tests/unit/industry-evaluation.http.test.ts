import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import type { IndustryEvaluationService } from "../../src/modules/industry-evaluation/industry-evaluation.service";
import { buildTestApp, seededRepo } from "./helpers";

const ORG_USER_ID = "00000000-0000-4000-8000-000000000041";
const UNI_USER_ID = "00000000-0000-4000-8000-000000000042";
const ORG_PROFILE_ID = "00000000-0000-4000-8000-000000000043";
const UNI_PROFILE_ID = "00000000-0000-4000-8000-000000000044";
const ATTACHMENT_ID = "00000000-0000-4000-8000-000000000045";

function build(service: Partial<IndustryEvaluationService>) {
  const authRepo = seededRepo();
  authRepo.put({
    id: ORG_USER_ID,
    roles: ["ORGANIZATION_SUPERVISOR"],
    organizationSupervisorProfiles: [{ id: ORG_PROFILE_ID, organizationId: "org-1" }],
  });
  authRepo.put({
    id: UNI_USER_ID,
    roles: ["UNIVERSITY_SUPERVISOR"],
    universitySupervisorProfileId: UNI_PROFILE_ID,
  });
  const ctx = buildTestApp(authRepo);
  const app = createApp({
    logger: ctx.logger,
    corsOrigins: ["https://app.example.com"],
    tokens: ctx.tokens,
    actors: ctx.actors,
    sessions: ctx.sessions,
    cookie: ctx.cookie,
    industryEvaluations: service as IndustryEvaluationService,
  });
  return {
    app,
    orgToken: ctx.tokens.sign(ORG_USER_ID),
    uniToken: ctx.tokens.sign(UNI_USER_ID),
    studentToken: ctx.tokens.sign("stu"),
  };
}

const view = {
  id: "00000000-0000-4000-8000-000000000046",
  attachmentId: ATTACHMENT_ID,
  submittedByUserId: ORG_USER_ID,
  isLocked: false,
  lockedAt: null,
  createdAt: new Date("2026-12-11T00:00:00.000Z"),
  updatedAt: new Date("2026-12-11T00:00:00.000Z"),
  ratings: [],
  versions: [],
};

describe("industry evaluation routes", () => {
  it("authenticates and enforces supervisor roles for both routes", async () => {
    const { app, orgToken, uniToken, studentToken } = build({
      saveForOrganizationSupervisor: async () => view,
      getForOrganizationSupervisor: async () => view,
      getForUniversitySupervisor: async () => view,
    });

    expect((await request(app).get(`/api/v1/organization-supervisor/industry-evaluations/${ATTACHMENT_ID}`)).status)
      .toBe(401);
    expect((await request(app)
      .get(`/api/v1/organization-supervisor/industry-evaluations/${ATTACHMENT_ID}`)
      .set("Authorization", `Bearer ${studentToken}`)).status).toBe(403);
    expect((await request(app)
      .get(`/api/v1/university/industry-evaluations/${ATTACHMENT_ID}`)
      .set("Authorization", `Bearer ${orgToken}`)).status).toBe(403);

    const saved = await request(app)
      .put(`/api/v1/organization-supervisor/industry-evaluations/${ATTACHMENT_ID}`)
      .set("Authorization", `Bearer ${orgToken}`)
      .send({
        ratings: [{ criterionId: "00000000-0000-4000-8000-000000000047", rating: 90 }],
      });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);

    const read = await request(app)
      .get(`/api/v1/university/industry-evaluations/${ATTACHMENT_ID}`)
      .set("Authorization", `Bearer ${uniToken}`);
    expect(read.status).toBe(200);
  });

  it("rejects malformed attachment ids and invalid rating payloads", async () => {
    const { app, orgToken } = build({
      saveForOrganizationSupervisor: async () => view,
      getForOrganizationSupervisor: async () => view,
      getForUniversitySupervisor: async () => view,
    });
    const malformedId = await request(app)
      .get("/api/v1/organization-supervisor/industry-evaluations/not-a-uuid")
      .set("Authorization", `Bearer ${orgToken}`);
    expect(malformedId.status).toBe(400);

    const invalidRating = await request(app)
      .put(`/api/v1/organization-supervisor/industry-evaluations/${ATTACHMENT_ID}`)
      .set("Authorization", `Bearer ${orgToken}`)
      .send({ ratings: [{ criterionId: "not-a-uuid", rating: 101 }] });
    expect(invalidRating.status).toBe(400);
  });
});
