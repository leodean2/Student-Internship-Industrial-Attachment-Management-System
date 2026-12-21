import { describe, expect, it } from "vitest";
import {
  MAX_DOCUMENT_BYTES,
  MIME,
  sanitizeFilename,
  validateUpload,
} from "../../src/modules/document/document.file-validation";

const pdf = Buffer.from("%PDF-1.7\n%test");
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);

function zipWith(names: string[]): Buffer {
  const entries = names.map((name) => {
    const header = Buffer.alloc(46 + name.length);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(name.length, 28);
    header.write(name, 46, "utf8");
    return header;
  });
  const directory = Buffer.concat(entries);
  const signature = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(signature.length, 16);
  return Buffer.concat([signature, directory, end]);
}

const upload = (buffer: Buffer, mimeType: string, filename = "file") => ({ buffer, mimeType, filename });

describe("validateUpload", () => {
  it.each([
    ["PDF", pdf, MIME.pdf],
    ["PNG", png, MIME.png],
    ["JPEG", jpeg, MIME.jpeg],
    ["DOCX", zipWith(["[Content_Types].xml", "word/document.xml"]), MIME.docx],
  ])("accepts a %s and computes its size and hash", (_name, buffer, mime) => {
    const result = validateUpload(upload(buffer, mime));
    expect(result.mimeType).toBe(mime);
    expect(result.sizeBytes).toBe(buffer.length);
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects a ZIP that is not a Word document", () => {
    expect(() => validateUpload(upload(zipWith(["xl/workbook.xml"]), MIME.docx))).toThrow();
  });

  it("rejects content that does not match the declared type", () => {
    expect(() => validateUpload(upload(png, MIME.pdf))).toThrow();
  });

  it("rejects unknown, empty and oversized files", () => {
    expect(() => validateUpload(upload(Buffer.from("plain text"), "text/plain"))).toThrow();
    expect(() => validateUpload(upload(Buffer.alloc(0), MIME.pdf))).toThrow();
    expect(() => validateUpload(upload(Buffer.concat([pdf, Buffer.alloc(MAX_DOCUMENT_BYTES)]), MIME.pdf))).toThrow();
  });

  it("rejects malformed ZIP central directories", () => {
    const malformed = zipWith(["[Content_Types].xml", "word/document.xml"]);
    malformed.writeUInt32LE(0xffffffff, malformed.length - 10);
    expect(() => validateUpload(upload(malformed, MIME.docx))).toThrow();
  });

  it("strips paths and control characters from filenames", () => {
    expect(sanitizeFilename("..\\..\\secret/evil\u0000.pdf")).toBe("evil.pdf");
    expect(sanitizeFilename("   ")).toBe("document");
  });
});
