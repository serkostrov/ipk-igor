import {
  getEntityListOptions,
  getEntityRecordTitle,
  getEntityLinkedRecords,
  getEntityRelationTargetId,
  getEntityTimelineSetup,
  getRecordFieldIds,
  isEntityDaysCountStoredValue,
  parseEntityDecimal,
  resolveEntityListFieldOptions,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import { extractIsoDate } from "@/shared/lib/business-days";
import {
  firstRelationId,
  readNumber,
  readRaw,
} from "../../deal-card/model/deal-data";
import {
  configuredField,
  readConfiguredDdsDirection,
  readConfiguredIds,
} from "../../deal-card/model/contract-payment-settings";
import { roundMoney } from "../../deal-card/model/calculations";
import { type PaymentCalendarSources } from "../match";
import { resolveAmountWithoutVat } from "./amounts";
import { readDaysCountPeriod } from "./days-period";
import type {
  CalendarReceipt,
  CalendarRequest,
  CalendarStage,
  DaysKind,
  RecordRef,
} from "./types";

const NOT_FOUND = "Запись не найдена";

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

function days(value: number | null): number {
  return Math.max(0, Math.round(value ?? 0));
}

function parseVatRateLabel(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (/без\s*ндс/i.test(trimmed)) return 0;
  const value = parseEntityDecimal(trimmed.replace(/%/g, ""));
  return Number.isFinite(value) ? value : null;
}

/** Reads VAT rate from either a numeric/formula field or a list field (`"22"`, `"без НДС"`, legacy numeric strings). */
function readVatRate(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField | null,
): number | null {
  if (!field) return null;
  if (field.type !== "list") {
    return readNumber(ctx, entity, record, field);
  }
  const raw = (record.values[field.id] ?? "").trim();
  if (!raw) return null;
  const option = getEntityListOptions(
    resolveEntityListFieldOptions(field, ctx.entities),
    raw,
  )[0];
  return parseVatRateLabel(option ? option.name : raw);
}

type DaysPeriod = { days: number; kind: DaysKind };

/**
 * Prefer `daysCount` `{days, kind}`; fall back to legacy number + configured
 * list option ID (strictly by ID, no Russian title matching).
 */
function readPeriod(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord | undefined,
  daysField: EntityField | null,
  kindField: EntityField | null,
  businessOptionId: string | undefined,
): DaysPeriod | null {
  if (!record || !daysField) return null;
  const raw = record.values[daysField.id];
  if (daysField.type === "daysCount" || isEntityDaysCountStoredValue(raw)) {
    return readDaysCountPeriod(raw);
  }
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  const amount = days(readNumber(ctx, entity, record, daysField));
  let kind: DaysKind = "calendar";
  if (kindField && businessOptionId) {
    const selected = readConfiguredIds(ctx, entity, record, kindField);
    if (selected.includes(businessOptionId)) {
      kind = "business";
    }
  }
  return { days: amount, kind };
}

function readStages(
  ctx: EntityValueContext,
  sources: PaymentCalendarSources,
): CalendarStage[] {
  const { stage: entity, contract, deal, details, article, settings } = sources;
  if (!entity || !details) return [];
  const stage = settings.stage;
  const fields = {
    start: configuredField(entity, stage.start),
    end: configuredField(entity, stage.end),
    order: configuredField(entity, stage.order),
    gross: configuredField(entity, stage.gross),
    net: configuredField(entity, stage.net),
    vat: configuredField(entity, stage.vat),
    rate: configuredField(entity, stage.rate),
    acceptance: configuredField(entity, stage.acceptance),
    acceptanceKind: configuredField(entity, stage.acceptanceKind),
  };
  const payment = settings.details;
  const detailFields = {
    advanceNet: configuredField(details, payment.advanceNet),
    advanceGross: configuredField(details, payment.advanceGross),
    advanceDate: configuredField(details, payment.advanceDate),
    acceptance: configuredField(details, payment.acceptance),
    acceptanceKind: configuredField(details, payment.acceptanceKind),
    deferral: configuredField(details, payment.deferral),
    deferralKind: configuredField(details, payment.deferralKind),
  };

  const setup = sources.dds ? getEntityTimelineSetup(sources.dds) : null;
  const articleMovement = configuredField(
    article,
    settings.dds.articleDirection,
  );
  const articleActivity = configuredField(
    article,
    setup?.clusterFieldId ?? undefined,
  );
  const clientArticles = article
    ? ctx
        .getRecords(article.id)
        .filter((record) => settings.planArticles.includes(record.id))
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
  const bindings = [settings.stage, settings.contract, settings.deal];
  const articleFields = owners.map((owner, i) =>
    configuredField(owner, bindings[i]?.planArticle),
  );
  const activityFields = owners.map((owner, i) =>
    configuredField(owner, bindings[i]?.activity),
  );
  const stageContract = configuredField(entity, stage.contract);
  const contractDeal = configuredField(contract, settings.contract.deal);
  const links = {
    legal: [
      null,
      configuredField(contract, settings.contract.legal),
      configuredField(deal, settings.deal.legal),
    ],
    counterparty: [
      null,
      configuredField(contract, settings.contract.counterparty),
      configuredField(deal, settings.deal.counterparty),
    ],
  };

  return ctx.getRecords(entity.id).map((record): CalendarStage => {
    const order = readConfiguredIds(ctx, entity, record, fields.order)[0];
    // Without a payment order the whole stage is due after its end, as the
    // details formulas treat an empty advance.
    const condition =
      order === settings.order.advance
        ? "advance"
        : order === settings.order.mixed
          ? "advance-postpay"
          : "postpay";
    const [detail] = getEntityLinkedRecords(
      ctx,
      details.id,
      payment.stage,
      record.id,
    );
    const contractRef = readRef(ctx, record, stageContract);
    const contractRecord =
      contract && contractRef?.entityId === contract.id
        ? ctx.getRecord(contract.id, contractRef.id)
        : undefined;
    const dealRef = contractRecord
      ? readRef(ctx, contractRecord, contractDeal)
      : null;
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
      readConfiguredIds(ctx, article, articleRecord, articleMovement).includes(
        settings.dds.expense,
      );
    const activityId = outgoing ? null : inheritedId(activityFields);
    const resolvedArticleId =
      (outgoing ? null : articleId) ??
      (activityId
        ? (clientArticlesByActivity.get(activityId) ?? null)
        : defaultArticleId);
    const number = (target: EntityField | null) =>
      readNumber(ctx, entity, record, target);
    const rate = readVatRate(ctx, entity, record, fields.rate);
    const withoutVat = number(fields.net);
    const withVat = number(fields.gross);
    const vat = number(fields.vat);
    const cost =
      withVat ??
      (withoutVat != null
        ? roundMoney(withoutVat + (vat ?? (withoutVat * (rate ?? 0)) / 100))
        : null);
    const detailNumber = (target: EntityField | null) =>
      detail ? readNumber(ctx, details, detail, target) : null;
    const advance = detailNumber(detailFields.advanceNet);
    const acceptance =
      readPeriod(
        ctx,
        details,
        detail,
        detailFields.acceptance,
        detailFields.acceptanceKind,
        payment.businessAcceptance,
      ) ??
      readPeriod(
        ctx,
        entity,
        record,
        fields.acceptance,
        fields.acceptanceKind,
        stage.businessAcceptance,
      );
    const deferral = readPeriod(
      ctx,
      details,
      detail,
      detailFields.deferral,
      detailFields.deferralKind,
      payment.businessDays,
    );

    return {
      id: record.id,
      name: getEntityRecordTitle(ctx, entity, record),
      contract: contractRef,
      articleId: resolvedArticleId,
      activityId,
      dealId: dealRef?.id ?? null,
      legal: inherited(links.legal),
      counterparty: inherited(links.counterparty),
      startDate: readRaw(record, fields.start) || null,
      endDate: readRaw(record, fields.end) || null,
      condition,
      cost,
      costWithoutVat:
        cost != null
          ? resolveAmountWithoutVat(cost, withoutVat, vat, rate)
          : null,
      advanceAmount:
        advance == null ? null : detailNumber(detailFields.advanceGross),
      advanceAmountWithoutVat: advance,
      advancePercent: null,
      advanceDate: detail
        ? readRaw(detail, detailFields.advanceDate) || null
        : null,
      acceptanceDays: acceptance?.days ?? 0,
      acceptanceKind: acceptance?.kind ?? "calendar",
      deferralDays: deferral?.days ?? 0,
      deferralKind: deferral?.kind ?? "calendar",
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
  const { dds: entity, article, settings } = sources;
  if (!entity) return null;
  const config = settings.dds;
  const date = configuredField(entity, config.date);
  const amount = configuredField(entity, config.gross);
  const withoutVat = configuredField(entity, config.net);
  const vat = configuredField(entity, config.vat);
  const rate = configuredField(entity, config.rate);
  const links = {
    deal: configuredField(entity, config.deal),
    contract: configuredField(entity, config.contract),
    stage: configuredField(entity, config.stage),
    legal: configuredField(entity, config.legal),
    counterparty: configuredField(entity, config.counterparty),
  };

  return (record) => {
    const number = (field: EntityField | null) =>
      readNumber(ctx, entity, record, field);
    const sum = number(amount);
    return {
      direction: readConfiguredDdsDirection(
        ctx,
        config,
        entity,
        record,
        article,
      ),
      date: extractIsoDate(readRaw(record, date)),
      amount: sum,
      amountWithoutVat:
        sum == null
          ? null
          : resolveAmountWithoutVat(
              sum,
              number(withoutVat),
              number(vat),
              readVatRate(ctx, entity, record, rate),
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

/**
 * Плановые выбытия календаря: оплаты заявки, если подсущность настроена,
 * иначе сами заявки (стенд без миграции оплат).
 */
export function collectPaymentCalendarRequests(
  ctx: EntityValueContext,
  sources: PaymentCalendarSources,
): CalendarRequest[] {
  if (sources.payment && sources.settings.payment?.date) {
    return collectPaymentCalendarPayments(ctx, sources);
  }
  return collectPaymentCalendarRequestRows(ctx, sources);
}

function collectPaymentCalendarPayments(
  ctx: EntityValueContext,
  sources: PaymentCalendarSources,
): CalendarRequest[] {
  const {
    payment: entity,
    request: requestEntity,
    article,
    settings,
  } = sources;
  const config = settings.payment;
  const requestConfig = settings.request;
  if (!entity || !config || !config.date || !requestEntity || !requestConfig) {
    return [];
  }

  const dateField = configuredField(entity, config.date);
  const linkField = configuredField(entity, config.requestLink);
  if (!dateField || !linkField) return [];
  const stageField = configuredField(entity, config.stage);
  const netField = configuredField(entity, config.net);
  const grossField = configuredField(entity, config.gross);
  const vatField = configuredField(entity, config.vat);
  const articleField = configuredField(requestEntity, requestConfig.article);
  const rateField = configuredField(requestEntity, requestConfig.rate);
  const legalField = configuredField(requestEntity, requestConfig.legal);
  const counterpartyField = configuredField(
    requestEntity,
    requestConfig.counterparty,
  );
  const contractField = configuredField(requestEntity, requestConfig.contract);
  const dealField = configuredField(requestEntity, requestConfig.deal);
  const contractStageField = configuredField(
    requestEntity,
    requestConfig.contractStage,
  );

  const setup = sources.dds ? getEntityTimelineSetup(sources.dds) : null;
  const articleMovement = configuredField(
    article,
    settings.dds.articleDirection,
  );
  const articleActivity = configuredField(
    article,
    setup?.clusterFieldId ?? undefined,
  );

  const planStages =
    config.planStages.length > 0 ? config.planStages : requestConfig.planStages;
  const paidStages =
    config.paidStages.length > 0 ? config.paidStages : requestConfig.paidStages;
  const planSet = new Set(planStages);
  const paidSet = new Set(paidStages);
  const allowedStages = new Set([...planSet, ...paidSet]);

  const result: CalendarRequest[] = [];
  for (const record of ctx.getRecords(entity.id)) {
    const dueDate = extractIsoDate(readRaw(record, dateField));
    if (!dueDate) continue;

    const stageOpt = stageField
      ? readConfiguredIds(ctx, entity, record, stageField)[0]
      : undefined;
    if (allowedStages.size > 0 && (!stageOpt || !allowedStages.has(stageOpt))) {
      continue;
    }

    const requestId = firstRelationId(record, linkField);
    const requestRecord = requestId
      ? ctx.getRecord(requestEntity.id, requestId)
      : null;
    if (!requestRecord) continue;

    const num = (field: EntityField | null) =>
      readNumber(ctx, entity, record, field);
    const rate = readVatRate(ctx, requestEntity, requestRecord, rateField);
    const net = num(netField);
    const gross = num(grossField);
    const vat = num(vatField);
    const amount =
      gross ??
      (net != null
        ? roundMoney(net + (vat ?? (net * (rate ?? 0)) / 100))
        : null);
    if (amount == null || amount <= 0) continue;

    const articleId = firstRelationId(requestRecord, articleField);
    const articleRecord =
      article && articleId ? ctx.getRecord(article.id, articleId) : null;
    const isIncomeArticle =
      article &&
      articleRecord &&
      readConfiguredIds(ctx, article, articleRecord, articleMovement).includes(
        settings.dds.income,
      );
    const activityId =
      article && articleRecord && articleActivity
        ? (getRecordFieldIds(ctx, article, articleRecord, articleActivity)[0] ??
          null)
        : null;

    result.push({
      id: record.id,
      name: getEntityRecordTitle(ctx, entity, record),
      dueDate,
      direction: isIncomeArticle ? "income" : "expense",
      articleId,
      activityId,
      contract: readRef(ctx, requestRecord, contractField),
      dealId: firstRelationId(requestRecord, dealField),
      linkedStageId: firstRelationId(requestRecord, contractStageField),
      legal: readRef(ctx, requestRecord, legalField),
      counterparty: readRef(ctx, requestRecord, counterpartyField),
      amount: roundMoney(amount),
      amountWithoutVat: resolveAmountWithoutVat(amount, net, vat, rate),
      paid: Boolean(stageOpt && paidSet.has(stageOpt)),
      entityId: entity.id,
    });
  }
  return result;
}

/** Утверждённые заявки на оплату с заполненной согласованной плановой датой. */
function collectPaymentCalendarRequestRows(
  ctx: EntityValueContext,
  sources: PaymentCalendarSources,
): CalendarRequest[] {
  const { request: entity, article, settings } = sources;
  const config = settings.request;
  if (!entity || !config || !config.date) return [];

  const dateField = configuredField(entity, config.date);
  if (!dateField) return [];
  const stageField = configuredField(entity, config.stage);
  const articleField = configuredField(entity, config.article);
  const netField = configuredField(entity, config.net);
  const grossField = configuredField(entity, config.gross);
  const vatField = configuredField(entity, config.vat);
  const rateField = configuredField(entity, config.rate);
  const legalField = configuredField(entity, config.legal);
  const counterpartyField = configuredField(entity, config.counterparty);
  const contractField = configuredField(entity, config.contract);
  const dealField = configuredField(entity, config.deal);
  const contractStageField = configuredField(entity, config.contractStage);

  const setup = sources.dds ? getEntityTimelineSetup(sources.dds) : null;
  const articleMovement = configuredField(
    article,
    settings.dds.articleDirection,
  );
  const articleActivity = configuredField(
    article,
    setup?.clusterFieldId ?? undefined,
  );

  const planSet = new Set(config.planStages);
  const paidSet = new Set(config.paidStages);
  const allowedStages = new Set([...planSet, ...paidSet]);

  const result: CalendarRequest[] = [];
  for (const record of ctx.getRecords(entity.id)) {
    const dueDate = extractIsoDate(readRaw(record, dateField));
    if (!dueDate) continue;

    const stageOpt = stageField
      ? readConfiguredIds(ctx, entity, record, stageField)[0]
      : undefined;
    if (allowedStages.size > 0 && (!stageOpt || !allowedStages.has(stageOpt))) {
      continue;
    }

    const num = (field: EntityField | null) =>
      readNumber(ctx, entity, record, field);
    const rate = readVatRate(ctx, entity, record, rateField);
    const net = num(netField);
    const gross = num(grossField);
    const vat = num(vatField);
    const amount =
      gross ??
      (net != null
        ? roundMoney(net + (vat ?? (net * (rate ?? 0)) / 100))
        : null);
    if (amount == null || amount <= 0) continue;

    const articleId = firstRelationId(record, articleField);
    const articleRecord =
      article && articleId ? ctx.getRecord(article.id, articleId) : null;
    const isIncomeArticle =
      article &&
      articleRecord &&
      readConfiguredIds(ctx, article, articleRecord, articleMovement).includes(
        settings.dds.income,
      );
    const activityId =
      article && articleRecord && articleActivity
        ? (getRecordFieldIds(ctx, article, articleRecord, articleActivity)[0] ??
          null)
        : null;

    result.push({
      id: record.id,
      name: getEntityRecordTitle(ctx, entity, record),
      dueDate,
      direction: isIncomeArticle ? "income" : "expense",
      articleId,
      activityId,
      contract: readRef(ctx, record, contractField),
      dealId: firstRelationId(record, dealField),
      linkedStageId: firstRelationId(record, contractStageField),
      legal: readRef(ctx, record, legalField),
      counterparty: readRef(ctx, record, counterpartyField),
      amount: roundMoney(amount),
      amountWithoutVat: resolveAmountWithoutVat(amount, net, vat, rate),
      paid: Boolean(stageOpt && paidSet.has(stageOpt)),
      entityId: entity.id,
    });
  }
  return result;
}

/** Stages only (used when DDS fact receipts come from `payment_calendar_dds_fact`). */
export function collectPaymentCalendarStages(
  ctx: EntityValueContext,
  sources: PaymentCalendarSources,
): CalendarStage[] {
  return readStages(ctx, sources);
}

/** Everything the calendar needs, read synchronously from the value context. */
export function collectPaymentCalendarData(
  ctx: EntityValueContext,
  sources: PaymentCalendarSources,
): {
  stages: CalendarStage[];
  receipts: CalendarReceipt[];
  requests: CalendarRequest[];
} {
  return {
    stages: readStages(ctx, sources),
    receipts: readReceipts(ctx, sources),
    requests: collectPaymentCalendarRequests(ctx, sources),
  };
}
