/**
 * Builds a Content-Disposition header value that is safe for any filename.
 *
 * Uses the RFC 6266 / RFC 5987 dual-name form:
 *   filename="<ascii-safe fallback>"; filename*=UTF-8''<percent-encoded name>
 *
 * The ASCII fallback replaces non-printable characters, non-ASCII bytes, and
 * quote/backslash with underscores. The RFC 5987 encoded name preserves the
 * full Unicode name so modern browsers display it correctly.
 */
export function contentDisposition(filename: string): string {
  // Fallback: printable ASCII only, no quotes or backslashes.
  const fallback = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");

  // RFC 5987 encoding: percent-encode everything except unreserved characters,
  // then additionally encode the characters that are reserved in the attr-char production.
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );

  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
