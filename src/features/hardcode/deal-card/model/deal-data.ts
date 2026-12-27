import {
  formatRecordFieldValue,
  getEntityRecordTitle,
  getRecordFieldNumber,
  parseEntityDecimal,
  parseEntityRelationIds,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import { findNamedField, findRelationTo, type DealCardSources } from "../match";
import {
  configuredField,
  readConfiguredDdsDirection,
} from "./contract-payment-settings";
import {
  classifyDealExpense,
  resolveRequestAmountWithoutVat,
  sumPresent,
  type DealExpenseCategory,
  type DealManualInputs,
  type DealOverrides,
  type MoneyTriple,
} from "./calculations";
import { readDealManualInputs } from "./manual-fields";
import { DEAL_OVERRIDES_KEY, parseDealOverrides } from "./overrides";

export type DealCardRow = { id: string; title: string };

export type DealCardDeal = MoneyTriple & {
  vatRate: number | null;
  plannedHours: number | null;
  actualHours: number | null;
  /** Deal number fields feeding the calculation (see `manual-fields.ts`). */
  manual: DealManualInputs;
  /** Hand-entered values of any calculation cell. */
  overrides: DealOverrides;
};

export type DealCardContract = DealCardRow &
  MoneyTriple & { number: string; status: string };

export type DealCardAct = {
  id: string;
  rejected: boolean;
  amountWithoutVat: number | null;
  amountWithVat: number | null;
};

export type DealCardRequest = DealCardRow & {
  status: string;
  paid: boolean;
  articleName: string;
  category: DealExpenseCategory;
  desiredDate: string | null;
  amountWithoutVat: number | null;
  amountWithVat: number | null;
};

export type DealCardReceipt = DealCardRow & {
  date: string | null;
  amountWithVat: number | null;
};

export type DealCardData = {
  deal: DealCardDeal;
  contracts: DealCardContract[];
  acts: DealCardAct[];
  requests: DealCardRequest[];
  /** Paid-expense source after request split. Empty when payments are not configured. */
  payments: DealCardRequest[];
  receipts: DealCardReceipt[];
  /** Sum of all linked contracts (stage rollups); `null` without contracts. */
  contractTotals: MoneyTriple | null;
};

export function readNumber(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField | null,
): number | null {
  if (!field) return null;
  if (field.type === "text") {
    const value = parseEntityDecimal(record.values[field.id] ?? "");
    return Number.isFinite(value) ? value : null;
  }
  return getRecordFieldNumber(ctx, entity, record, field);
}

export function readText(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField | null,
): string {
  if (!field) return "";
  const value = formatRecordFieldValue(ctx, entity, record, field).trim();
  return value === "—" ? "" : value;
}

export function readRaw(
  record: EntityRecord,
  field: EntityField | null,
): string {
  return field ? (record.values[field.id] ?? "").trim() : "";
}

export function firstRelationId(
  record: EntityRecord,
  field: EntityField | null,
): string | null {
  return field
    ? (parseEntityRelationIds(record.values[field.id])[0] ?? null)
    : null;
}

function linkedTo(
  record: EntityRecord,
  field: EntityField | null,
  ids: ReadonlySet<string>,
): boolean {
  if (!field || ids.size === 0) return false;
  return parseEntityRelationIds(record.values[field.id]).some((id) =>
    ids.has(id),
  );
}

function readDeal(
  ctx: EntityValueContext,
  sources: DealCardSources,
  record: EntityRecord,
): DealCardDeal {
  const entity = sources.deal;
  const number = (names: readonly string[]) =>
    readNumber(ctx, entity, record, findNamedField(entity, names));
  return {
    withoutVat: number(["Сумма (без НДС)", "Сумма без НДС"]),
    withVat: number(["Сумма (с НДС)", "Сумма с НДС"]),
    vat: number(["Сумма НДС", "НДС"]),
    vatRate: number(["Ставка НДС"]),
    plannedHours: number(["Плановые часы"]),
    actualHours: number(["Фактические часы"]),
    manual: readDealManualInputs(sources.liveDeal, record.values),
    overrides: parseDealOverrides(record.values[DEAL_OVERRIDES_KEY]),
  };
}

function readContracts(
  ctx: EntityValueContext,
  sources: DealCardSources,
  dealId: string,
): DealCardContract[] {
  const entity = sources.contract;
  const binding = sources.paymentSettings?.contract;
  if (!entity || !binding) return [];
  const dealLink = configuredField(entity, binding.deal);
  const ids = new Set([dealId]);
  const withoutVat = configuredField(entity, binding.net);
  const withVat = configuredField(entity, binding.gross);
  const vat = configuredField(entity, binding.vat);
  const number = findNamedField(entity, ["Номер договора", "Номер"]);
  const status = findNamedField(entity, ["Стадия", "Статус"]);
  return ctx
    .getRecords(entity.id)
    .filter((record) => linkedTo(record, dealLink, ids))
    .map((record) => ({
      id: record.id,
      title: getEntityRecordTitle(ctx, entity, record),
      number: readRaw(record, number),
      status: readText(ctx, entity, record, status),
      withoutVat: readNumber(ctx, entity, record, withoutVat),
      withVat: readNumber(ctx, entity, record, withVat),
      vat: readNumber(ctx, entity, record, vat),
    }));
}

function readStageIds(
  ctx: EntityValueContext,
  sources: DealCardSources,
  contractIds: ReadonlySet<string>,
): Set<string> {
  const entity = sources.stage;
  const binding = sources.paymentSettings?.stage;
  if (!entity || !binding) return new Set();
  const contractLink = configuredField(entity, binding.contract);
  return new Set(
    ctx
      .getRecords(entity.id)
      .filter((record) => linkedTo(record, contractLink, contractIds))
      .map((record) => record.id),
  );
}

type DealLinks = {
  deal: ReadonlySet<string>;
  contracts: ReadonlySet<string>;
  stages: ReadonlySet<string>;
  projects: ReadonlySet<string>;
};

/** Acts linked to the deal directly («Сделка») or via its contract / stage. */
function readActs(
  ctx: EntityValueContext,
  sources: DealCardSources,
  links: DealLinks,
): DealCardAct[] {
  const entity = sources.act;
  if (!entity) return [];
  const dealLink = findRelationTo(entity, sources.deal, ["Сделка"]);
  const contractLink = findRelationTo(entity, sources.contract, ["Договор"]);
  const stageLink = findRelationTo(entity, sources.stage, ["Этап"]);
  const field = (names: readonly string[]) => findNamedField(entity, names);
  const status = field(["Стадия", "Статус"]);
  const withoutVat = field(["Сумма по этапу (без НДС)", "Сумма без НДС"]);
  const withVat = field(["Сумма по этапу (с НДС)", "Сумма с НДС"]);

  return ctx
    .getRecords(entity.id)
    .filter(
      (record) =>
        linkedTo(record, dealLink, links.deal) ||
        linkedTo(record, contractLink, links.contracts) ||
        linkedTo(record, stageLink, links.stages),
    )
    .map((record) => ({
      id: record.id,
      rejected: readText(ctx, entity, record, status)
        .toLocaleLowerCase("ru")
        .includes("отклон"),
      amountWithoutVat: readNumber(ctx, entity, record, withoutVat),
      amountWithVat: readNumber(ctx, entity, record, withVat),
    }));
}

function readArticle(
  ctx: EntityValueContext,
  sources: DealCardSources,
  articleId: string | null,
): { name: string; parentName: string } {
  const entity = sources.article;
  const record =
    entity && articleId ? ctx.getRecord(entity.id, articleId) : null;
  if (!entity || !record) return { name: "", parentName: "" };
  const parentId = firstRelationId(
    record,
    findRelationTo(entity, entity, ["Родительская статья"]),
  );
  const parent = parentId ? ctx.getRecord(entity.id, parentId) : undefined;
  return {
    name: getEntityRecordTitle(ctx, entity, record, ""),
    parentName: parent ? getEntityRecordTitle(ctx, entity, parent, "") : "",
  };
}

/** Requests linked to the deal directly or via its contract / stage / project. */
function readRequests(
  ctx: EntityValueContext,
  sources: DealCardSources,
  links: DealLinks,
): DealCardRequest[] {
  const entity = sources.request;
  if (!entity) return [];
  const dealLink = findRelationTo(entity, sources.deal, ["Сделка"]);
  const contractLink = findRelationTo(entity, sources.contract, ["Договор"]);
  const stageLink = findRelationTo(entity, sources.stage, ["Этап по договору"]);
  const projectLink = findRelationTo(entity, sources.project, ["Проект"]);
  const articleLink = findRelationTo(entity, sources.article, [
    "Статья затрат",
    "Статья",
  ]);
  const field = (names: readonly string[]) => findNamedField(entity, names);
  const status = field(["Стадия", "Статус"]);
  const desiredDate = field(["Желаемая дата платежа", "Дата платежа"]);
  const withoutVat = field([
    "Сумма платежа (без НДС)",
    "Сумма полатежа (без НДС)",
    "Сумма без НДС",
  ]);
  const withVat = field(["Сумма платежа (с НДС)", "Сумма с НДС"]);
  const rate = field(["Ставка НДС"]);

  return ctx
    .getRecords(entity.id)
    .filter(
      (record) =>
        linkedTo(record, dealLink, links.deal) ||
        linkedTo(record, contractLink, links.contracts) ||
        linkedTo(record, stageLink, links.stages) ||
        linkedTo(record, projectLink, links.projects),
    )
    .map((record) => {
      const article = readArticle(
        ctx,
        sources,
        firstRelationId(record, articleLink),
      );
      const statusText = readText(ctx, entity, record, status);
      const amountWithVat = readNumber(ctx, entity, record, withVat);
      return {
        id: record.id,
        title: getEntityRecordTitle(ctx, entity, record),
        status: statusText,
        paid: statusText.toLocaleLowerCase("ru").includes("оплачен"),
        articleName: article.name,
        category: classifyDealExpense(article.name, article.parentName),
        desiredDate: readRaw(record, desiredDate) || null,
        amountWithoutVat: resolveRequestAmountWithoutVat({
          withoutVat: readNumber(ctx, entity, record, withoutVat),
          withVat: amountWithVat,
          vatRate: readNumber(ctx, entity, record, rate),
        }),
        amountWithVat,
      };
    });
}

/** Payments whose parent request is linked to the deal. */
function readPayments(
  ctx: EntityValueContext,
  sources: DealCardSources,
  requests: readonly DealCardRequest[],
): DealCardRequest[] {
  const entity = sources.payment;
  const requestEntity = sources.request;
  if (!entity || !requestEntity) return [];
  const requestIds = new Set(requests.map((item) => item.id));
  if (requestIds.size === 0) return [];

  const link =
    configuredField(entity, sources.paymentSettings?.payment?.requestLink) ??
    findRelationTo(entity, requestEntity, ["Заявка на оплату"]);
  const field = (names: readonly string[]) => findNamedField(entity, names);
  const status = field(["Стадия", "Статус"]);
  const desiredDate = field([
    "Согласованная плановая дата",
    "Желаемая дата платежа",
    "Дата платежа",
  ]);
  const withoutVat = field(["Сумма платежа (без НДС)", "Сумма без НДС"]);
  const withVat = field(["Сумма платежа (с НДС)", "Сумма с НДС"]);
  const rate = field(["Ставка НДС"]);
  const articleLink = findRelationTo(requestEntity, sources.article, [
    "Статья затрат",
    "Статья",
  ]);

  return ctx
    .getRecords(entity.id)
    .filter((record) => {
      const requestId = firstRelationId(record, link);
      return Boolean(requestId && requestIds.has(requestId));
    })
    .map((record) => {
      const requestId = firstRelationId(record, link);
      const requestRecord = requestId
        ? ctx.getRecord(requestEntity.id, requestId)
        : null;
      const article = readArticle(
        ctx,
        sources,
        requestRecord ? firstRelationId(requestRecord, articleLink) : null,
      );
      const statusText = readText(ctx, entity, record, status);
      const amountWithVat = readNumber(ctx, entity, record, withVat);
      const vatRate =
        readNumber(ctx, entity, record, rate) ??
        (requestRecord
          ? readNumber(
              ctx,
              requestEntity,
              requestRecord,
              findNamedField(requestEntity, ["Ставка НДС"]),
            )
          : null);
      return {
        id: record.id,
        title: getEntityRecordTitle(ctx, entity, record),
        status: statusText,
        paid: statusText.toLocaleLowerCase("ru").includes("оплачен"),
        articleName: article.name,
        category: classifyDealExpense(article.name, article.parentName),
        desiredDate: readRaw(record, desiredDate) || null,
        amountWithoutVat: resolveRequestAmountWithoutVat({
          withoutVat: readNumber(ctx, entity, record, withoutVat),
          withVat: amountWithVat,
          vatRate,
        }),
        amountWithVat,
      };
    });
}

/** Incoming ДДС operations linked to the deal (movement «Поступление»). */
function readReceipts(
  ctx: EntityValueContext,
  sources: DealCardSources,
  dealId: string,
): DealCardReceipt[] {
  const entity = sources.dds;
  const binding = sources.paymentSettings?.dds;
  if (!entity || !binding) return [];
  const dealLink = configuredField(entity, binding.deal);
  const date = configuredField(entity, binding.date);
  const withVat = configuredField(entity, binding.gross);
  const ids = new Set([dealId]);

  const isIncome = (record: EntityRecord) =>
    readConfiguredDdsDirection(
      ctx,
      binding,
      entity,
      record,
      sources.article,
    ) === "income";

  return ctx
    .getRecords(entity.id)
    .filter((record) => linkedTo(record, dealLink, ids) && isIncome(record))
    .map((record) => ({
      id: record.id,
      title: getEntityRecordTitle(ctx, entity, record),
      date: readRaw(record, date) || null,
      amountWithVat: readNumber(ctx, entity, record, withVat),
    }));
}

function readProjectIds(
  ctx: EntityValueContext,
  sources: DealCardSources,
  dealId: string,
  contractIds: ReadonlySet<string>,
): Set<string> {
  const entity = sources.project;
  if (!entity) return new Set();
  const dealLink = findRelationTo(entity, sources.deal, ["Сделка"]);
  const contractLink = findRelationTo(entity, sources.contract, ["Договор"]);
  const ids = new Set([dealId]);
  return new Set(
    ctx
      .getRecords(entity.id)
      .filter(
        (record) =>
          linkedTo(record, dealLink, ids) ||
          linkedTo(record, contractLink, contractIds),
      )
      .map((record) => record.id),
  );
}

/**
 * Everything the deal card shows, read synchronously from the value context.
 * Callers must load the source entities first (`usePageRecordScope`).
 */
export function collectDealCardData(
  ctx: EntityValueContext,
  sources: DealCardSources,
  dealRecord: EntityRecord,
): DealCardData {
  const contracts = readContracts(ctx, sources, dealRecord.id);
  const contractIds = new Set(contracts.map((item) => item.id));
  const links: DealLinks = {
    deal: new Set([dealRecord.id]),
    contracts: contractIds,
    stages: readStageIds(ctx, sources, contractIds),
    projects: readProjectIds(ctx, sources, dealRecord.id, contractIds),
  };

  const contractTotals: MoneyTriple | null =
    contracts.length === 0
      ? null
      : {
          withoutVat: sumPresent(contracts.map((item) => item.withoutVat)),
          withVat: sumPresent(contracts.map((item) => item.withVat)),
          vat: sumPresent(contracts.map((item) => item.vat)),
        };

  const requests = readRequests(ctx, sources, links);
  return {
    deal: readDeal(ctx, sources, dealRecord),
    contracts,
    acts: readActs(ctx, sources, links),
    requests,
    payments: readPayments(ctx, sources, requests),
    receipts: readReceipts(ctx, sources, dealRecord.id),
    contractTotals,
  };
}
