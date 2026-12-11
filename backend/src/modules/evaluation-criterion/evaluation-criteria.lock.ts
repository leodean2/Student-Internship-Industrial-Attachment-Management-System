import type { EvaluationTypeName } from "./evaluation-criteria.seed-data";

export const evaluationTypeLockKey = (type: EvaluationTypeName): string => `evaluation-criteria:${type}`;
