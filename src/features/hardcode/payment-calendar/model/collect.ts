import {
  getEntityRecordTitle,
  getEntityTimelineSetup,
  getRecordFieldIds,
  resolveEntityFieldSource,
  type Entity,
  getEntityRelationTargetId,
  type EntityField,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import { extractIsoDate } from "@/shared/lib/business-days";
import {
  firstRelationId,
  readNumber,
  readRaw,
  readText,
} from "../../deal-card/model/deal-data";
import { roundMoney } from "../../deal-card/model/calculations";
import {
  findNamedField,
  findRelationTo,
  getCalendarArticleGroupField,
  type PaymentCalendarSources,
} from "../match";
import { resolveAmountWithoutVat } from "./amounts";
import type {
  CalendarReceipt,
  CalendarStage,
  DaysKind,
  PaymentCondition,
  RecordRef,
} from "./types";

const NOT_FOUND = "Запись не найдена";
const MOVEMENT_NAMES = ["Тип движения", "Движение", "Вид движения"] as const;
const INCOME_MARKERS = ["поступ", "приход", "доход"] as const;
const EXPENSE_MARKERS = ["выбыти", "расход", "затрат"] as const;

/**
 * Record behind a relation value. The field's declared target wins; otherwise
 * the global id index is used, so the label and link stay right even when the
 * relation points at an entity other than the one matched by name.
 */
function resolveRelated(
  ctx: EntityValueContext,
  field: EntityField,
  id: string,
) {
  const targetId = getEntityRelationTargetId(field);
  const target = targetId ? ctx.entityById.get(targetId) : undefined;
  const record = targetId ? ctx.getRecord(targetId, id) : undefined;
  if (target && record) return { entity: target, record };
  return ctx.recordById.get(id);
}

function readRef(
  ctx: EntityValueContext,
  record: EntityRecord,
  field: EntityField | null,
): RecordRef | null {
  const id = field ? firstRelationId(record, field) : null;
  if (!field || !id) return null;
  const owner = resolveRelated(ctx, field, id);
  return owner
    ? {
        id,
        name: getEntityRecordTitle(ctx, owner.entity, owner.record),
        entityId: owner.entity.id,
      }
    : { id, name: NOT_FOUND, entityId: null };
}

function parseCondition(text: string): PaymentCondition {
  const value = text.toLocaleLowerCase("ru");
  if (!value.includes("аванс")) return "postpay";
  return value.includes("постоплат") ? "advance-postpay" : "advance";
}

function parseDaysKind(text: string): DaysKind {
  return text.toLocaleLowerCase("ru").includes("рабоч")
    ? "business"
    : "calendar";
}

function days(value: number | null): number {
  return Math.max(0, Math.round(value ?? 0));
}

/** A named receipt article wins; an unlabelled relation is safe only if unique. */
function planArticleField(
  owner: Entity | null,
  article: Entity | null,
  entities: readonly Entity[],
) {
  if (!owner || !article) return null;
  const fields = owner.fields.filter((field) => {
    const source = resolveEntityFieldSource(owner, field, entities);
    return source && getEntityRelationTargetId(source.field) === article.id;
  });
  return (
    findNamedField({ ...owner, fields }, [
      "Статья планового поступления",
      "Статья поступления",
      "Статья ДДС",
      "Статья",
    ]) ??
    (fields.length === 1 && !/расход|выбыти|затрат/i.test(fields[0]!.name)
      ? fields[0]!
      : null)
  );
}

function readStages(
  ctx: EntityValueContext,
  sources: PaymentCalendarSources,
): CalendarStage[] {
  const {
    stage: entity,
    contract,
    deal,
    legal,
    counterparty,
    article,
  } = sources;
  if (!entity) return [];
  const field = (names: readonly string[]) => findNamedField(entity, names);
  const columns = {
    start: field(["Дата начала"]),
    end: field(["Дата окончания"]),
    order: field(["Порядок оплаты"]),
    costWithVat: field(["Сумма по этапу (с НДС)", "Сумма с НДС"]),
    cost: field(["Сумма по этапу (без НДС)", "Сумма без НДС"]),
    vat: field(["Сумма НДС", "НДС"]),
    rate: findNamedField(entity, ["Ставка НДС"], ["number"]),
    advance: field(["Сумма аванса без НДС", "Сумма аванса (без НДС)"]),
    advancePercent: field(["Процент аванса", "Аванс, %"]),
    advanceDate: field(["Дата аванса"]),
    acceptance: field(["Срок приёмки, дней", "Срок приемки, дней"]),
    acceptanceKind: field(["Тип срока приёмки", "Тип срока приемки"]),
    deferral: field(["Отсрочка по договору, дней", "Отсрочка, дней"]),
    deferralKind: field(["Тип отсрочки, дни", "Тип отсрочки"]),
  };

  // Links are found by their target entity (created in the entity settings),
  // names only break ties between several relations to the same entity.
  const setup = sources.dds ? getEntityTimelineSetup(sources.dds) : null;
  const articleMovement =
    article?.fields.find((field) => field.id === setup?.splitFieldId) ??
    findNamedField(article, MOVEMENT_NAMES);
  const articleActivity =
    article?.fields.find((field) => field.id === setup?.clusterFieldId) ??
    findNamedField(article, ["Вид деятельности", "Деятельность"]);
  const clientArticles = article
    ? ctx
        .getRecords(article.id)
        .filter(
          (record) =>
            /^поступлени[ея] от клиентов$/iu.test(
              getEntityRecordTitle(ctx, article, record).trim(),
            ) &&
            !/расход|выбыти/iu.test(
              readText(ctx, article, record, articleMovement),
            ),
        )
    : [];
  const defaultArticleId =
    clientArticles.length === 1 ? clientArticles[0]!.id : null;
  const clientArticlesByActivity = new Map<string, string | null>();
  if (article && articleActivity) {
    for (const record of clientArticles) {
      for (const activityId of getRecordFieldIds(
        ctx,
        article,
        record,
        articleActivity,
      )) {
        clientArticlesByActivity.set(
          activityId,
          clientArticlesByActivity.has(activityId) ? null : record.id,
        );
      }
    }
  }
  const owners = [entity, contract, deal];
  const articleFields = owners.map((owner) =>
    planArticleField(owner, article, ctx.entities),
  );
  const activityFields = owners.map((owner) =>
    findNamedField(
      owner,
      ["Вид деятельности", "Деятельность"],
      ["list", "relation", "lookup", "belonging"],
    ),
  );
  const stageContract = findRelationTo(entity, contract, ["Договор"]);
  const stageDeal = findRelationTo(entity, deal, ["Сделка"]);
  const contractDeal = findRelationTo(contract, deal, ["Сделка"]);
  const links = {
    legal: [
      findRelationTo(entity, legal, ["Юрлицо"]),
      findRelationTo(contract, legal, ["Юрлицо"]),
      findRelationTo(deal, legal, ["Юрлицо"]),
    ],
    counterparty: [
      findRelationTo(entity, counterparty, ["Контрагент"]),
      findRelationTo(contract, counterparty, ["Контрагент"]),
      findRelationTo(deal, counterparty, ["Контрагент"]),
    ],
  };

  return ctx.getRecords(entity.id).map((record) => {
    const contractRef = readRef(ctx, record, stageContract);
    const contractRecord =
      contract && contractRef?.entityId === contract.id
        ? ctx.getRecord(contract.id, contractRef.id)
        : undefined;
    const dealRef =
      readRef(ctx, record, stageDeal) ??
      (contractRecord ? readRef(ctx, contractRecord, contractDeal) : null);
    const dealRecord =
      deal && dealRef?.entityId === deal.id
        ? ctx.getRecord(deal.id, dealRef.id)
        : undefined;

    const holders = [record, contractRecord, dealRecord];
    // Stage → contract → deal: the nearest record that has the link wins.
    const inherited = (fields: ReadonlyArray<EntityField | null>) => {
      for (const [index, link] of fields.entries()) {
        const holder = holders[index];
        const ref = holder ? readRef(ctx, holder, link) : null;
        if (ref) return ref;
      }
      return null;
    };

    function inheritedId(fields: readonly (EntityField | null)[]) {
      for (const [index, field] of fields.entries()) {
        const owner = owners[index];
        const holder = holders[index];
        if (!holder || !owner || !field) continue;
        const ids = getRecordFieldIds(ctx, owner, holder, field);
        if (ids.length) return ids.length === 1 ? ids[0]! : null;
      }
      return null;
    }

    const articleId = inheritedId(articleFields);
    const articleRecord =
      article && articleId ? ctx.getRecord(article.id, articleId) : null;
    const outgoing =
      article &&
      articleRecord &&
      /расход|выбыти/iu.test(
        readText(ctx, article, articleRecord, articleMovement),
      );
    const activityId = outgoing ? null : inheritedId(activityFields);
    const resolvedArticleId =
      (outgoing ? null : articleId) ??
      (activityId
        ? (clientArticlesByActivity.get(activityId) ?? null)
        : defaultArticleId);
    const number = (target: EntityField | null) =>
      readNumber(ctx, entity, record, target);
    const rate = number(columns.rate);
    const vatFactor = 1 + (rate ?? 0) / 100;
    const withoutVat = number(columns.cost);
    const withVat = number(columns.costWithVat);
    const cost =
      withVat ??
      (withoutVat != null ? roundMoney(withoutVat * vatFactor) : null);
    const advance = number(columns.advance);

    return {
      id: record.id,
      name: getEntityRecordTitle(ctx, entity, record),
      contract: contractRef,
      articleId: resolvedArticleId,
      activityId,
      dealId: dealRef?.id ?? null,
      legal: inherited(links.legal),
      counterparty: inherited(links.counterparty),
      startDate: readRaw(record, columns.start) || null,
      endDate: readRaw(record, columns.end) || null,
      condition: parseCondition(readText(ctx, entity, record, columns.order)),
      cost,
      costWithoutVat:
        cost != null && (withVat != null || rate != null)
          ? resolveAmountWithoutVat(cost, withoutVat, number(columns.vat), rate)
          : null,
      advanceAmount: advance != null ? roundMoney(advance * vatFactor) : null,
      advanceAmountWithoutVat: rate != null ? advance : null,
      advancePercent: number(columns.advancePercent),
      advanceDate: readRaw(record, columns.advanceDate) || null,
      acceptanceDays: days(number(columns.acceptance)),
      acceptanceKind: parseDaysKind(
        readText(ctx, entity, record, columns.acceptanceKind),
      ),
      deferralDays: days(number(columns.deferral)),
      deferralKind: parseDaysKind(
        readText(ctx, entity, record, columns.deferralKind),
      ),
    };
  });
}

export type DdsOperationDraft = {
  direction: "income" | "expense" | null;
  date: string | null;
  amount: number | null;
  amountWithoutVat: number | null;
  dealId: string | null;
  contractId: string | null;
  stageId: string | null;
  legalId: string | null;
  counterpartyId: string | null;
};

/**
 * Reader of a ДДС operation (a stored record or unsaved form values wrapped in
 * a record). Movement «Поступление» / «Приход» / «Доход» marks an income.
 */
export function createDdsOperationReader(
  ctx: EntityValueContext,
  sources: PaymentCalendarSources,
): ((record: EntityRecord) => DdsOperationDraft) | null {
  const { dds: entity, deal, contract, stage, legal, counterparty } = sources;
  const { article } = sources;
  if (!entity) return null;
  const setup = getEntityTimelineSetup(entity);
  const movement = findNamedField(entity, MOVEMENT_NAMES);
  const articleMovement =
    article?.fields.find((field) => field.id === setup?.splitFieldId) ??
    findNamedField(article, MOVEMENT_NAMES);
  const articleLink =
    getCalendarArticleGroupField(entity, article, setup, ctx.entities) ??
    findRelationTo(entity, article, ["Статья"]);
  const date = findNamedField(entity, ["Дата"]);
  const amount = findNamedField(entity, ["Сумма с НДС", "Сумма", "С НДС"]);
  const withoutVat = findNamedField(entity, [
    "Сумма без НДС",
    "Сумма (без НДС)",
    "Без НДС",
  ]);
  const vat = findNamedField(entity, ["Сумма НДС", "НДС"]);
  const rate = findNamedField(entity, ["Ставка НДС", "НДС, %"]);
  const links = {
    deal: findRelationTo(entity, deal, ["Сделка"]),
    contract: findRelationTo(entity, contract, ["Договор"]),
    stage: findRelationTo(entity, stage, ["Этап по договору", "Этап"]),
    legal: findRelationTo(entity, legal, ["Юрлицо"]),
    counterparty: findRelationTo(entity, counterparty, ["Контрагент"]),
  };

  // Movement lives on the operation, or on its article when the operation
  // itself has none.
  const readDirection = (
    record: EntityRecord,
  ): DdsOperationDraft["direction"] => {
    let text = readText(ctx, entity, record, movement);
    if (!text && article && articleMovement && articleLink) {
      const articleId = getRecordFieldIds(ctx, entity, record, articleLink)[0];
      const articleRecord = articleId
        ? ctx.getRecord(article.id, articleId)
        : undefined;
      if (articleRecord) {
        text = readText(ctx, article, articleRecord, articleMovement);
      }
    }
    const value = text.toLocaleLowerCase("ru");
    if (INCOME_MARKERS.some((marker) => value.includes(marker)))
      return "income";
    if (EXPENSE_MARKERS.some((marker) => value.includes(marker)))
      return "expense";
    return null;
  };

  return (record) => {
    const number = (field: EntityField | null) =>
      readNumber(ctx, entity, record, field);
    const sum = number(amount);
    return {
      direction: readDirection(record),
      date: extractIsoDate(readRaw(record, date)),
      amount: sum,
      amountWithoutVat:
        sum == null
          ? null
          : resolveAmountWithoutVat(
              sum,
              number(withoutVat),
              number(vat),
              number(rate),
            ),
      dealId: firstRelationId(record, links.deal),
      contractId: firstRelationId(record, links.contract),
      stageId: firstRelationId(record, links.stage),
      legalId: firstRelationId(record, links.legal),
      counterpartyId: firstRelationId(record, links.counterparty),
    };
  };
}

/** Приходные операции ДДС с датой и суммой. */
function readReceipts(
  ctx: EntityValueContext,
  sources: PaymentCalendarSources,
): CalendarReceipt[] {
  const entity = sources.dds;
  const read = createDdsOperationReader(ctx, sources);
  if (!entity || !read) return [];

  const receipts: CalendarReceipt[] = [];
  for (const record of ctx.getRecords(entity.id)) {
    const draft = read(record);
    if (
      draft.direction !== "income" ||
      !draft.date ||
      draft.amount == null ||
      draft.amount <= 0
    )
      continue;
    receipts.push({
      id: record.id,
      title: getEntityRecordTitle(ctx, entity, record),
      date: draft.date,
      amount: draft.amount,
      amountWithoutVat: draft.amountWithoutVat,
      dealId: draft.dealId,
      contractId: draft.contractId,
      stageId: draft.stageId,
      legalId: draft.legalId,
      counterpartyId: draft.counterpartyId,
    });
  }
  return receipts;
}

/** Everything the calendar needs, read synchronously from the value context. */
export function collectPaymentCalendarData(
  ctx: EntityValueContext,
  sources: PaymentCalendarSources,
): { stages: CalendarStage[]; receipts: CalendarReceipt[] } {
  return {
    stages: readStages(ctx, sources),
    receipts: readReceipts(ctx, sources),
  };
}
