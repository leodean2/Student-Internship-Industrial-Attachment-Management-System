import express, { type RequestHandler } from "express";
import request from "supertest";
import type { UserRoleName } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { errorHandler } from "../../src/shared/http/error-handler";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { createDashboardRouter, type DashboardRouteService } from "../../src/modules/dashboard/dashboard.routes";

function actor(...roles: UserRoleName[]): ActorContext {
  const roleSet = new Set(roles);
  return {
    userId: `${roles[0]?.toLowerCase() ?? "test"}-user`,
    status: "ACTIVE",
    roles: roleSet,
    profileIds: { student: "student-profile", universitySupervisor: "university-profile", organizationSupervisor: [] },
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

function routeService(overrides: Partial<DashboardRouteService> = {}): DashboardRouteService {
  const fallback = async (_actor: ActorContext) => undefined;
  return { student: fallback, university: fallback, organization: fallback, admin: fallback, ...overrides };
}

describe("dashboard HTTP routes", () => {
  it.each([
    ["STUDENT", "/student", "student"],
    ["UNIVERSITY_SUPERVISOR", "/university", "university"],
    ["ORGANIZATION_SUPERVISOR", "/organization", "organization"],
    ["ADMIN", "/admin", "admin"],
  ] as const)("serves the %s GET response with no-store caching", async (role, path, serviceName) => {
    const result = { dashboard: serviceName };
    const handler = vi.fn(async (_actor: ActorContext) => result);
    const response = await request(createTestApp(actor(role), routeService({ [serviceName]: handler }))).get(
      `/api/v1/dashboards${path}`,
    );

    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toEqual(result);
    expect(handler).toHaveBeenCalledOnce();
  });

  it.each([
    ["STUDENT", "/student", "student"],
    ["UNIVERSITY_SUPERVISOR", "/university", "university"],
    ["ORGANIZATION_SUPERVISOR", "/organization", "organization"],
    ["ADMIN", "/admin", "admin"],
  ] as const)("rejects an actor without %s before invoking the service", async (requiredRole, path, serviceName) => {
    const handler = vi.fn(async (_actor: ActorContext) => undefined);
    const response = await request(
      createTestApp(actor(requiredRole === "ADMIN" ? "STUDENT" : "ADMIN"), routeService({ [serviceName]: handler })),
    ).get(`/api/v1/dashboards${path}`);

    expect(response.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  it("returns only the endpoint selected by a multi-role actor", async () => {
    const student = vi.fn(async (_actor: ActorContext) => ({ dashboard: "student" }));
    const admin = vi.fn(async (_actor: ActorContext) => ({ dashboard: "admin" }));
    const multiRoleActor = actor("STUDENT", "ADMIN");
    const app = createTestApp(multiRoleActor, routeService({ student, admin }));

    const studentResponse = await request(app).get("/api/v1/dashboards/student");
    const adminResponse = await request(app).get("/api/v1/dashboards/admin");

    expect(studentResponse.body).toEqual({ dashboard: "student" });
    expect(adminResponse.body).toEqual({ dashboard: "admin" });
    expect(student).toHaveBeenCalledOnce();
    expect(admin).toHaveBeenCalledOnce();
  });
});
