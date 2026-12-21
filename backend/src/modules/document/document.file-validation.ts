import { createHash } from "node:crypto";
import { Errors } from "../../shared/errors";

export const MAX_DOCUMENT_BYTES = 10_485_760;

export const MIME = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  png: "image/png",
  jpeg: "image/jpeg",
} as const;

export interface RawUpload {
  buffer: Buffer;
  filename: string;
  mimeType: string;
}

export interface ValidatedFile {
  buffer: Buffer;
  sizeBytes: number;
  sha256: string;
  mimeType: string;
  originalFilename: string;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Reads entry names from the ZIP central directory without unpacking anything. */
export function zipEntryNames(buffer: Buffer): Set<string> | null {
  if (buffer.length < 22) return null;
  const lowest = Math.max(0, buffer.length - 22 - 0xffff);
  let eocd = -1;
  for (let index = buffer.length - 22; index >= lowest; index -= 1) {
    if (buffer.readUInt32LE(index) === 0x06054b50) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) return null;

  const diskNumber = buffer.readUInt16LE(eocd + 4);
  const directoryDiskNumber = buffer.readUInt16LE(eocd + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocd + 8);
  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const directorySize = buffer.readUInt32LE(eocd + 12);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);
  const commentLength = buffer.readUInt16LE(eocd + 20);
  const directoryEnd = directoryOffset + directorySize;
  if (
    diskNumber !== 0 ||
    directoryDiskNumber !== 0 ||
    entriesOnDisk !== totalEntries ||
    totalEntries === 0xffff ||
    directorySize === 0xffffffff ||
    directoryOffset === 0xffffffff ||
    eocd + 22 + commentLength !== buffer.length ||
    directoryEnd > eocd
  ) {
    return null;
  }

  const names = new Set<string>();
  let position = directoryOffset;
  for (let entry = 0; entry < totalEntries; entry += 1) {
    if (position + 46 > directoryEnd || buffer.readUInt32LE(position) !== 0x02014b50) return null;
    const nameLength = buffer.readUInt16LE(position + 28);
    const extraLength = buffer.readUInt16LE(position + 30);
    const entryCommentLength = buffer.readUInt16LE(position + 32);
    const entryEnd = position + 46 + nameLength + extraLength + entryCommentLength;
    if (entryEnd > directoryEnd) return null;
    names.add(buffer.toString("utf8", position + 46, position + 46 + nameLength));
    position = entryEnd;
  }
  return position === directoryEnd ? names : null;
}

function detectMime(buffer: Buffer): string | null {
  if (buffer.subarray(0, 5).toString("latin1") === "%PDF-") return MIME.pdf;
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return MIME.png;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return MIME.jpeg;
  if (buffer.length >= 4 && buffer.readUInt32LE(0) === 0x04034b50) {
    const names = zipEntryNames(buffer);
    if (names?.has("[Content_Types].xml") && names.has("word/document.xml")) return MIME.docx;
  }
  return null;
}

export function sanitizeFilename(name: string): string {
  const lastSegment = name.split(/[\\/]/).pop() ?? "";
  const cleaned = lastSegment.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 255);
  return cleaned.length > 0 ? cleaned : "document";
}

export function validateUpload(raw: RawUpload): ValidatedFile {
  const fail = (message: string) => Errors.validation([{ path: "file", message }]);
  if (raw.buffer.length === 0) throw fail("The file is empty.");
  if (raw.buffer.length > MAX_DOCUMENT_BYTES) throw fail("The file is larger than 10 MiB.");

  const detected = detectMime(raw.buffer);
  if (!detected) throw fail("Only PDF, DOCX, PNG and JPEG files are allowed.");
  const declared = raw.mimeType.split(";")[0]!.trim().toLowerCase();
  if (declared !== detected) throw fail("The file content does not match its declared type.");

  return {
    buffer: raw.buffer,
    sizeBytes: raw.buffer.length,
    sha256: createHash("sha256").update(raw.buffer).digest("hex"),
    mimeType: detected,
    originalFilename: sanitizeFilename(raw.filename),
  };
}
