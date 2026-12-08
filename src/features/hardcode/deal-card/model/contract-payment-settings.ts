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

export type ContractPaymentSettings = {
  dealEntityId: string;
  contractEntityId: string;
  stageEntityId: string;
  detailsEntityId: string;
  ddsEntityId: string;
  articleEntityId: string;
  legalEntityId: string;
  counterpartyEntityId: string;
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
};

const documentKey = "contract_payment_settings";
let settingsRequest: Promise<ContractPaymentSettings | null> | null = null;

async function fetchContractPaymentSettings(): Promise<ContractPaymentSettings | null> {
  if (!supabase) return null;
  const { data, error } = await supabase
    .from("app_documents")
    .select("value")
    .eq("key", documentKey)
    .maybeSingle();
  if (error) throw error;
  return (data?.value ?? null) as ContractPaymentSettings | null;
}

export async function fetchPaymentSettingsForEdit() {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const { data, error } = await supabase
    .from("app_documents")
    .select("value, updated_at")
    .eq("key", documentKey)
    .single();
  if (error) throw error;
  return {
    settings: data.value as ContractPaymentSettings,
    updatedAt: String(data.updated_at),
  };
}

export async function savePaymentSettings(
  settings: ContractPaymentSettings,
  updatedAt: string,
) {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const { data, error } = await supabase
    .from("app_documents")
    .update({ value: settings, updated_at: new Date().toISOString() })
    .eq("key", documentKey)
    .eq("updated_at", updatedAt)
    .select("key")
    .maybeSingle();
  if (error) throw error;
  if (!data)
    throw new Error(
      "Откройте настройки заново. Документ изменился или у вас нет прав на запись.",
    );
  settingsRequest = Promise.resolve(settings);
}

/** Field bindings of the payment chain, loaded once per session. */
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
