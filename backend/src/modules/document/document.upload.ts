import busboy from "busboy";
import type { IncomingHttpHeaders } from "node:http";
import { Readable } from "node:stream";
import { Errors } from "../../shared/errors";
import { MAX_DOCUMENT_BYTES, type RawUpload } from "./document.file-validation";

export interface ParsedUpload {
  fields: Record<string, string>;
  file: RawUpload;
}

export interface MultipartRequest extends Readable {
  headers: IncomingHttpHeaders;
}

/** Reads one bounded multipart file into memory; storage and database work happen later. */
export function parseUpload(req: MultipartRequest): Promise<ParsedUpload> {
  return new Promise((resolve, reject) => {
    const contentType = req.headers["content-type"] ?? "";
    if (!/^multipart\/form-data(?:;|$)/i.test(contentType)) {
      reject(Errors.validation([{ path: "file", message: "The upload must be multipart/form-data." }]));
      return;
    }

    const fields: Record<string, string> = {};
    let file: RawUpload | null = null;
    let failure: Error | null = null;
    const fail = (message: string) => {
      failure ??= Errors.validation([{ path: "file", message }]);
    };
    const malformed = () => reject(Errors.validation([{ path: "file", message: "Malformed multipart form data." }]));

    let parser: ReturnType<typeof busboy>;
    try {
      parser = busboy({
        headers: req.headers,
        limits: { files: 1, fileSize: MAX_DOCUMENT_BYTES + 1, fields: 2, parts: 3, fieldSize: 200 },
      });
    } catch {
      malformed();
      return;
    }

    parser.on("field", (name, value, info) => {
      if (info.nameTruncated || info.valueTruncated) {
        fail("A multipart field is too long.");
      } else if (Object.hasOwn(fields, name)) {
        fail("Multipart field names must be unique.");
      } else {
        fields[name] = value;
      }
    });
    parser.on("file", (name, stream, info) => {
      if (name !== "file") {
        fail("The file must be sent in the 'file' field.");
        stream.resume();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= MAX_DOCUMENT_BYTES) chunks.push(chunk);
      });
      stream.on("limit", () => fail("The file is larger than 10 MiB."));
      stream.on("error", malformed);
      stream.on("end", () => {
        file = { buffer: Buffer.concat(chunks), filename: info.filename ?? "", mimeType: info.mimeType };
      });
    });
    parser.on("filesLimit", () => fail("Only one file can be uploaded at a time."));
    parser.on("fieldsLimit", () => fail("Too many multipart fields."));
    parser.on("partsLimit", () => fail("Too many multipart parts."));
    parser.on("error", malformed);
    req.on("error", reject);
    req.on("aborted", () => reject(new Error("The document upload request was aborted.")));
    parser.on("close", () => {
      if (failure) reject(failure);
      else if (!file) reject(Errors.validation([{ path: "file", message: "A file is required." }]));
      else resolve({ fields, file });
    });
    req.pipe(parser);
  });
}
