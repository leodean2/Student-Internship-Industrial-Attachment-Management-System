import { Readable } from "node:stream";
import type {
  ObjectStorage,
  StoredObject,
  StoredObjectSummary,
} from "../../src/modules/document/document.storage";

export class InMemoryObjectStorage implements ObjectStorage {
  readonly objects = new Map<string, { body: Buffer; contentType: string; lastModified: Date }>();
  failPut = false;
  failDelete = false;
  readonly failDeleteKeys = new Set<string>();

  async put(key: string, body: Buffer, options: { contentType: string }): Promise<void> {
    if (this.failPut) throw new Error("storage unavailable");
    this.objects.set(key, { body, contentType: options.contentType, lastModified: new Date() });
  }

  async get(key: string): Promise<StoredObject | null> {
    const object = this.objects.get(key);
    return object
      ? {
          body: Readable.from([object.body]),
          sizeBytes: object.body.length,
          contentType: object.contentType,
        }
      : null;
  }

  async delete(key: string): Promise<void> {
    if (this.failDelete || this.failDeleteKeys.has(key)) throw new Error("storage cleanup unavailable");
    this.objects.delete(key);
  }

  setLastModified(key: string, lastModified: Date): void {
    const object = this.objects.get(key);
    if (!object) throw new Error("Cannot change last-modified time for an unknown object.");
    object.lastModified = lastModified;
  }

  async list(prefix: string): Promise<StoredObjectSummary[]> {
    return [...this.objects]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, object]) => ({ key, lastModified: object.lastModified }));
  }
}
