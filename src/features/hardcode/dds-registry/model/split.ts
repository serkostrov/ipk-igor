/**
 * «Разбить сумму»: parts (full operations) that replace their source. Pure
 * builders of the parts' field values — every part starts from the source's
 * values and takes its own amount, article and the other split details.
 */

import {
  parseEntityRelationIds,
  serializeEntityRelationIds,
  type Entity,
  type EntityValueContext,
} from "@/entities/entity";
import type { DdsOperationValues } from "./types";
import {
  ddsAmountField,
  editOperationField,
  splitKopecksEvenly,
  toKopecks,
  withSoftFilledFormulas,
  type DdsOperationFields,
} from "./operation-values";

/** What the split dialog collects for one part. */
export type DdsSplitPartDraft = {
  /** Text of the amount field. */
  amount: string;
  articleId: string;
  /** Option id of the operation's own direction (empty — follows the article). */
  movement: string;
  counterpartyId: string;
  projectId: string;
  /** The part's title; it starts as the title of its source. */
  name: string;
  rbpMonths: string;
};

export const SPLIT_MIN_PARTS = 2;
export const SPLIT_MAX_PARTS = 20;

function firstId(value: string | undefined): string {
  return parseEntityRelationIds(value)[0] ?? "";
}

/** The dialog state of a stored operation (a source or one of its parts). */
export function splitPartDraftFromValues(input: {
  values: Record<string, string>;
  fields: DdsOperationFields;
  amountFieldId: string | null;
  nameFieldId: string | null;
}): DdsSplitPartDraft {
  const { values, fields } = input;
  return {
    amount: input.amountFieldId ? (values[input.amountFieldId] ?? "") : "",
    articleId: fields.article ? firstId(values[fields.article]) : "",
    movement: fields.movement ? firstId(values[fields.movement]) : "",
    counterpartyId: fields.counterparty
      ? firstId(values[fields.counterparty])
      : "",
    projectId: fields.project ? firstId(values[fields.project]) : "",
    name: input.nameFieldId ? (values[input.nameFieldId] ?? "") : "",
    rbpMonths: fields.rbpMonths ? (values[fields.rbpMonths] ?? "") : "",
  };
}

/**
 * Starting state of the dialog: the stored parts when the operation is
 * already split, else the source amount cut in two.
 */
export function initialSplitDraft(input: {
  source: DdsOperationValues;
  parts: DdsOperationValues[];
  fields: DdsOperationFields;
  nameFieldId: string | null;
}): DdsSplitPartDraft[] {
  const amountFieldId = ddsAmountField(input.fields);
  if (input.parts.length > 0) {
    return input.parts.map((part) =>
      splitPartDraftFromValues({
        values: part.values,
        fields: input.fields,
        amountFieldId,
        nameFieldId: input.nameFieldId,
      }),
    );
  }
  return splitKopecksEvenly(
    toKopecks(amountFieldId ? input.source.values[amountFieldId] : null),
    SPLIT_MIN_PARTS,
  ).map((amount) => ({
    ...splitPartDraftFromValues({
      values: input.source.values,
      fields: input.fields,
      amountFieldId,
      nameFieldId: input.nameFieldId,
    }),
    amount: (amount / 100).toFixed(2).replace(".", ","),
  }));
}

/** The sum of the parts, in kopecks. */
export function splitDraftSum(parts: readonly DdsSplitPartDraft[]): number {
  return parts.reduce((sum, part) => sum + toKopecks(part.amount), 0);
}

export type SplitDraftIssue = "count" | "empty" | "article" | "remainder";

/** The first problem of the dialog state. */
export function splitDraftIssue(
  parts: readonly DdsSplitPartDraft[],
  sourceAmount: string,
): SplitDraftIssue | null {
  if (parts.length < SPLIT_MIN_PARTS || parts.length > SPLIT_MAX_PARTS) {
    return "count";
  }
  if (parts.some((part) => toKopecks(part.amount) <= 0)) return "empty";
  if (parts.some((part) => !part.articleId)) return "article";
  if (splitDraftSum(parts) !== toKopecks(sourceAmount)) return "remainder";
  return null;
}

/** Field values of one part: the source's values with the part's own details. */
export function buildSplitPartValues(input: {
  entity: Entity;
  ctx: EntityValueContext;
  fields: DdsOperationFields;
  /** The source operation's values. */
  source: Record<string, string>;
  draft: DdsSplitPartDraft;
  /** Draft id of the part — formula caches key on it. */
  recordId: string;
  nameFieldId: string | null;
}): Record<string, string> {
  const { entity, ctx, fields, draft } = input;
  let values = input.source;

  // The amount comes last so the sibling manual formulas follow it.
  const edits: Array<[fieldId: string, value: string]> = [];
  // A part is titled as its source until it is given a title of its own.
  const name = draft.name.trim();
  if (input.nameFieldId && name) {
    edits.push([input.nameFieldId, name]);
  }
  if (fields.article) edits.push([fields.article, draft.articleId]);
  if (fields.movement) edits.push([fields.movement, draft.movement]);
  if (fields.counterparty) {
    edits.push([
      fields.counterparty,
      draft.counterpartyId
        ? serializeEntityRelationIds([draft.counterpartyId])
        : "",
    ]);
  }
  if (fields.project) {
    edits.push([
      fields.project,
      draft.projectId ? serializeEntityRelationIds([draft.projectId]) : "",
    ]);
  }
  if (fields.rbpMonths) edits.push([fields.rbpMonths, draft.rbpMonths]);
  const amountField = ddsAmountField(fields);
  if (amountField) edits.push([amountField, draft.amount]);
  for (const [fieldId, value] of edits) {
    values = editOperationField({
      entity,
      values,
      fieldId,
      value,
      entities: ctx.entities,
    });
  }
  return withSoftFilledFormulas({
    entity,
    ctx,
    values,
    recordId: input.recordId,
    anchorFieldId: amountField,
  });
}

/** Field values of every part, in their order. */
export function buildSplitParts(
  input: Omit<
    Parameters<typeof buildSplitPartValues>[0],
    "draft" | "recordId"
  > & { drafts: readonly DdsSplitPartDraft[] },
): Record<string, string>[] {
  return input.drafts.map((draft, index) =>
    buildSplitPartValues({
      ...input,
      draft,
      recordId: `record-dds-part-draft-${index + 1}`,
    }),
  );
}
