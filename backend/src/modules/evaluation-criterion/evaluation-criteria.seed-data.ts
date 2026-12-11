export const EVALUATION_TYPES = ["INDUSTRY", "FINAL"] as const;
export type EvaluationTypeName = (typeof EVALUATION_TYPES)[number];

export interface SeedCriterion {
  code: string;
  name: string;
  weight: string;
  evaluationType: EvaluationTypeName;
}

export const EVALUATION_CRITERIA_SEED: readonly SeedCriterion[] = [
  { code: "IND_TECHNICAL_SKILLS", name: "Technical skills", weight: "25.00", evaluationType: "INDUSTRY" },
  { code: "IND_WORK_QUALITY", name: "Quality and reliability of work", weight: "20.00", evaluationType: "INDUSTRY" },
  { code: "IND_COMMUNICATION", name: "Communication", weight: "15.00", evaluationType: "INDUSTRY" },
  { code: "IND_PROFESSIONALISM", name: "Professionalism and punctuality", weight: "15.00", evaluationType: "INDUSTRY" },
  { code: "IND_TEAMWORK", name: "Teamwork", weight: "15.00", evaluationType: "INDUSTRY" },
  { code: "IND_INITIATIVE", name: "Initiative and adaptability", weight: "10.00", evaluationType: "INDUSTRY" },
  { code: "FIN_TECHNICAL_COMPETENCE", name: "Technical competence", weight: "30.00", evaluationType: "FINAL" },
  { code: "FIN_WORK_QUALITY", name: "Quality of work", weight: "20.00", evaluationType: "FINAL" },
  { code: "FIN_PROBLEM_SOLVING", name: "Problem solving", weight: "20.00", evaluationType: "FINAL" },
  { code: "FIN_REPORT_QUALITY", name: "Attachment report quality", weight: "20.00", evaluationType: "FINAL" },
  { code: "FIN_PRESENTATION", name: "Presentation", weight: "10.00", evaluationType: "FINAL" },
];

const TOTAL_HUNDREDTHS = 10_000;

function toHundredths(weight: string): number {
  if (!/^\d{1,3}\.\d{2}$/.test(weight)) throw new Error(`Invalid weight "${weight}": use two decimals`);
  return Number(weight.replace(".", ""));
}

export function totalsByType(criteria: readonly SeedCriterion[]): Record<EvaluationTypeName, number> {
  const totals: Record<EvaluationTypeName, number> = { INDUSTRY: 0, FINAL: 0 };
  for (const criterion of criteria) totals[criterion.evaluationType] += toHundredths(criterion.weight);
  return totals;
}

export function assertSeedTotals(criteria: readonly SeedCriterion[]): void {
  const codes = new Set<string>();
  for (const { code } of criteria) {
    if (codes.has(code)) throw new Error(`Duplicate criterion code ${code}`);
    codes.add(code);
  }
  const totals = totalsByType(criteria);
  for (const type of EVALUATION_TYPES) {
    if (totals[type] !== TOTAL_HUNDREDTHS) {
      throw new Error(`${type} weights total ${(totals[type] / 100).toFixed(2)}, expected 100.00`);
    }
  }
}
