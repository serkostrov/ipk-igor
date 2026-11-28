import {
  createTimelineOptionGroup,
  type TimelineGroup,
  getEntityRecordTitle,
  getRecordFieldIds,
  getTimelineRowTargetEntity,
  resolveEntityFieldSource,
  resolveEntityListFieldOptions,
  getEntityRelationTargetId,
  type Entity,
  type EntityTimelineSetup,
  type EntityValueContext,
} from "@/entities/entity";
import type { PaymentRow, ReceiptShare } from "../model/types";

type VisiblePaymentFact = {
  row: PaymentRow;
  receipts: ReceiptShare[];
};

type Payments = {
  rows: PaymentRow[];
  factRows: PaymentRow[];
};

export function groupCalendarPlans(
  ctx: EntityValueContext,
  dds: Entity,
  article: Entity | null,
  setup: EntityTimelineSetup | null,
  ddsGroups: readonly TimelineGroup[],
  rows: readonly PaymentRow[],
  facts: readonly VisiblePaymentFact[],
) {
  const groups = ddsGroups.map((group) => ({
    ...group,
    children: [...group.children],
  }));
  const byGroup = new Map<string, Payments>();
  const fallback: Payments = { rows: [], factRows: [] };
  const groupField = setup?.groupField;
  const activity = article?.fields.find(
    (field) => field.id === setup?.clusterFieldId,
  );
  const movement = article?.fields.find(
    (field) => field.id === setup?.splitFieldId,
  );
  if (
    !article ||
    !groupField ||
    !activity ||
    !movement ||
    getTimelineRowTargetEntity(dds, groupField, ctx.entities)?.id !== article.id
  ) {
    return {
      groups,
      byGroup,
      fallback: {
        rows,
        factRows: facts.map(({ row, receipts }) => ({ ...row, receipts })),
      },
    };
  }

  const isIncome = (label: string) =>
    /^(поступлени[ея]|приход|доходы?)$/iu.test(label.trim());
  const movementSource = resolveEntityFieldSource(
    article,
    movement,
    ctx.entities,
  )?.field;
  const incomeOptions = movementSource
    ? resolveEntityListFieldOptions(movementSource, ctx.entities).filter(
        (option) => isIncome(option.name),
      )
    : [];
  const activitySource = resolveEntityFieldSource(
    article,
    activity,
    ctx.entities,
  )?.field;
  const activityOptions = new Set(
    activitySource &&
      resolveEntityListFieldOptions(activitySource, ctx.entities).map(
        (option) => option.id,
      ),
  );
  const activityTarget =
    activitySource && getEntityRelationTargetId(activitySource);
  const ensureBranch = (activityId: string, movementId: string) => {
    let parent = groups.find(
      (group) => group.kind === "cluster" && group.optionId === activityId,
    );
    parent ??= createTimelineOptionGroup(
      ctx,
      article,
      activity,
      "cluster",
      activityId,
      "",
      0,
    );
    let income = parent.children.find(
      (group) => group.kind === "split" && group.optionId === movementId,
    );
    income ??= createTimelineOptionGroup(
      ctx,
      article,
      movement,
      "split",
      movementId,
      parent.key + "/",
      1,
    );
    if (!isIncome(income.label)) return fallback;
    if (!groups.includes(parent)) groups.push(parent);
    if (!parent.children.includes(income)) parent.children.push(income);
    const payments = byGroup.get(income.key) ?? {
      rows: [],
      factRows: [],
    };
    byGroup.set(income.key, payments);
    return payments;
  };
  const byArticle = new Map<string, Payments>();
  const articleBranch = (id: string) => {
    const cached = byArticle.get(id);
    if (cached) return cached;
    const record = ctx.getRecord(article.id, id);
    if (!record) return fallback;
    const activities = getRecordFieldIds(ctx, article, record, activity);
    const movements = getRecordFieldIds(ctx, article, record, movement);
    const result =
      activities.length === 1 && movements.length === 1
        ? ensureBranch(activities[0]!, movements[0]!)
        : fallback;
    byArticle.set(id, result);
    return result;
  };

  const receiptBranch = (receiptId: string) => {
    const record = ctx.getRecord(dds.id, receiptId);
    const ids = record ? getRecordFieldIds(ctx, dds, record, groupField) : [];
    return ids.length === 1 ? articleBranch(ids[0]!) : fallback;
  };

  // Stage plans used the client-receipt article automatically in the old calendar.
  const clientArticles = ctx
    .getRecords(article.id)
    .filter(
      (record) =>
        getEntityRecordTitle(ctx, article, record)
          .trim()
          .toLocaleLowerCase("ru") === "поступления от клиентов",
    );
  const clientArticle = clientArticles.length === 1 ? clientArticles[0] : null;

  function paymentBranch(row: PaymentRow): Payments {
    const { articleId, activityId } = row.stage;
    if (articleId) return articleBranch(articleId);
    if (activityId) {
      const hasActivity =
        activityOptions.has(activityId) ||
        (activityTarget && ctx.getRecord(activityTarget, activityId));
      return hasActivity && incomeOptions.length === 1
        ? ensureBranch(activityId, incomeOptions[0]!.id)
        : fallback;
    }

    const linkedBranches = new Set(
      row.receipts.map((share) => receiptBranch(share.receiptId)),
    );
    linkedBranches.delete(fallback);
    if (linkedBranches.size === 1) return [...linkedBranches][0]!;
    return clientArticle ? articleBranch(clientArticle.id) : fallback;
  }

  const planBranches = new Map<string, Payments>();
  for (const row of rows) {
    const branch = paymentBranch(row);
    branch.rows.push(row);
    planBranches.set(row.key, branch);
  }
  for (const { row, receipts } of facts) {
    const branch = planBranches.get(row.key) ?? paymentBranch(row);
    branch.factRows.push({ ...row, receipts });
  }
  return { groups, byGroup, fallback };
}
