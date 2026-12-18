import { describe, expect, it, vi } from "vitest";
import { NOTIFICATION_EVENTS } from "../../src/modules/notification/notification.catalogue";
import { NotificationInboxService } from "../../src/modules/notification/notification-inbox.service";
import { NotificationService } from "../../src/modules/notification/notification.service";

const runTx = ((fn: any) => fn({})) as any;
const actor = {
  userId: "u1",
  status: "ACTIVE",
  roles: new Set(["STUDENT"]),
  profileIds: { organizationSupervisor: [] },
} as any;

function emitter(active: string[] = ["a", "b"]) {
  const repo = {
    filterActiveUserIds: vi.fn(async (_tx: unknown, ids: string[]) => ids.filter((id) => active.includes(id))),
    insertMany: vi.fn(async (_tx: unknown, rows: unknown[]) => rows.length),
  };
  return { repo, service: new NotificationService({ repo: repo as any }) };
}

describe("notification catalogue", () => {
  it("gives every event text and an entity type", () => {
    for (const [key, template] of Object.entries(NOTIFICATION_EVENTS)) {
      expect(template.title.length, key).toBeGreaterThan(0);
      expect(template.message.length, key).toBeGreaterThan(0);
      expect(template.entityType, key).toBeTruthy();
    }
  });
});

describe("NotificationService.emit", () => {
  it("excludes the actor and inactive users", async () => {
    const { repo, service } = emitter(["a"]);
    const count = await service.emit({} as any, "WEEKLY_LOG_REVIEWED", {
      recipientUserIds: ["a", "actor", "inactive"],
      actorUserId: "actor",
      entityId: "log1",
    });
    expect(count).toBe(1);
    expect(repo.filterActiveUserIds).toHaveBeenCalledWith({}, ["a", "inactive"]);
    expect(repo.insertMany.mock.calls[0]![1]).toEqual([
      expect.objectContaining({ recipientUserId: "a", type: "WEEKLY_LOG_REVIEWED", relatedEntityId: "log1" }),
    ]);
  });

  it("removes duplicate recipient ids", async () => {
    const { repo, service } = emitter();
    await service.emit({} as any, "WEEKLY_LOG_REVIEWED", {
      recipientUserIds: ["a", "a", "b"],
      entityId: "log1",
    });
    expect(repo.insertMany.mock.calls[0]![1]).toHaveLength(2);
  });

  it("writes nothing when no recipient remains", async () => {
    const { repo, service } = emitter([]);
    expect(
      await service.emit({} as any, "WEEKLY_LOG_REVIEWED", { recipientUserIds: ["a"], entityId: "log1" }),
    ).toBe(0);
    expect(repo.insertMany).not.toHaveBeenCalled();
  });

  it("requires a dedupe key for intervention events and scopes it to the event", async () => {
    const { repo, service } = emitter();
    await expect(
      service.emit({} as any, "ATTACHMENT_BLOCKED_NO_SUPERVISOR", {
        recipientUserIds: ["a"],
        entityId: "att1",
      }),
    ).rejects.toThrow(/dedupe key/);
    await service.emit({} as any, "ATTACHMENT_BLOCKED_NO_SUPERVISOR", {
      recipientUserIds: ["a"],
      entityId: "att1",
      dedupeKey: "att1",
    });
    expect(repo.insertMany.mock.calls[0]![1][0]).toMatchObject({
      dedupeKey: "ATTACHMENT_BLOCKED_NO_SUPERVISOR:att1",
    });
  });
});

describe("NotificationInboxService", () => {
  const inbox = (result: "UPDATED" | "ALREADY_READ" | "NOT_FOUND") => {
    const repo = {
      markRead: vi.fn().mockResolvedValue(result),
      markAllRead: vi.fn().mockResolvedValue(3),
      countUnread: vi.fn().mockResolvedValue(2),
      list: vi.fn().mockResolvedValue([]),
    };
    return { repo, service: new NotificationInboxService({ repo: repo as any, runTx }) };
  };

  it("scopes every call to the signed-in user", async () => {
    const { repo, service } = inbox("UPDATED");
    await service.list(actor, { limit: 21, unread: true });
    await service.unreadCount(actor);
    expect(repo.list).toHaveBeenCalledWith({}, "u1", { limit: 21, unread: true });
    expect(repo.countUnread).toHaveBeenCalledWith({}, "u1");
  });

  it("treats marking an already-read notification as success", async () => {
    await expect(inbox("ALREADY_READ").service.markRead(actor, "n1")).resolves.toEqual({
      id: "n1",
      read: true,
    });
  });

  it("returns not found for someone else's notification", async () => {
    await expect(inbox("NOT_FOUND").service.markRead(actor, "n1")).rejects.toThrow(/not found/i);
  });

  it("returns how many notifications mark-all-read updated", async () => {
    await expect(inbox("UPDATED").service.markAllRead(actor)).resolves.toEqual({ updated: 3 });
  });
});
