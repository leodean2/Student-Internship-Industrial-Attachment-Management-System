ALTER TABLE "notifications" ADD COLUMN "dedupeKey" TEXT;

CREATE INDEX "ix_notifications_recipient_created"
  ON "notifications" ("recipientUserId", "createdAt" DESC, "id" DESC);

CREATE INDEX "ix_notifications_unread"
  ON "notifications" ("recipientUserId")
  WHERE "readAt" IS NULL;

CREATE UNIQUE INDEX "uq_notification_dedupe"
  ON "notifications" ("recipientUserId", "dedupeKey")
  WHERE "dedupeKey" IS NOT NULL;

ALTER TABLE "notifications"
  ADD CONSTRAINT "ck_notification_related_paired"
  CHECK (("relatedEntityType" IS NULL) = ("relatedEntityId" IS NULL));
