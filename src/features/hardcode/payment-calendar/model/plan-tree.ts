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

/** The former calendar hierarchy, aggregated over the filtered payment rows. */
export function buildPaymentPlanTree(
  rows: readonly PaymentRow[],
  stageEntityId?: string,
): PaymentPlanNode {
  const root = createNode("plans", "Плановые поступления", null);
  const nodes = new Map<string, PaymentPlanNode>();

  for (const row of rows) {
    const { stage } = row;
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
          id: stage.id,
          name: stage.name,
          entityId: stageEntityId ?? null,
        },
        empty: "Без этапа",
      },
    ];
    let parent = root;
    const path = [root];
    for (const { kind, ref, empty } of levels) {
      const key = `${parent.key}/${kind}:${ref?.id ?? "none"}`;
      let node = nodes.get(key);
      if (!node) {
        node = createNode(key, ref?.name ?? empty, ref);
        nodes.set(key, node);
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
