import type { Tx } from "../../infrastructure/transaction";

export interface ReapplicationClearanceGate {
  hasUnclearedTermination(tx: Tx, studentId: string): Promise<boolean>;
}

export class PrismaReapplicationClearanceGate implements ReapplicationClearanceGate {
  async hasUnclearedTermination(tx: Tx, studentId: string): Promise<boolean> {
    const count = await tx.terminationRecord.count({
      where: {
        clearanceGrantedAt: null,
        reasonCategory: { requiresAdminClearanceForReapplication: true },
        attachment: { studentId },
      },
    });
    return count > 0;
  }
}
