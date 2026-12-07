/**
 * «Перевод»: two operations (withdrawal and receipt) linked into one
 * transfer. Pure builders of the field values the server checks and stores.
 */

import {
  isEntityNameField,
  serializeEntityRelationIds,
  withEntityDatePart,
  type Entity,
  type EntityValueContext,
} from "@/entities/entity";
import type { DdsOperationsConfig } from "../../finance-dashboards/model/dds-settings";
import type { DdsPickerWalletOption, DdsTransferRecord } from "./types";
import {
  datePartOf,
  ddsAmountField,
  editOperationField,
  prepareNewOperationValues,
  toKopecks,
  withSoftFilledFormulas,
  type DdsOperationFields,
} from "./operation-values";

/** What the transfer dialog collects; the rest follows the wallets. */
export type DdsTransferDraft = {
  /** `YYYY-MM-DD`. */
  date: string;
  /** Text of the amount field (the same sum on both operations). */
  amount: string;
  /** The wallet the money leaves. */
  fromWalletId: string;
  /** The wallet the money arrives at. */
  toWalletId: string;
  /** The safe the money leaves — when the wallet keeps safes. */
  fromSafeId: string;
  /** The safe the money arrives at — when the wallet keeps safes. */
  toSafeId: string;
  /** An article of the kind «Перевод между счетами». */
  articleId: string;
  /** Title of both operations. */
  name: string;
  /** «Назначение платежа» of both operations. */
  purpose: string;
};

/** Default title of a transfer («Перевод: ВТБ → СБП»). */
export function transferDefaultName(
  fromWalletName: string,
  toWalletName: string,
): string {
  return fromWalletName && toWalletName
    ? `Перевод: ${fromWalletName} → ${toWalletName}`
    : "";
}

/** The dialog state of a stored transfer. */
export function transferDraftFromStored(input: {
  record: DdsTransferRecord;
  fields: DdsOperationFields;
  nameFieldId: string | null;
}): DdsTransferDraft {
  const { expense, income } = input.record;
  const values = expense.values;
  const amountField = ddsAmountField(input.fields);
  return {
    date: input.fields.date ? datePartOf(values[input.fields.date]) : "",
    amount: amountField ? (values[amountField] ?? "") : "",
    fromWalletId: input.fields.wallet
      ? (values[input.fields.wallet] ?? "")
      : "",
    toWalletId: input.fields.wallet
      ? (income.values[input.fields.wallet] ?? "")
      : "",
    fromSafeId: input.fields.safe ? (values[input.fields.safe] ?? "") : "",
    toSafeId: input.fields.safe ? (income.values[input.fields.safe] ?? "") : "",
    articleId: input.fields.article ? (values[input.fields.article] ?? "") : "",
    name: input.nameFieldId ? (values[input.nameFieldId] ?? "") : "",
    purpose: input.fields.purpose ? (values[input.fields.purpose] ?? "") : "",
  };
}

export type TransferDraftIssue =
  "wallets" | "safe" | "amount" | "date" | "article";

/**
 * The first problem of the dialog state, in the order the form shows it.
 * `walletKeepsSafes` tells whether a wallet asks the leg for the safe the
 * money sits in.
 */
export function transferDraftIssue(
  draft: DdsTransferDraft,
  walletKeepsSafes: (walletId: string) => boolean,
): TransferDraftIssue | null {
  if (!draft.fromWalletId || !draft.toWalletId) return "wallets";
  if (draft.fromWalletId === draft.toWalletId) return "wallets";
  if (
    (!draft.fromSafeId && walletKeepsSafes(draft.fromWalletId)) ||
    (!draft.toSafeId && walletKeepsSafes(draft.toWalletId))
  ) {
    return "safe";
  }
  if (toKopecks(draft.amount) <= 0) return "amount";
  if (!draft.date) return "date";
  if (!draft.articleId) return "article";
  return null;
}

