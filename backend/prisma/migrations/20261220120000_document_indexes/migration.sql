CREATE UNIQUE INDEX "uq_document_one_per_application_type"
  ON "documents" ("attachmentApplicationId", "documentTypeId")
  WHERE "attachmentApplicationId" IS NOT NULL;

CREATE UNIQUE INDEX "uq_document_one_per_attachment_type"
  ON "documents" ("attachmentId", "documentTypeId")
  WHERE "attachmentId" IS NOT NULL;

CREATE FUNCTION "document_versions_guard_update"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."isCurrent" = true AND NEW."isCurrent" = false THEN
    IF NEW."documentId" IS DISTINCT FROM OLD."documentId"
       OR NEW."versionNumber" IS DISTINCT FROM OLD."versionNumber"
       OR NEW."storageKey" IS DISTINCT FROM OLD."storageKey"
       OR NEW."originalFilename" IS DISTINCT FROM OLD."originalFilename"
       OR NEW."mimeType" IS DISTINCT FROM OLD."mimeType"
       OR NEW."sizeBytes" IS DISTINCT FROM OLD."sizeBytes"
       OR NEW."sha256" IS DISTINCT FROM OLD."sha256"
       OR NEW."uploadedByUserId" IS DISTINCT FROM OLD."uploadedByUserId"
       OR NEW."uploadedAt" IS DISTINCT FROM OLD."uploadedAt" THEN
      RAISE EXCEPTION 'document_versions rows are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'document_versions rows are immutable' USING ERRCODE = '23514';
END
$$;

CREATE TRIGGER "trg_document_versions_guard_update"
  BEFORE UPDATE ON "document_versions"
  FOR EACH ROW EXECUTE FUNCTION "document_versions_guard_update"();
