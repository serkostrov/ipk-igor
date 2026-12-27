import {
  getRecordFieldIds,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import { supabase } from "@/shared/api/supabase";

type Fields<Slot extends string> = { [Key in Slot]: string };
type PlanArticleFields = Partial<Fields<"planArticle" | "activity">>;

export type PaymentRequestSettings = {
  date: string;
  stage: string;
  article: string;
  net: string;
  gross: string;
  vat: string;
  rate: string;
  legal: string;
  counterparty: string;
  contract: string;
  deal: string;
  contractStage: string;
  /** Stage list option IDs whose approved requests appear in the calendar plan. */
  planStages: string[];
  /** Stage list option IDs treated as paid in the calendar plan. */
  paidStages: string[];
};

/** Child payment of a payment request. Article and parties stay on the request. */
export type PaymentSplitSettings = {
  requestLink: string;
  date: string;
  stage: string;
  net: string;
  gross: string;
  vat: string;
  planStages: string[];
  paidStages: string[];
};

export type ContractPaymentSettings = {
  dealEntityId: string;
  contractEntityId: string;
  stageEntityId: string;
  detailsEntityId: string;
  ddsEntityId: string;
  articleEntityId: string;
  legalEntityId: string;
  counterpartyEntityId: string;
  requestEntityId?: string;
  paymentEntityId?: string;
  stage: Fields<
    "contract" | "start" | "end" | "order" | "gross" | "net" | "vat" | "rate"
  > &
    /** Legacy: acceptance used to live on the stage before details embed. */
    Partial<Fields<"acceptance" | "acceptanceKind" | "businessAcceptance">> &
    PlanArticleFields;
  order: Fields<"advance" | "mixed" | "postpay">;
  details: Fields<
    | "stage"
    | "advanceNet"
    | "advanceGross"
    | "advanceDate"
    /** `daysCount`: отсрочка по договору. */
    | "deferral"
    /** `daysCount`: приёмка этапа. */
    | "acceptance"
  > &
    /**
     * Legacy number+list bindings (pre-daysCount). Reader still accepts them
     * until the migration rewrites records and settings.
     */
    Partial<
      Fields<
        | "deferralKind"
        | "businessDays"
        | "acceptanceKind"
        | "businessAcceptance"
      >
    >;
  contract: Fields<
    "deal" | "net" | "gross" | "vat" | "legal" | "counterparty"
  > &
    PlanArticleFields;
  deal: Fields<"legal" | "counterparty"> & PlanArticleFields;
  dds: Fields<
    | "date"
    | "gross"
    | "net"
    | "vat"
    | "rate"
    | "deal"
    | "legal"
    | "counterparty"
    | "article"
    | "direction"
    | "income"
    | "expense"
    | "articleDirection"
  > &
    Partial<Fields<"stage" | "contract">>;
  planArticles: string[];
  request?: PaymentRequestSettings;
  payment?: PaymentSplitSettings;
};

const documentKey = "contract_payment_settings";
let settingsRequest: Promise<ContractPaymentSettings | null> | null = null;
let settingsVersion = 0;
const settingsListeners = new Set<() => void>();

function notifySettingsListeners() {
  settingsVersion += 1;
  for (const listener of settingsListeners) listener();
}

export function subscribeContractPaymentSettings(listener: () => void) {
  settingsListeners.add(listener);
  return () => {
    settingsListeners.delete(listener);
  };
}

export function getContractPaymentSettingsVersion() {
  return settingsVersion;
}

export function blankPaymentSplitSettings(): PaymentSplitSettings {
  return {
    requestLink: "",
    date: "",
    stage: "",
    net: "",
    gross: "",
    vat: "",
    planStages: [],
    paidStages: [],
  };
}

export function blankPaymentRequestSettings(): PaymentRequestSettings {
  return {
    date: "",
    stage: "",
    article: "",
    net: "",
    gross: "",
    vat: "",
    rate: "",
    legal: "",
    counterparty: "",
    contract: "",
    deal: "",
    contractStage: "",
    planStages: [],
    paidStages: [],
  };
}

export function blankContractPaymentSettings(): ContractPaymentSettings {
  return {
    dealEntityId: "",
    contractEntityId: "",
    stageEntityId: "",
    detailsEntityId: "",
    ddsEntityId: "",
    articleEntityId: "",
    legalEntityId: "",
    counterpartyEntityId: "",
    requestEntityId: "",
    paymentEntityId: "",
    stage: {
      contract: "",
      start: "",
      end: "",
      order: "",
      gross: "",
      net: "",
      vat: "",
      rate: "",
    },
    order: {
      advance: "",
      mixed: "",
      postpay: "",
    },
    details: {
      stage: "",
      advanceNet: "",
      advanceGross: "",
      advanceDate: "",
      deferral: "",
      acceptance: "",
    },
    contract: {
      deal: "",
      net: "",
      gross: "",
      vat: "",
      legal: "",
      counterparty: "",
    },
    deal: {
      legal: "",
      counterparty: "",
    },
    dds: {
      date: "",
      gross: "",
      net: "",
      vat: "",
      rate: "",
      deal: "",
      legal: "",
      counterparty: "",
      article: "",
      direction: "",
      income: "",
      expense: "",
      articleDirection: "",
    },
    planArticles: [],
    request: blankPaymentRequestSettings(),
    payment: blankPaymentSplitSettings(),
  };
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asOptionalString(value: unknown): string | undefined {
  const normalized = asString(value);
  return normalized || undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.map(asString).filter((item) => item.length > 0))]
    : [];
}

