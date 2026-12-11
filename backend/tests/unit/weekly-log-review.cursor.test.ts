import { describe, expect, it } from "vitest";
import { decodeQueueCursor, encodeQueueCursor, isQueueCursor } from "../../src/modules/weekly-log/weekly-log-review.cursor";

describe("weekly-log review queue cursor", () => {
  it("round trips the composite position", () => {
    const at = new Date("2026-12-10T10:11:12.123Z");
    const id = "123e4567-e89b-12d3-a456-426614174000";
    const cursor = encodeQueueCursor(at, id);
    expect(isQueueCursor(cursor)).toBe(true);
    expect(decodeQueueCursor(cursor)).toEqual({ at, id });
  });

  it("rejects UUID-only and malformed cursors", () => {
    expect(isQueueCursor("123e4567-e89b-12d3-a456-426614174000")).toBe(false);
    expect(isQueueCursor("not-a-cursor")).toBe(false);
  });
});