export type BuildTransferInput = {
  entity: Entity;
  ctx: EntityValueContext;
  fields: DdsOperationFields;
  /**
   * The wallets of the picker — each goes together with its legal entity and
   * tells whether it keeps safes.
   */
  wallets: readonly DdsPickerWalletOption[];
  /** Option ids of the operation's own direction field. */
  movementOptions: Pick<
    DdsOperationsConfig,
    "movementIncomeOption" | "movementExpenseOption"
  >;
  draft: DdsTransferDraft;
  /** The stored transfer being changed; null — a new one (field defaults apply). */
  stored: DdsTransferRecord | null;
  currentUserRecordId: string | null;
};

function legValues(
  input: BuildTransferInput,
  leg: "expense" | "income",
): Record<string, string> {
  const { entity, ctx, fields, draft } = input;
  const isExpense = leg === "expense";
  const movementOption = isExpense
    ? input.movementOptions.movementExpenseOption
    : input.movementOptions.movementIncomeOption;
  const recordId = input.stored?.[leg].id ?? `record-dds-${leg}-draft`;
  let values = input.stored?.[leg].values ?? {};

  // The amount comes last: it drops the sibling manual formulas (VAT, the
  // other amount), which the soft-fill then recomputes from it.
  const edits: Array<[fieldId: string, value: string]> = [];
  const walletId = isExpense ? draft.fromWalletId : draft.toWalletId;
  const wallet = input.wallets.find((item) => item.id === walletId);
  // A wallet nested under legal entities is kept by the form's rules only
  // next to its own legal entity — that one is set first, as in the record
  // form.
  if (fields.legalEntity && wallet?.legalEntityId) {
    edits.push([
      fields.legalEntity,
      serializeEntityRelationIds([wallet.legalEntityId]),
    ]);
  }
  if (fields.wallet) {
    edits.push([fields.wallet, serializeEntityRelationIds([walletId])]);
  }
  // The safe is written when one is named, and cleared when the stored leg
  // had one — a wallet that keeps no safes takes none.
  const safeId = isExpense ? draft.fromSafeId : draft.toSafeId;
  if (fields.safe && (safeId || values[fields.safe])) {
    edits.push([fields.safe, serializeEntityRelationIds([safeId])]);
  }
  if (fields.date) {
    edits.push([
      fields.date,
      withEntityDatePart(values[fields.date], draft.date),
    ]);
  }
  if (fields.article) edits.push([fields.article, draft.articleId]);
  if (fields.movement && movementOption) {
    edits.push([fields.movement, serializeEntityRelationIds([movementOption])]);
  }
  // A transfer between own wallets carries no VAT.
  if (!input.stored && fields.vatRate) edits.push([fields.vatRate, "0"]);
  if (fields.purpose && draft.purpose.trim()) {
    edits.push([fields.purpose, draft.purpose.trim()]);
  }
  const nameField = entity.fields.find((field) => isEntityNameField(field));
  if (nameField && draft.name.trim()) {
    edits.push([nameField.id, draft.name.trim()]);
  }
  const amountField = ddsAmountField(fields);
  if (amountField && draft.amount.trim()) {
    edits.push([amountField, draft.amount.trim()]);
  }
  for (const [fieldId, value] of edits) {
    values = editOperationField({
      entity,
      values,
      fieldId,
      value,
      entities: ctx.entities,
    });
  }

  const anchorFieldId = amountField && draft.amount.trim() ? amountField : null;
  return input.stored
    ? withSoftFilledFormulas({ entity, ctx, values, recordId, anchorFieldId })
    : prepareNewOperationValues({
        entity,
        ctx,
        values,
        recordId,
        anchorFieldId,
        currentUserRecordId: input.currentUserRecordId,
      });
}

/**
 * Field values of the two operations of a transfer, in the order the server
 * expects them (withdrawal, receipt).
 */
export function buildTransferLegs(input: BuildTransferInput): {
  expense: Record<string, string>;
  income: Record<string, string>;
} {
  return {
    expense: legValues(input, "expense"),
    income: legValues(input, "income"),
  };
}
