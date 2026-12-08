import {
  getEntityRecordTitle,
  getEntityLinkedRecords,
  getEntityRelationTargetId,
  getEntityTimelineSetup,
  getRecordFieldIds,
  isEntityDaysCountField,
  isEntityDaysCountStoredValue,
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

function normalizeFieldName(name: string) {
  return name.trim().toLowerCase().replaceAll("ё", "е");
}

function fieldByNames(
  entity: { fields: EntityField[] } | null | undefined,
  names: readonly string[],
) {
  if (!entity) return null;
  const wanted = new Set(names.map(normalizeFieldName));
  return (
    entity.fields.find((field) => wanted.has(normalizeFieldName(field.name))) ??
    null
  );
}

/** Fuzzy fallback when bindings / exact titles drifted after daysCount migration. */
function fieldByDayRole(
  entity: { fields: EntityField[] } | null | undefined,
  role: "acceptance" | "deferral",
) {
  if (!entity) return null;
  return (
    entity.fields.find((field) => {
      if (!isEntityDaysCountField(field) && field.type !== "number")
        return false;
      const name = normalizeFieldName(field.name);
      return role === "acceptance"
        ? name.includes("приемк")
        : name.includes("отсрочк");
    }) ?? null
  );
}

type DaysPeriod = { days: number; kind: DaysKind };

/**
 * Prefer `daysCount` `{days, kind}`; fall back to legacy number + list kind.
 * Name-matched number fields and already-stored JSON also take the new path.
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
  // New shape: declared daysCount, stored JSON, or healed name without a kind list.
  if (
    daysField.type === "daysCount" ||
    isEntityDaysCountStoredValue(raw) ||
    (isEntityDaysCountField(daysField) && !kindField)
  ) {
    return readDaysCountPeriod(raw);
  }
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  const amount = days(readNumber(ctx, entity, record, daysField));
  let kind: DaysKind = "calendar";
  if (kindField) {
    const selected = readConfiguredIds(ctx, entity, record, kindField);
    if (businessOptionId && selected.includes(businessOptionId)) {
      kind = "business";
    } else {
      const businessOption = kindField.listOptions?.find((option) =>
        /рабоч/i.test(option.name),
      );
      if (businessOption && selected.includes(businessOption.id)) {
        kind = "business";
      }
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
    acceptance:
      configuredField(details, payment.acceptance) ??
      fieldByNames(details, [
        "Приемка этапа",
        "Приёмка этапа",
        "Приемка этапа, дней",
        "Приёмка этапа, дней",
        "Срок приемки, дней",
        "Срок приёмки, дней",
      ]) ??
      fieldByDayRole(details, "acceptance"),
    acceptanceKind:
      configuredField(details, payment.acceptanceKind) ??
      fieldByNames(details, ["Тип приемки, дни", "Тип приёмки, дни"]),
    deferral:
      configuredField(details, payment.deferral) ??
      fieldByNames(details, [
        "Отсрочка по договору",
        "Отсрочка по договору, дней",
      ]) ??
      fieldByDayRole(details, "deferral"),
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
    const rate = number(fields.rate);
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
