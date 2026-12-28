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

/** Relation fields the card follows from the deal to its records. */
export type DealCardLinks = {
  contractDeal: EntityField | null;
  stageContract: EntityField | null;
  projectDeal: EntityField | null;
  projectContract: EntityField | null;
  actDeal: EntityField | null;
  actContract: EntityField | null;
  actStage: EntityField | null;
  requestDeal: EntityField | null;
  requestContract: EntityField | null;
  requestStage: EntityField | null;
  requestProject: EntityField | null;
  requestArticle: EntityField | null;
  paymentRequest: EntityField | null;
  ddsDeal: EntityField | null;
  ddsArticle: EntityField | null;
  articleParent: EntityField | null;
};

/**
 * The payment chain (contract → stage → ДДС) is bound in
 * `contract_payment_settings`; acts, requests and projects are found by name.
 */
export function resolveDealCardLinks(sources: DealCardSources): DealCardLinks {
  const settings = sources.paymentSettings;
  const { act, request, project, article } = sources;
  const ddsBinding = settings?.dds;
  return {
    contractDeal:
      sources.contract && settings
        ? configuredField(sources.contract, settings.contract.deal)
        : null,
    stageContract:
      sources.stage && settings
        ? configuredField(sources.stage, settings.stage.contract)
        : null,
    projectDeal: findRelationTo(project, sources.deal, ["Сделка"]),
    projectContract: findRelationTo(project, sources.contract, ["Договор"]),
    actDeal: findRelationTo(act, sources.deal, ["Сделка"]),
    actContract: findRelationTo(act, sources.contract, ["Договор"]),
    actStage: findRelationTo(act, sources.stage, ["Этап"]),
    requestDeal: findRelationTo(request, sources.deal, ["Сделка"]),
    requestContract: findRelationTo(request, sources.contract, ["Договор"]),
    requestStage: findRelationTo(request, sources.stage, ["Этап по договору"]),
    requestProject: findRelationTo(request, project, ["Проект"]),
    requestArticle: findRelationTo(request, article, [
      "Статья затрат",
      "Статья",
    ]),
    paymentRequest: sources.payment
      ? (configuredField(sources.payment, settings?.payment?.requestLink) ??
        findRelationTo(sources.payment, request, ["Заявка на оплату"]))
      : null,
    ddsDeal:
      sources.dds && ddsBinding
        ? configuredField(sources.dds, ddsBinding.deal)
        : null,
    ddsArticle:
      sources.dds && ddsBinding
        ? configuredField(sources.dds, ddsBinding.article)
        : null,
    articleParent: findRelationTo(article, article, ["Родительская статья"]),
  };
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
  fields: DealCardLinks,
  dealId: string,
): DealCardContract[] {
  const entity = sources.contract;
  const binding = sources.paymentSettings?.contract;
  if (!entity || !binding) return [];
  const dealLink = fields.contractDeal;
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
  fields: DealCardLinks,
  contractIds: ReadonlySet<string>,
): Set<string> {
  const entity = sources.stage;
  if (!entity) return new Set();
  const contractLink = fields.stageContract;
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
  fields: DealCardLinks,
  links: DealLinks,
): DealCardAct[] {
  const entity = sources.act;
  if (!entity) return [];
  const dealLink = fields.actDeal;
  const contractLink = fields.actContract;
  const stageLink = fields.actStage;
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
  fields: DealCardLinks,
  articleId: string | null,
): { name: string; parentName: string } {
  const entity = sources.article;
  const record =
    entity && articleId ? ctx.getRecord(entity.id, articleId) : null;
  if (!entity || !record) return { name: "", parentName: "" };
  const parentId = firstRelationId(record, fields.articleParent);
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
  fields: DealCardLinks,
  links: DealLinks,
): DealCardRequest[] {
  const entity = sources.request;
  if (!entity) return [];
  const dealLink = fields.requestDeal;
  const contractLink = fields.requestContract;
  const stageLink = fields.requestStage;
  const projectLink = fields.requestProject;
  const articleLink = fields.requestArticle;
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
        fields,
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
  fields: DealCardLinks,
  requests: readonly DealCardRequest[],
): DealCardRequest[] {
  const entity = sources.payment;
  const requestEntity = sources.request;
  if (!entity || !requestEntity) return [];
  const requestIds = new Set(requests.map((item) => item.id));
  if (requestIds.size === 0) return [];

  const link = fields.paymentRequest;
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
  const articleLink = fields.requestArticle;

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
        fields,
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
  fields: DealCardLinks,
  dealId: string,
): DealCardReceipt[] {
  const entity = sources.dds;
  const binding = sources.paymentSettings?.dds;
  if (!entity || !binding) return [];
  const dealLink = fields.ddsDeal;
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
  fields: DealCardLinks,
  dealId: string,
  contractIds: ReadonlySet<string>,
): Set<string> {
  const entity = sources.project;
  if (!entity) return new Set();
  const dealLink = fields.projectDeal;
  const contractLink = fields.projectContract;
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
 * The context holds the records linked to the deal (`fetchDealCardRecords`).
 */
export function collectDealCardData(
  ctx: EntityValueContext,
  sources: DealCardSources,
  dealRecord: EntityRecord,
): DealCardData {
  const fields = resolveDealCardLinks(sources);
  const contracts = readContracts(ctx, sources, fields, dealRecord.id);
  const contractIds = new Set(contracts.map((item) => item.id));
  const links: DealLinks = {
    deal: new Set([dealRecord.id]),
    contracts: contractIds,
    stages: readStageIds(ctx, sources, fields, contractIds),
    projects: readProjectIds(ctx, sources, fields, dealRecord.id, contractIds),
  };

  const contractTotals: MoneyTriple | null =
    contracts.length === 0
      ? null
      : {
          withoutVat: sumPresent(contracts.map((item) => item.withoutVat)),
          withVat: sumPresent(contracts.map((item) => item.withVat)),
          vat: sumPresent(contracts.map((item) => item.vat)),
        };

  const requests = readRequests(ctx, sources, fields, links);
  return {
    deal: readDeal(ctx, sources, dealRecord),
    contracts,
    acts: readActs(ctx, sources, fields, links),
    requests,
    payments: readPayments(ctx, sources, fields, requests),
    receipts: readReceipts(ctx, sources, fields, dealRecord.id),
    contractTotals,
  };
}
