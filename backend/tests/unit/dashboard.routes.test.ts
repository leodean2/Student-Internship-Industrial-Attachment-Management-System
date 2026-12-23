import express, { type RequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { errorHandler } from "../../src/shared/http/error-handler";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { createDashboardRouter, type DashboardRouteService } from "../../src/modules/dashboard/dashboard.routes";

function actor(role: "STUDENT" | "ADMIN"): ActorContext {
  return {
    userId: `${role.toLowerCase()}-user`,
    status: "ACTIVE",
    roles: new Set([role]),
    profileIds: { ...(role === "STUDENT" ? { student: "student-profile" } : {}), organizationSupervisor: [] },
  };
}

function createTestApp(currentActor: ActorContext, service: DashboardRouteService) {
  const authenticate: RequestHandler = (req, _res, next) => {
    req.actor = currentActor;
    next();
  };
  const app = express();
  app.use("/api/v1/dashboards", createDashboardRouter(service, authenticate));
  app.use(errorHandler);
  return app;
}

function routeService(student: DashboardRouteService["student"]): DashboardRouteService {
  return {
    student,
    university: async (_actor) => undefined,
    organization: async (_actor) => undefined,
    admin: async (_actor) => undefined,
  };
}

describe("dashboard HTTP routes", () => {
  it("serves the role-specific GET response with no-store caching", async () => {
    const result = { unreadNotifications: 0 };
    const student = vi.fn(async (_actor: ActorContext) => result);
    const response = await request(createTestApp(actor("STUDENT"), routeService(student))).get(
      "/api/v1/dashboards/student",
    );

    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toEqual(result);
    expect(student).toHaveBeenCalledOnce();
  });

  it("rejects an unrelated role before invoking the dashboard service", async () => {
    const student = vi.fn(async (_actor: ActorContext) => undefined);
    const response = await request(createTestApp(actor("ADMIN"), routeService(student))).get(
      "/api/v1/dashboards/student",
    );

    expect(response.status).toBe(403);
    expect(student).not.toHaveBeenCalled();
  });
});
