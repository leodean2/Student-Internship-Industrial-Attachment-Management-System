import type { FinalResultRecord } from "./final-evaluation-results.repository";

export function toResultView(record: FinalResultRecord) {
  const used = record.industryEvaluationVersionUsed;
  return {
    id: record.id,
    attachmentId: record.attachmentId,
    status: record.status,
    outcome: record.outcome,
    overallScore: record.overallScore ? record.overallScore.toFixed(2) : null,
    finalizedAt: record.finalizedAt,
    supersededAt: record.supersededAt,
    student: {
      name: record.attachment.student.user.name,
      registrationNumber: record.attachment.student.registrationNumber,
      course: record.attachment.student.course,
      yearOfStudy: record.attachment.student.yearOfStudy,
    },
    organizationName: record.attachment.organization.name,
    ratings: record.ratings.map((rating) => ({
      criterionId: rating.criterionId,
      code: rating.criterion.code,
      name: rating.criterion.name,
      weight: rating.criterion.weight.toFixed(2),
      rating: rating.rating,
      comment: rating.comment,
    })),
    industryEvaluation: used ? { versionNumber: used.versionNumber, entries: used.snapshot } : null,
  };
}
export type ResultView = ReturnType<typeof toResultView>;
