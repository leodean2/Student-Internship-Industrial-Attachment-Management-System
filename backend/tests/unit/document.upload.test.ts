import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { parseUpload } from "../../src/modules/document/document.upload";

const boundary = "document-boundary";

function request(parts: string[], contentType = `multipart/form-data; boundary=${boundary}`) {
  const body = Buffer.from(`${parts.join("")}--${boundary}--\r\n`);
  return Object.assign(Readable.from([body]), { headers: { "content-type": contentType } });
}

const field = (name: string, value: string) =>
  `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
const file = (name: string, filename: string, mimeType: string, body: string) =>
  `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\n` +
  `Content-Type: ${mimeType}\r\n\r\n${body}\r\n`;

describe("parseUpload", () => {
  it("parses the document type and the single file", async () => {
    const parsed = await parseUpload(
      request([field("documentTypeId", "b6a3d5ad-0d68-4aa3-96ba-5b9544298c29"), file("file", "doc.pdf", "application/pdf", "%PDF-1.7")]),
    );
    expect(parsed.fields).toEqual({ documentTypeId: "b6a3d5ad-0d68-4aa3-96ba-5b9544298c29" });
    expect(parsed.file).toEqual({
      buffer: Buffer.from("%PDF-1.7"),
      filename: "doc.pdf",
      mimeType: "application/pdf",
    });
  });

  it("rejects a missing file and a non-multipart request", async () => {
    await expect(parseUpload(request([field("documentTypeId", "type-id")]))).rejects.toThrow();
    await expect(parseUpload(request([], "application/json"))).rejects.toThrow();
  });

  it("rejects malformed multipart boundaries", async () => {
    await expect(parseUpload(request([], "multipart/form-data"))).rejects.toThrow();
  });
});
