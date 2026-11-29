import { roundMoney } from "../../deal-card/model/calculations";
import type { PaymentRow, RecordRef } from "./types";

export type PaymentPlanNode = {
  key: string;
  label: string;
  ref: RecordRef | null;
  amount: number;
  paid: number;
  remaining: number;
  children: PaymentPlanNode[];
};

function createNode(
  key: string,
  label: string,
  ref: RecordRef | null,
): PaymentPlanNode {
  return { key, label, ref, amount: 0, paid: 0, remaining: 0, children: [] };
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
    for (const node of path) {
      node.amount = roundMoney(node.amount + row.amount);
      node.paid = roundMoney(node.paid + row.paid);
      node.remaining = roundMoney(node.remaining + Math.max(0, row.remaining));
    }
  }
  return root;
}
