-- Keep this separate so REJECTED is committed before the next migration's CHECK references it.
-- Insert before SUSPENDED to match the ordering in schema.prisma.
ALTER TYPE "OrganizationStatus" ADD VALUE IF NOT EXISTS 'REJECTED' BEFORE 'SUSPENDED';
