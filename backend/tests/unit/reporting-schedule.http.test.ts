import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import type { ReportingScheduleService } from "../../src/modules/reporting-schedule/reporting-schedule.service";
import { buildTestApp, seededRepo } from "./helpers";

const ADMIN_ID = "00000000-0000-0000-0000-000000000023";

function build(service: Partial<ReportingScheduleService>) {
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
    reportingSchedule: service as ReportingScheduleService,
  });
  return { app, token: ctx.tokens.sign(ADMIN_ID), studentToken: ctx.tokens.sign("stu") };
}

describe("reporting schedule routes", () => {
  it("requires an ADMIN", async () => {
    const { app, studentToken } = build({});
    expect((await request(app).get("/api/v1/reporting-schedule")).status).toBe(401);
    expect(
      (await request(app).get("/api/v1/reporting-schedule").set("Authorization", `Bearer ${studentToken}`)).status,
    ).toBe(403);
  });

  it("validates update payloads and returns the updated singleton", async () => {
    const config = {
      id: 1,
      periodLengthDays: 7,
      submissionDeadlineOffsetDays: 5,
      updatedByUserId: ADMIN_ID,
      updatedAt: new Date(),
    };
    const { app, token } = build({ updateOffset: async () => config });

    const invalid = await request(app)
      .put("/api/v1/reporting-schedule")
      .set("Authorization", `Bearer ${token}`)
      .send({ submissionDeadlineOffsetDays: -1 });
    expect(invalid.status).toBe(400);

    const valid = await request(app)
      .put("/api/v1/reporting-schedule")
      .set("Authorization", `Bearer ${token}`)
      .send({ submissionDeadlineOffsetDays: 5 });
    expect(valid.status).toBe(200);
    expect(valid.body).toMatchObject({
      id: config.id,
      periodLengthDays: config.periodLengthDays,
      submissionDeadlineOffsetDays: config.submissionDeadlineOffsetDays,
      updatedByUserId: config.updatedByUserId,
      updatedAt: config.updatedAt.toISOString(),
    });
  });
});