export function normalizeContractPaymentSettings(
  raw: unknown,
): ContractPaymentSettings {
  const root = asRecord(raw);
  const stage = asRecord(root.stage);
  const order = asRecord(root.order);
  const details = asRecord(root.details);
  const contract = asRecord(root.contract);
  const deal = asRecord(root.deal);
  const dds = asRecord(root.dds);
  const request = asRecord(root.request);
  const payment = asRecord(root.payment);
  const requestEntityId = asString(root.requestEntityId);
  const paymentEntityId = asString(root.paymentEntityId);
  const planArticles = asStringArray(root.planArticles);
  const normalizedRequest: PaymentRequestSettings = {
    date: asString(request.date),
    stage: asString(request.stage),
    article: asString(request.article),
    net: asString(request.net),
    gross: asString(request.gross),
    vat: asString(request.vat),
    rate: asString(request.rate),
    legal: asString(request.legal),
    counterparty: asString(request.counterparty),
    contract: asString(request.contract),
    deal: asString(request.deal),
    contractStage: asString(request.contractStage),
    planStages: asStringArray(request.planStages),
    paidStages: asStringArray(request.paidStages),
  };
  const hasRequestConfig =
    requestEntityId.length > 0 ||
    Object.values(normalizedRequest).some((item) =>
      Array.isArray(item) ? item.length > 0 : item.length > 0,
    );
  const normalizedPayment: PaymentSplitSettings = {
    requestLink: asString(payment.requestLink),
    date: asString(payment.date),
    stage: asString(payment.stage),
    net: asString(payment.net),
    gross: asString(payment.gross),
    vat: asString(payment.vat),
    planStages: asStringArray(payment.planStages),
    paidStages: asStringArray(payment.paidStages),
  };
  const hasPaymentConfig =
    paymentEntityId.length > 0 ||
    Object.values(normalizedPayment).some((item) =>
      Array.isArray(item) ? item.length > 0 : item.length > 0,
    );

  return {
    dealEntityId: asString(root.dealEntityId),
    contractEntityId: asString(root.contractEntityId),
    stageEntityId: asString(root.stageEntityId),
    detailsEntityId: asString(root.detailsEntityId),
    ddsEntityId: asString(root.ddsEntityId),
    articleEntityId: asString(root.articleEntityId),
    legalEntityId: asString(root.legalEntityId),
    counterpartyEntityId: asString(root.counterpartyEntityId),
    ...(requestEntityId ? { requestEntityId } : {}),
    ...(paymentEntityId ? { paymentEntityId } : {}),
    stage: {
      contract: asString(stage.contract),
      start: asString(stage.start),
      end: asString(stage.end),
      order: asString(stage.order),
      gross: asString(stage.gross),
      net: asString(stage.net),
      vat: asString(stage.vat),
      rate: asString(stage.rate),
      ...(asOptionalString(stage.acceptance)
        ? { acceptance: asOptionalString(stage.acceptance) }
        : {}),
      ...(asOptionalString(stage.acceptanceKind)
        ? { acceptanceKind: asOptionalString(stage.acceptanceKind) }
        : {}),
      ...(asOptionalString(stage.businessAcceptance)
        ? { businessAcceptance: asOptionalString(stage.businessAcceptance) }
        : {}),
      ...(asOptionalString(stage.planArticle)
        ? { planArticle: asOptionalString(stage.planArticle) }
        : {}),
      ...(asOptionalString(stage.activity)
        ? { activity: asOptionalString(stage.activity) }
        : {}),
    },
    order: {
      advance: asString(order.advance),
      mixed: asString(order.mixed),
      postpay: asString(order.postpay),
    },
    details: {
      stage: asString(details.stage),
      advanceNet: asString(details.advanceNet),
      advanceGross: asString(details.advanceGross),
      advanceDate: asString(details.advanceDate),
      deferral: asString(details.deferral),
      acceptance: asString(details.acceptance),
      ...(asOptionalString(details.deferralKind)
        ? { deferralKind: asOptionalString(details.deferralKind) }
        : {}),
      ...(asOptionalString(details.businessDays)
        ? { businessDays: asOptionalString(details.businessDays) }
        : {}),
      ...(asOptionalString(details.acceptanceKind)
        ? { acceptanceKind: asOptionalString(details.acceptanceKind) }
        : {}),
      ...(asOptionalString(details.businessAcceptance)
        ? { businessAcceptance: asOptionalString(details.businessAcceptance) }
        : {}),
    },
    contract: {
      deal: asString(contract.deal),
      net: asString(contract.net),
      gross: asString(contract.gross),
      vat: asString(contract.vat),
      legal: asString(contract.legal),
      counterparty: asString(contract.counterparty),
      ...(asOptionalString(contract.planArticle)
        ? { planArticle: asOptionalString(contract.planArticle) }
        : {}),
      ...(asOptionalString(contract.activity)
        ? { activity: asOptionalString(contract.activity) }
        : {}),
    },
    deal: {
      legal: asString(deal.legal),
      counterparty: asString(deal.counterparty),
      ...(asOptionalString(deal.planArticle)
        ? { planArticle: asOptionalString(deal.planArticle) }
        : {}),
      ...(asOptionalString(deal.activity)
        ? { activity: asOptionalString(deal.activity) }
        : {}),
    },
    dds: {
      date: asString(dds.date),
      gross: asString(dds.gross),
      net: asString(dds.net),
      vat: asString(dds.vat),
      rate: asString(dds.rate),
      deal: asString(dds.deal),
      legal: asString(dds.legal),
      counterparty: asString(dds.counterparty),
      article: asString(dds.article),
      direction: asString(dds.direction),
      income: asString(dds.income),
      expense: asString(dds.expense),
      articleDirection: asString(dds.articleDirection),
      ...(asOptionalString(dds.stage)
        ? { stage: asOptionalString(dds.stage) }
        : {}),
      ...(asOptionalString(dds.contract)
        ? { contract: asOptionalString(dds.contract) }
        : {}),
    },
    planArticles,
    ...(hasRequestConfig ? { request: normalizedRequest } : {}),
    ...(hasPaymentConfig ? { payment: normalizedPayment } : {}),
  };
}

