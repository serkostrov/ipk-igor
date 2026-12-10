import {
  addPaymentAmounts,
  getPaidAmount,
  getRemainingAmount,
  ZERO_PAYMENT_AMOUNT,
} from "./amounts";
import type { PaymentAmount, PaymentRow, RecordRef } from "./types";

export type PaymentPlanNode = {
  key: string;
  label: string;
  ref: RecordRef | null;
  planned: PaymentAmount;
  received: PaymentAmount;
  remaining: PaymentAmount;
  children: PaymentPlanNode[];
};

function createNode(
  key: string,
  label: string,
  ref: RecordRef | null,
): PaymentPlanNode {
  return {
    key,
    label,
    ref,
    planned: ZERO_PAYMENT_AMOUNT,
    received: ZERO_PAYMENT_AMOUNT,
    remaining: ZERO_PAYMENT_AMOUNT,
    children: [],
  };
}

function buildBranch(
  key: string,
  label: string,
  rows: readonly PaymentRow[],
  stageEntityId?: string,
): PaymentPlanNode {
  const root = createNode(key, label, null);
  const nodes = new Map<string, PaymentPlanNode>();

  for (const row of rows) {
    const { stage } = row;
    const targetEntityId = row.sourceEntityId ?? stageEntityId ?? null;
    const targetRecordId = row.sourceRecordId ?? stage.id;
    const levels = [
      { kind: "legal", ref: stage.legal, empty: "Без юрлица" },
      {
        kind: "counterparty",
        ref: stage.counterparty,
        empty: "Без контрагента",
      },
      { kind: "contract", ref: stage.contract, empty: "Без договора" },
      {
        kind: "stage",
        ref: {
          id: targetRecordId,
          name: stage.name,
          entityId: targetEntityId,
        },
        empty: "Без этапа",
      },
    ];
    let parent = root;
    const path = [root];
    for (const { kind, ref, empty } of levels) {
      const nodeKey = `${parent.key}/${kind}:${ref?.id ?? "none"}`;
      let node = nodes.get(nodeKey);
      if (!node) {
        node = createNode(nodeKey, ref?.name ?? empty, ref);
        nodes.set(nodeKey, node);
        parent.children.push(node);
      }
      path.push(node);
      parent = node;
    }
    const received = getPaidAmount(row);
    const remaining = getRemainingAmount(row);
    for (const node of path) {
      node.planned = addPaymentAmounts(node.planned, row);
      node.received = addPaymentAmounts(node.received, received);
      node.remaining = addPaymentAmounts(node.remaining, remaining);
    }
  }
  return root;
}

/** Aggregated calendar hierarchy split into planned inflows and outflows. */
export function buildPaymentPlanTrees(
  rows: readonly PaymentRow[],
  stageEntityId?: string,
): PaymentPlanNode[] {
  const inflows = rows.filter((row) => row.direction !== "expense");
  const outflows = rows.filter((row) => row.direction === "expense");
  const roots: PaymentPlanNode[] = [];
  if (inflows.length > 0 || outflows.length === 0) {
    roots.push(
      buildBranch(
        "plans:income",
        "Плановые поступления",
        inflows,
        stageEntityId,
      ),
    );
  }
  if (outflows.length > 0) {
    roots.push(
      buildBranch("plans:expense", "Плановые выбытия", outflows, stageEntityId),
    );
  }
  return roots;
}
