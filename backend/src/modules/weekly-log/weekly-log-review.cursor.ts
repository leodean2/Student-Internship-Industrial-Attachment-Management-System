const PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z_[0-9a-f-]{36}$/i;

export const encodeQueueCursor = (at: Date, id: string): string => `${at.toISOString()}_${id}`;

export function decodeQueueCursor(cursor: string): { at: Date; id: string } {
  const split = cursor.indexOf("_");
  return { at: new Date(cursor.slice(0, split)), id: cursor.slice(split + 1) };
}

export const isQueueCursor = (cursor: string): boolean =>
  PATTERN.test(cursor) && !Number.isNaN(decodeQueueCursor(cursor).at.getTime());
