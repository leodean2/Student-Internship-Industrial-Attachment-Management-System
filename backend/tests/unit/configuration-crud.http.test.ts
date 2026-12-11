import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import type { DocumentTypeService } from "../../src/modules/document-type/document-type.service";
import type { TerminationReasonService } from "../../src/modules/termination-reason/termination-reason.service";
import { buildTestApp, seededRepo } from "./helpers";

const ADMIN_ID = "00000000-0000-0000-0000-000000000033";

function build(input: {
  terminationReasons?: Partial<TerminationReasonService>;
  documentTypes?: Partial<DocumentTypeService>;
}) {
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
    terminationReasons: input.terminationReasons as TerminationReasonService | undefined,
    documentTypes: input.documentTypes as DocumentTypeService | undefined,
  });
  return { app, token: ctx.tokens.sign(ADMIN_ID), studentToken: ctx.tokens.sign("stu") };
}

describe("termination reason routes", () => {
  it("requires an admin and validates create bodies", async () => {
    const { app, token, studentToken } = build({ terminationReasons: { list: async () => [] } });
    expect((await request(app).get("/api/v1/termination-reasons")).status).toBe(401);
    expect(
      (await request(app).get("/api/v1/termination-reasons").set("Authorization", `Bearer ${studentToken}`)).status,
    ).toBe(403);

    const invalid = await request(app)
      .post("/api/v1/termination-reasons")
      .set("Authorization", `Bearer ${token}`)
      .send({ code: "bad", name: "Reason" });
    expect(invalid.status).toBe(400);

    const valid = await request(app)
      .get("/api/v1/termination-reasons")
      .set("Authorization", `Bearer ${token}`);
    expect(valid.status).toBe(200);
    expect(valid.body).toEqual({ items: [], nextCursor: null });
  });
});

describe("document type routes", () => {
  it("requires an admin and validates create bodies", async () => {
    const { app, token, studentToken } = build({ documentTypes: { list: async () => [] } });
    expect((await request(app).get("/api/v1/document-types")).status).toBe(401);
    expect(
      (await request(app).get("/api/v1/document-types").set("Authorization", `Bearer ${studentToken}`)).status,
    ).toBe(403);

    const invalid = await request(app)
      .post("/api/v1/document-types")
      .set("Authorization", `Bearer ${token}`)
      .send({ category: "INVALID", code: "BAD", name: "Document" });
    expect(invalid.status).toBe(400);

    const valid = await request(app)
      .get("/api/v1/document-types?category=ATTACHMENT_PERIOD")
      .set("Authorization", `Bearer ${token}`);
    expect(valid.status).toBe(200);
    expect(valid.body).toEqual({ items: [], nextCursor: null });
  });
});
