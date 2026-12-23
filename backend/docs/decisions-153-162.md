# Decisions 153–162: Documents and Object Storage

## Decision #153 — Document upload windows

**Status:** Approved.

**Decision:** Application-supporting documents may be uploaded while the application is
`ADMIN_CREATED`, `DRAFT`, `SUBMITTED`, or `UNDER_REVIEW`. Uploads are locked after the application
leaves those states. Attachment-period documents, including the final report, may be uploaded while
the attachment is `ACTIVE` or `COMPLETION_PENDING`; uploads are locked after it leaves those states.

## Decision #154 — Document and version integrity

**Status:** Approved.

**Decision:** A parent may have at most one document for each document type. Separate partial unique
indexes enforce this for application and attachment parents. Document versions are immutable except
that the current version may be retired by the single allowed `isCurrent: true` to `false` update.

## Decision #155 — Upload file policy

**Status:** Approved.

**Decision:** Uploads accept PDF, DOCX, PNG, and JPEG files up to 10 MiB. The declared MIME type must
match the detected file signature. DOCX files must contain the expected Office XML entries. The
server sanitizes the filename and computes the stored byte size and SHA-256 digest.

## Decision #156 — Document read authorization

**Status:** Approved.

**Decision:** Students may read documents belonging to their own applications and attachments.
University Supervisors may read attachment-period documents only on attachments currently assigned
to them. Organization Supervisors may read application documents after claiming the application and
attachment-period documents on attachments assigned to them. Admins may read all documents. An
unauthorized or unrelated parent is not disclosed.

## Decision #157 — Storage and downloads

**Status:** Approved.

**Decision:** Stored objects use opaque keys in a private bucket and are never exposed through public
object URLs. Authorized downloads stream through the API, use attachment disposition, set
`X-Content-Type-Options: nosniff` and `Cache-Control: no-store`, and may retrieve any version.

## Decision #158 — Document audit scope

**Status:** Approved.

**Decision:** Upload audit events identify the document, version number, document type code, and
size only. Admin document lists and downloads are audited in the same database transaction as their
authorization/read record. Checklist reads are not audited. Audit metadata does not contain
filenames, file bytes, hashes, or document content.

## Decision #159 — Storage/database ordering and compensation

**Status:** Approved.

**Decision:** Upload validation and initial eligibility checks happen before storage. The object is
written before the database transaction that creates or locks the document and records its version
and audit event. If the database transaction fails, the service compensates by deleting the newly
written object. External storage calls do not run inside a database transaction.

## Decision #160 — Advisory document checklist

**Status:** Approved.

**Decision:** The checklist reports required document types and upload presence as advisory
information only. It never gates application review, attachment completion, or evaluation.

## Decision #161 — Document orphan sweep

**Status:** Approved.

**Decision:** The one-shot sweep defaults to dry-run. Execute mode requires
`DOCUMENT_SWEEP_CONFIRM_BUCKET` to exactly match the configured bucket name; both the CLI and
service enforce this before a job run starts. The sweep accepts only prefixes matching
`documents[a-z0-9-]*/`; the CLI does not expose prefix or age overrides. The default orphan age is
24 hours, the missing-byte reporting age is one hour, and no more than 100 objects are deleted per
run, oldest first. Each candidate is rechecked against `document_versions` immediately before
deletion. Missing-byte rows are counted and never deleted. Audit metadata contains counts only;
normal progress logs contain aggregate counts, and error logs contain only sanitized error
descriptors. No log or audit event contains storage keys, filenames, file content, or credentials.

## Decision #162 — Storage environment separation

**Status:** Approved.

**Decision:** Test and production deployments use separate private R2 buckets and credentials. The
live R2 test is outside the verified PostgreSQL integration run and requires its explicit flag, a
bucket name containing `test`, and the one-command bucket confirmation. As of this decision, the
configured bucket is the dedicated test bucket; a production bucket has not been created.