async function fetchContractPaymentSettings(): Promise<ContractPaymentSettings | null> {
  if (!supabase) return null;
  const { data, error } = await supabase
    .from("app_documents")
    .select("value")
    .eq("key", documentKey)
    .maybeSingle();
  if (error) throw error;
  if (!data?.value) return null;
  return normalizeContractPaymentSettings(data.value);
}

export async function fetchPaymentSettingsForEdit(): Promise<{
  settings: ContractPaymentSettings | null;
  updatedAt: string | null;
}> {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const { data, error } = await supabase
    .from("app_documents")
    .select("value, updated_at")
    .eq("key", documentKey)
    .maybeSingle();
  if (error) throw error;
  if (!data) return { settings: null, updatedAt: null };
  return {
    settings: data.value ? normalizeContractPaymentSettings(data.value) : null,
    updatedAt: data.updated_at ? String(data.updated_at) : null,
  };
}

export async function savePaymentSettings(
  settings: ContractPaymentSettings,
  updatedAt: string | null,
): Promise<string> {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const normalized = normalizeContractPaymentSettings(settings);
  const nextUpdatedAt = new Date().toISOString();

  if (updatedAt) {
    const { data, error } = await supabase
      .from("app_documents")
      .update({ value: normalized, updated_at: nextUpdatedAt })
      .eq("key", documentKey)
      .eq("updated_at", updatedAt)
      .select("updated_at")
      .maybeSingle();
    if (error) throw error;
    if (!data)
      throw new Error(
        "Откройте настройки заново. Документ изменился или у вас нет прав на запись.",
      );
    settingsRequest = Promise.resolve(normalized);
    notifySettingsListeners();
    return String(data.updated_at);
  }

  const { data, error } = await supabase
    .from("app_documents")
    .insert({ key: documentKey, value: normalized, updated_at: nextUpdatedAt })
    .select("updated_at")
    .single();
  if (error) {
    if (error.code === "23505") {
      throw new Error(
        "Настройки уже были созданы другим пользователем. Откройте страницу заново.",
      );
    }
    throw error;
  }
  settingsRequest = Promise.resolve(normalized);
  notifySettingsListeners();
  return String(data.updated_at);
}

