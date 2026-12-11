-- Rename only. Column defaults and CHECKs reference the enum value, not the label text.
ALTER TYPE "OrganizationStatus" RENAME VALUE 'PENDING' TO 'PROPOSED';
