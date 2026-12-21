import { hasRole, type ActorContext } from "../auth/actor-context";
import type { ParentAccessFacts } from "./document-access.repository";

export type AccessRole = "STUDENT" | "UNIVERSITY_SUPERVISOR" | "ORGANIZATION_SUPERVISOR" | "ADMIN";

/**
 * Access matrix (D32, Phase 12 decisions):
 *
 * STUDENT:                 their own parent only (application or attachment).
 * UNIVERSITY_SUPERVISOR:   attachment-period documents only, on attachments where they are the
 *                          assigned supervisor. Application documents are out of scope (D32 is
 *                          silent on this; we exclude them here to match least-privilege and
 *                          the fact that the application ends before the attachment becomes active).
 * ORGANIZATION_SUPERVISOR: application documents after claiming (access follows
 *                          claimedBySupervisorId), plus attachment-period documents of
 *                          their assigned attachments (access follows organizationSupervisorId).
 * ADMIN:                   everything; caller must audit each access.
 *
 * Returns the first role that grants access, in STUDENT → UNIVERSITY_SUPERVISOR →
 * ORGANIZATION_SUPERVISOR → ADMIN order. Returns null if no role grants access.
 */
export function accessRoleFor(actor: ActorContext, parent: ParentAccessFacts): AccessRole | null {
  if (hasRole(actor, "STUDENT") && actor.profileIds.student === parent.studentId) return "STUDENT";

  if (
    hasRole(actor, "UNIVERSITY_SUPERVISOR") &&
    parent.kind === "attachment" &&
    parent.universitySupervisorId !== null &&
    parent.universitySupervisorId === actor.profileIds.universitySupervisor
  ) {
    return "UNIVERSITY_SUPERVISOR";
  }

  if (hasRole(actor, "ORGANIZATION_SUPERVISOR")) {
    const mine = (actor.profileIds.organizationSupervisor ?? []).map((profile) => profile.profileId);
    const supervisorId =
      parent.kind === "application" ? parent.claimedBySupervisorId : parent.organizationSupervisorId;
    if (supervisorId !== null && mine.includes(supervisorId)) return "ORGANIZATION_SUPERVISOR";
  }

  if (hasRole(actor, "ADMIN")) return "ADMIN";
  return null;
}

export interface ChecklistType {
  id: string;
  code: string;
  name: string;
  isRequired: boolean;
}

export interface ChecklistDocument {
  documentTypeId: string;
  versions: { versionNumber: number; uploadedAt: Date; isCurrent: boolean }[];
}

/**
 * Advisory-only checklist (D13): it never gates review, completion or evaluation.
 * Returns one item per active type for the parent's category, with the current version
 * details if one has been uploaded.
 */
export function buildChecklist(types: readonly ChecklistType[], documents: readonly ChecklistDocument[]) {
  const items = types.map((type) => {
    const current = documents
      .find((document) => document.documentTypeId === type.id)
      ?.versions.find((version) => version.isCurrent);
    return {
      documentTypeId: type.id,
      code: type.code,
      name: type.name,
      isRequired: type.isRequired,
      uploaded: current !== undefined,
      versionNumber: current?.versionNumber ?? null,
      uploadedAt: current?.uploadedAt ?? null,
    };
  });
  const required = items.filter((item) => item.isRequired);
  const requiredUploaded = required.filter((item) => item.uploaded).length;
  return {
    items,
    summary: {
      requiredTotal: required.length,
      requiredUploaded,
      complete: requiredUploaded === required.length,
    },
  };
}