/** Field bindings of the payment chain, loaded once per session (refreshes on save). */
export function loadContractPaymentSettings(): Promise<ContractPaymentSettings | null> {
  settingsRequest ??= fetchContractPaymentSettings().catch((error) => {
    settingsRequest = null;
    throw error;
  });
  return settingsRequest;
}

export function configuredField(entity: Entity | null, id?: string) {
  return entity?.fields.find((field) => field.id === id) ?? null;
}

/** Selected list option / related record ids; empty when the field is not bound. */
export function readConfiguredIds(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField | null,
): string[] {
  return field ? getRecordFieldIds(ctx, entity, record, field) : [];
}

export function readConfiguredDdsDirection(
  ctx: EntityValueContext,
  settings: ContractPaymentSettings["dds"],
  operation: Entity,
  record: EntityRecord,
  article: Entity | null,
): "income" | "expense" | null {
  let direction = readConfiguredIds(
    ctx,
    operation,
    record,
    configuredField(operation, settings.direction),
  )[0];
  if (!direction && article) {
    const [articleId] = readConfiguredIds(
      ctx,
      operation,
      record,
      configuredField(operation, settings.article),
    );
    const linked = articleId ? ctx.getRecord(article.id, articleId) : undefined;
    if (linked)
      direction = readConfiguredIds(
        ctx,
        article,
        linked,
        configuredField(article, settings.articleDirection),
      )[0];
  }
  if (direction === settings.income) return "income";
  if (direction === settings.expense) return "expense";
  return null;
}
