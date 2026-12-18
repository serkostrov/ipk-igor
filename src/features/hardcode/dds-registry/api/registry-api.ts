import {
  parseEntityRecordRow,
  type EntityRecord,
  type RelationRecordOption,
} from "@/entities/entity";
import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import { WALLET_PARTS, type WalletPart } from "../../dds/wallet-parts";
import {
  EMPTY_DDS_REGISTRY_PAGE,
  EMPTY_DDS_WALLET_BALANCES,
  NO_DDS_REGISTRY_COLUMNS,
  type DdsCorrectionRecord,
  type DdsDeletedRecord,
  type DdsOperationValues,
  type DdsPickerWalletOption,
  type DdsRegistryArticleOption,
  type DdsRegistryCatalogs,
  type DdsRegistryColumns,
  type DdsRegistryDateSort,
  type DdsRegistryFilter,
  type DdsRegistryOption,
  type DdsRegistryPage,
  type DdsRegistryRow,
  type DdsRegistryTotals,
  type DdsRelationSlot,
  type DdsSplitDisplay,
  type DdsWalletSafeBalance,
  type DdsSplitRecord,
  type DdsTransferRecord,
  type DdsWalletBalance,
  type DdsWalletBalances,
  type DdsWalletPartBalance,
  type DdsWalletPeriod,
  type DdsWalletPeriodBalance,
  type DdsWalletPeriodBalances,
  EMPTY_DDS_WALLET_PERIOD_BALANCES,
} from "../model/types";
import type { DdsGroupLink, DdsRegistryGroup } from "../model/group";

export type DdsRegistryViewer = { userId: string | null };

/**
 * Raw RPC payloads. camelCase keys already match the model, so values pass
 * through after the defaults below (older / partial payloads degrade to empty).
 */
type RpcColumns = Partial<DdsRegistryColumns>;
type RpcTotals = Partial<DdsRegistryTotals>;
type RpcCatalogs = Partial<DdsRegistryCatalogs>;

type RpcRegistryPage = {
  rows?: DdsRegistryRow[];
  total?: number;
  prevRecordId?: string | null;
  nextRecordId?: string | null;
  totals?: RpcTotals;
  catalogs?: RpcCatalogs;
  meta?: { hasOperations?: boolean; columns?: RpcColumns };
};

type RpcRegistryExport = { rows?: DdsRegistryRow[]; columns?: RpcColumns };

type RpcPartBalance = Partial<DdsWalletPartBalance>;
type RpcSafeBalance = Partial<DdsWalletSafeBalance> & RpcPartBalance;
type RpcWalletBalance = Partial<DdsWalletBalance> & {
  parts?: Partial<Record<string, RpcPartBalance>>;
  safes?: RpcSafeBalance[];
};

type RpcWalletBalances = { hasWallets?: boolean; wallets?: RpcWalletBalance[] };

/** The migration is not applied yet — PostgREST cannot find the function. */
export function isMissingDdsFunction(error: { code?: string } | null): boolean {
  return (
    error?.code === "PGRST202" ||
    error?.code === "PGRST205" ||
    error?.code === "42883" ||
    error?.code === "42P01"
  );
}

function normalizeColumns(columns: RpcColumns | undefined): DdsRegistryColumns {
  return {
    number: columns?.number === true,
    numberFieldId: columns?.numberFieldId ?? null,
    counterparty: columns?.counterparty === true,
    project: columns?.project === true,
    activity: columns?.activity === true,
    rbpMonths: columns?.rbpMonths === true,
    verified: columns?.verified === true,
    status: columns?.status === true,
    walletPart: columns?.walletPart === true,
    archive: columns?.archive === true,
    safe: columns?.safe === true,
    transfers: columns?.transfers === true,
  };
}

function normalizeCatalogs(
  catalogs: RpcCatalogs | undefined,
): DdsRegistryCatalogs {
  return {
    wallets: (catalogs?.wallets ?? []).map((wallet) => ({
      id: wallet.id,
      name: wallet.name,
      legalEntityId: wallet.legalEntityId ?? null,
    })),
    articles: (catalogs?.articles ?? []).map((article) => ({
      id: article.id,
      name: article.name,
      isTransfer: article.isTransfer === true,
      parentId: article.parentId ?? null,
      parentName: article.parentName ?? null,
    })),
    legalEntities: catalogs?.legalEntities ?? [],
    projects: catalogs?.projects ?? [],
    counterparties: catalogs?.counterparties ?? [],
    safes: (catalogs?.safes ?? []).map((safe) => ({
      id: safe.id,
      name: safe.name,
      walletId: safe.walletId ?? null,
    })),
    statuses: catalogs?.statuses ?? [],
  };
}

function normalizeTotals(totals: RpcTotals | undefined): DdsRegistryTotals {
  return {
    income: totals?.income ?? 0,
    expense: totals?.expense ?? 0,
    net: totals?.net ?? 0,
  };
}

function normalizePartBalance(
  part: RpcPartBalance | undefined,
): DdsWalletPartBalance {
  return {
    opening: part?.opening ?? 0,
    income: part?.income ?? 0,
    expense: part?.expense ?? 0,
    closing: part?.closing ?? 0,
  };
}

function normalizeWalletBalances(
  data: RpcWalletBalances | null,
): DdsWalletBalances {
  if (!data?.wallets) return EMPTY_DDS_WALLET_BALANCES;
  return {
    hasWallets: data.hasWallets === true,
    wallets: data.wallets.map((wallet) => {
      const parts: DdsWalletBalance["parts"] = {};
      for (const key of Object.keys(wallet.parts ?? {})) {
        if (!(WALLET_PARTS as readonly string[]).includes(key)) continue;
        parts[key as WalletPart] = normalizePartBalance(wallet.parts?.[key]);
      }
      return {
        id: wallet.id ?? "",
        name: wallet.name ?? "Без названия",
        legalEntityId: wallet.legalEntityId ?? null,
        legalEntityName: wallet.legalEntityName ?? null,
        parts,
        // The wallet's own operation turnover («Поступление → в расход» and
        // the deposit rule make the part cells differ from it); absent on
        // servers without the totals migration.
        totals:
          wallet.totals != null
            ? {
                income: Number(wallet.totals.income ?? 0),
                expense: Number(wallet.totals.expense ?? 0),
              }
            : undefined,
        safes: (wallet.safes ?? []).map((safe) => ({
          id: safe.id ?? "",
          name: safe.name ?? "Без названия",
          ...normalizePartBalance(safe),
        })),
      };
    }),
  };
}

/** The filter payload the RPC understands (drops absent / empty fields). */
function toFilterPayload(
  filter: Partial<DdsRegistryFilter>,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (filter.dateFrom) payload.dateFrom = filter.dateFrom;
  if (filter.dateTo) payload.dateTo = filter.dateTo;
  if (filter.walletIds?.length) payload.walletIds = filter.walletIds;
  if (filter.articleIds?.length) payload.articleIds = filter.articleIds;
  if (filter.legalIds?.length) payload.legalIds = filter.legalIds;
  if (filter.projectIds?.length) payload.projectIds = filter.projectIds;
  if (filter.movements?.length) payload.movements = filter.movements;
  if (filter.statusIds?.length) payload.statusIds = filter.statusIds;
  if (filter.safeIds?.length) payload.safeIds = filter.safeIds;
  if (filter.counterpartyIds?.length) {
    payload.counterpartyIds = filter.counterpartyIds;
  }
  if (filter.amountWithVatFrom) {
    payload.amountWithVatFrom = filter.amountWithVatFrom;
  }
  if (filter.amountWithVatTo) payload.amountWithVatTo = filter.amountWithVatTo;
  const search = filter.search?.trim();
  if (search) payload.search = search;
  // The two row-list switches are sent only when on (the server defaults to off).
  if (filter.includeArchived) payload.includeArchived = true;
  if (filter.includeReplacedSources) payload.includeReplacedSources = true;
  return payload;
}

/**
 * One page of the DDS register with the turnover totals of the whole filtered
 * set, the filter catalogs and the column meta. The server reads the admin
 * config from `dds_settings`, applies the wallet rule and the viewer's scope.
 * Returns an empty page when Supabase is off or the migration is not applied.
 */
export async function fetchDdsRegistryPage(
  viewer: DdsRegistryViewer,
  filter: DdsRegistryFilter,
  offset: number,
  limit: number,
  dateSort: DdsRegistryDateSort | null = null,
): Promise<DdsRegistryPage> {
  if (!isSupabaseConfigured || !supabase) return EMPTY_DDS_REGISTRY_PAGE;
  const { data, error } = await supabase.rpc("dds_registry_page", {
    p_viewer: { userId: viewer.userId },
    p_filter: { ...toFilterPayload(filter), ...(dateSort && { dateSort }) },
    p_offset: offset,
    p_limit: limit,
  });
  if (error) {
    if (isMissingDdsFunction(error)) return EMPTY_DDS_REGISTRY_PAGE;
    throw error;
  }
  const res = (data ?? null) as RpcRegistryPage | null;
  return {
    rows: res?.rows ?? [],
    total: res?.total ?? 0,
    prevRecordId: res?.prevRecordId ?? null,
    nextRecordId: res?.nextRecordId ?? null,
    totals: normalizeTotals(res?.totals),
    catalogs: normalizeCatalogs(res?.catalogs),
    columns: normalizeColumns(res?.meta?.columns),
    hasOperations: res?.meta?.hasOperations ?? false,
  };
}

/**
 * Every row matching the filter, for the XLSX export (no pagination), plus
 * the column meta so the sheet keeps the register's visible columns.
 */
export async function fetchDdsRegistryExport(
  viewer: DdsRegistryViewer,
  filter: DdsRegistryFilter,
  dateSort: DdsRegistryDateSort | null = null,
): Promise<{ rows: DdsRegistryRow[]; columns: DdsRegistryColumns }> {
  if (!isSupabaseConfigured || !supabase) {
    return { rows: [], columns: NO_DDS_REGISTRY_COLUMNS };
  }
  const { data, error } = await supabase.rpc("dds_registry_export", {
    p_viewer: { userId: viewer.userId },
    p_filter: { ...toFilterPayload(filter), ...(dateSort && { dateSort }) },
  });
  if (error) {
    if (isMissingDdsFunction(error)) {
      return { rows: [], columns: NO_DDS_REGISTRY_COLUMNS };
    }
    throw error;
  }
  const res = (data ?? null) as RpcRegistryExport | null;
  return {
    rows: res?.rows ?? [],
    columns: normalizeColumns(res?.columns),
  };
}

/**
 * Opening / income / expense / closing per visible wallet and wallet part.
 * The period is the register's date range (empty = from the starting
 * balances); only the wallet and legal-entity filters narrow the panel.
 */
export async function fetchDdsWalletBalances(
  viewer: DdsRegistryViewer,
  filter: Pick<DdsRegistryFilter, "walletIds" | "legalIds">,
  dateFrom: string | null,
  dateTo: string | null,
): Promise<DdsWalletBalances> {
  if (!isSupabaseConfigured || !supabase) return EMPTY_DDS_WALLET_BALANCES;
  const { data, error } = await supabase.rpc("dds_wallet_balances", {
    p_viewer: { userId: viewer.userId },
    p_filter: toFilterPayload(filter),
    p_from: dateFrom,
    p_to: dateTo,
  });
  if (error) {
    if (isMissingDdsFunction(error)) return EMPTY_DDS_WALLET_BALANCES;
    throw error;
  }
  return normalizeWalletBalances((data ?? null) as RpcWalletBalances | null);
}

type RpcPeriodBalance = {
  wallet_id?: string;
  wallet_name?: string;
  legal_id?: string;
  legal_name?: string;
  wallet_part?: string;
  /** 0-based position of the period. */
  idx?: number;
  opening?: number;
  income?: number;
  expense?: number;
};

/** Rows of `dds_wallet_period_balances` turned into wallets with per-period part figures. */
function normalizePeriodBalances(data: unknown): DdsWalletPeriodBalances {
  if (!Array.isArray(data)) return EMPTY_DDS_WALLET_PERIOD_BALANCES;
  const byId = new Map<string, DdsWalletPeriodBalance>();
  for (const item of data) {
    if (typeof item !== "object" || item == null) continue;
    const row = item as RpcPeriodBalance;
    const id = row.wallet_id;
    if (
      !id ||
      !(WALLET_PARTS as readonly string[]).includes(row.wallet_part ?? "")
    )
      continue;
    let wallet = byId.get(id);
    if (!wallet) {
      wallet = {
        id,
        name: row.wallet_name ?? "Без названия",
        legalEntityId: row.legal_id ?? null,
        legalEntityName: row.legal_name ?? null,
        parts: {},
      };
      byId.set(id, wallet);
    }
    const part = (wallet.parts[row.wallet_part as WalletPart] ??= {
      opening: [],
      income: [],
      expense: [],
      closing: [],
    });
    const index = row.idx ?? 0;
    const opening = row.opening ?? 0;
    const income = row.income ?? 0;
    const expense = row.expense ?? 0;
    part.opening[index] = opening;
    part.income[index] = income;
    part.expense[index] = expense;
    part.closing[index] = opening + income - expense;
  }
  return { wallets: [...byId.values()] };
}

/**
 * Opening / income / expense / closing per visible wallet, wallet part and
 * period — the balance strips of a timeline. Only the wallet and legal-entity
 * filters narrow the rows.
 */
export async function fetchDdsWalletPeriodBalances(
  viewer: DdsRegistryViewer,
  filter: Pick<DdsRegistryFilter, "walletIds" | "legalIds">,
  periods: readonly DdsWalletPeriod[],
): Promise<DdsWalletPeriodBalances> {
  if (!isSupabaseConfigured || !supabase) {
    return EMPTY_DDS_WALLET_PERIOD_BALANCES;
  }
  const { data, error } = await supabase.rpc("dds_wallet_period_balances", {
    p_viewer: { userId: viewer.userId },
    p_filter: toFilterPayload(filter),
    p_periods: periods,
  });
  if (error) {
    if (isMissingDdsFunction(error)) return EMPTY_DDS_WALLET_PERIOD_BALANCES;
    throw error;
  }
  return normalizePeriodBalances(data);
}

type RpcOperation = { id?: string; values?: Record<string, unknown> };

/** Stored field values of one operation (non-string JSON values as text). */
function operationValues(
  operation: RpcOperation | null | undefined,
): DdsOperationValues {
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(operation?.values ?? {})) {
    if (value == null) continue;
    values[key] = typeof value === "string" ? value : String(value);
  }
  return { id: operation?.id ?? "", values };
}

function deletedRecords(data: unknown): DdsDeletedRecord[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((item) => {
    if (typeof item !== "object" || item == null) return [];
    const row = item as { id?: unknown; entityId?: unknown };
    return typeof row.id === "string"
      ? [{ id: row.id, entityId: String(row.entityId ?? "") }]
      : [];
  });
}

function storedRecords(data: unknown): EntityRecord[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((row) => {
    const parsed = parseEntityRecordRow(row);
    return parsed ? [parsed.record] : [];
  });
}

/** An RPC of the linking features (the migration must be applied). */
async function callLinkingRpc<T>(
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase не настроен");
  }
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    if (isMissingDdsFunction(error)) {
      throw new Error(
        "На сервере нет функций реестра ДДС. Примените миграцию базы данных.",
      );
    }
    throw error;
  }
  return data as T;
}

function normalizeTransfer(data: unknown): DdsTransferRecord {
  const raw = (data ?? {}) as {
    linkId?: string;
    expense?: RpcOperation;
    income?: RpcOperation;
  };
  return {
    linkId: raw.linkId ?? "",
    expense: operationValues(raw.expense),
    income: operationValues(raw.income),
  };
}

function normalizeSplit(data: unknown): DdsSplitRecord {
  const raw = (data ?? {}) as {
    source?: RpcOperation;
    parts?: Array<RpcOperation & { partCount?: number }>;
    display?: Partial<DdsSplitDisplay>;
  };
  const display = raw.display ?? {};
  return {
    source: operationValues(raw.source),
    parts: (raw.parts ?? []).map((part) => ({
      ...operationValues(part),
      partCount: typeof part.partCount === "number" ? part.partCount : 0,
    })),
    display: {
      entryDate: display.entryDate || null,
      legalEntityName: display.legalEntityName || null,
      walletName: display.walletName || null,
      amount: typeof display.amount === "number" ? display.amount : null,
    },
  };
}

/**
 * Options of a relation slot of the operations, for the pickers of the
 * dialogs: the records whose title contains `search` (at most 50 by name) and
 * always the records in `ids` — a choice already made keeps its title. Read
 * on the server: no records need to be in the browser.
 */
export async function fetchDdsRelationOptions(
  viewer: DdsRegistryViewer,
  slot: DdsRelationSlot,
  input: { search: string | null; ids: readonly string[] },
): Promise<RelationRecordOption[]> {
  const data = await callLinkingRpc<unknown>("dds_relation_options", {
    p_viewer: { userId: viewer.userId },
    p_slot: slot,
    p_search: input.search?.trim() || null,
    p_ids: [...input.ids],
  });
  if (!Array.isArray(data)) return [];
  return data.flatMap((item) => {
    if (typeof item !== "object" || item == null) return [];
    const option = item as { id?: unknown; name?: unknown };
    return typeof option.id === "string"
      ? [{ id: option.id, label: String(option.name ?? option.id) }]
      : [];
  });
}

type RpcPickerOption = Partial<
  DdsPickerWalletOption & DdsRegistryArticleOption
>;

/** What a picker asks the server: a search and the records already chosen. */
export type DdsPickerInput = { search: string | null; ids: readonly string[] };

/**
 * Options of the dialogs' pickers read on the server, as the user searches:
 * at most 50 titles by name and always the records in `ids` — a choice
 * already made keeps its title. No catalog needs to be in the browser.
 */
async function fetchDdsPickerOptions(
  viewer: DdsRegistryViewer,
  kind: "wallet" | "article" | "safe",
  input: DdsPickerInput,
  scope: { transfer: boolean | null; walletId: string | null },
): Promise<RpcPickerOption[]> {
  const data = await callLinkingRpc<unknown>("dds_picker_options", {
    p_viewer: { userId: viewer.userId },
    p_kind: kind,
    p_search: input.search?.trim() || null,
    p_ids: [...input.ids],
    p_transfer: scope.transfer,
    p_wallet: scope.walletId,
  });
  if (!Array.isArray(data)) return [];
  return data.flatMap((item) => {
    if (typeof item !== "object" || item == null) return [];
    const option = item as Record<string, unknown>;
    return typeof option.id === "string" ? [option as RpcPickerOption] : [];
  });
}

/**
 * The wallets the viewer may see for a transfer, each with its legal entity
 * (a transfer leg goes together with it) and with whether it keeps safes —
 * such a wallet asks the leg for the safe the money sits in.
 */
export async function fetchDdsWalletOptions(
  viewer: DdsRegistryViewer,
  input: DdsPickerInput,
): Promise<DdsPickerWalletOption[]> {
  const options = await fetchDdsPickerOptions(viewer, "wallet", input, {
    transfer: null,
    walletId: null,
  });
  return options.map((option) => ({
    id: option.id ?? "",
    name: option.name ?? "Без названия",
    legalEntityId: option.legalEntityId ?? null,
    keepsSafes: option.keepsSafes === true,
  }));
}

/**
 * Articles of the operations: only of the kind «Перевод между счетами»
 * (`transfersOnly`), or all the others.
 */
export async function fetchDdsArticleOptions(
  viewer: DdsRegistryViewer,
  input: DdsPickerInput & { transfersOnly: boolean },
): Promise<DdsRegistryArticleOption[]> {
  const options = await fetchDdsPickerOptions(viewer, "article", input, {
    transfer: input.transfersOnly,
    walletId: null,
  });
  return options.map((option) => ({
    id: option.id ?? "",
    name: option.name ?? "Без названия",
    isTransfer: option.isTransfer === true,
    parentId: option.parentId ?? null,
    parentName: option.parentName ?? null,
  }));
}

/**
 * The safes of one wallet the viewer may see — whatever their level: the
 * first level names the safe of an operation when it enters it, it is just
 * never shown safes.
 */
export async function fetchDdsSafeOptions(
  viewer: DdsRegistryViewer,
  input: DdsPickerInput & { walletId: string },
): Promise<DdsRegistryOption[]> {
  const options = await fetchDdsPickerOptions(viewer, "safe", input, {
    transfer: null,
    walletId: input.walletId,
  });
  return options.map((option) => ({
    id: option.id ?? "",
    name: option.name ?? "Без названия",
  }));
}

/**
 * The linked group of one record as the viewer may see it — both operations
 * of a transfer, a split with its parts, a record with the versions standing
 * on it — for the details under a register line. The replaced sources and
 * the archived records included; a record the register hides never comes.
 */
export async function fetchDdsRegistryGroup(
  viewer: DdsRegistryViewer,
  recordId: string,
): Promise<DdsRegistryGroup> {
  const data = await callLinkingRpc<{
    rows?: DdsRegistryRow[];
    links?: unknown;
  }>("dds_registry_group", {
    p_viewer: { userId: viewer.userId },
    p_record_id: recordId,
  });
  const kinds: readonly DdsGroupLink["kind"][] = [
    "transfer",
    "split",
    "correction",
  ];
  const links = Array.isArray(data?.links)
    ? data.links.flatMap((item) => {
        if (typeof item !== "object" || item == null) return [];
        const link = item as Record<string, unknown>;
        const kind = kinds.find((candidate) => candidate === link.kind);
        return typeof link.sourceId === "string" &&
          typeof link.targetId === "string" &&
          kind
          ? [
              {
                kind,
                sourceId: link.sourceId,
                targetId: link.targetId,
                position:
                  typeof link.position === "number" ? link.position : null,
              },
            ]
          : [];
      })
    : [];
  return { rows: data?.rows ?? [], links };
}

/** Both operations of one transfer with their full values (for the dialog). */
export async function fetchDdsTransfer(
  viewer: DdsRegistryViewer,
  linkId: string,
): Promise<DdsTransferRecord> {
  const data = await callLinkingRpc<unknown>("dds_transfer_get", {
    p_viewer: { userId: viewer.userId },
    p_link_id: linkId,
  });
  return normalizeTransfer(data);
}

/**
 * Create (`linkId` null) or change a transfer atomically: both operations
 * are written together with their link. Returns the stored records so the
 * caller can reflect them locally.
 */
export async function saveDdsTransfer(
  viewer: DdsRegistryViewer,
  input: {
    linkId: string | null;
    expense: Record<string, string>;
    income: Record<string, string>;
  },
): Promise<{ linkId: string; records: EntityRecord[] }> {
  const data = await callLinkingRpc<{
    linkId?: string;
    records?: unknown;
  }>("dds_transfer_save", {
    p_viewer: { userId: viewer.userId },
    p_link_id: input.linkId,
    p_expense: { values: input.expense },
    p_income: { values: input.income },
  });
  return {
    linkId: data?.linkId ?? input.linkId ?? "",
    records: storedRecords(data?.records),
  };
}

/** An operation and, when it is split, its parts (for the dialog). */
export async function fetchDdsSplit(
  viewer: DdsRegistryViewer,
  sourceId: string,
): Promise<DdsSplitRecord> {
  const data = await callLinkingRpc<unknown>("dds_split_get", {
    p_viewer: { userId: viewer.userId },
    p_source_id: sourceId,
  });
  return normalizeSplit(data);
}

/**
 * «Разбить сумму»: the parts (2–20 full operations) replace the source.
 * Re-splitting replaces the earlier parts; `deleted` lists what went away.
 */
export async function saveDdsSplit(
  viewer: DdsRegistryViewer,
  sourceId: string,
  parts: Record<string, string>[],
): Promise<{ records: EntityRecord[]; deleted: DdsDeletedRecord[] }> {
  const data = await callLinkingRpc<{ records?: unknown; deleted?: unknown }>(
    "dds_split_save",
    {
      p_viewer: { userId: viewer.userId },
      p_source_id: sourceId,
      p_parts: parts.map((values) => ({ values })),
    },
  );
  return {
    records: storedRecords(data?.records),
    deleted: deletedRecords(data?.deleted),
  };
}

/** Cancel a split: the parts are removed, the source returns. */
export async function deleteDdsSplit(
  viewer: DdsRegistryViewer,
  sourceId: string,
): Promise<DdsDeletedRecord[]> {
  const data = await callLinkingRpc<unknown>("dds_split_delete", {
    p_viewer: { userId: viewer.userId },
    p_source_id: sourceId,
  });
  return deletedRecords(data);
}

/**
 * A correction and the record it is compared with, as the register shows
 * both: the record it stands in for, or — for an earlier link of its chain —
 * that record (`sourceId`).
 */
export async function fetchDdsCorrection(
  viewer: DdsRegistryViewer,
  recordId: string,
  sourceId: string | null = null,
): Promise<DdsCorrectionRecord> {
  const data = await callLinkingRpc<{
    sourceId?: string;
    sourceRow?: DdsRegistryRow;
    correctionRow?: DdsRegistryRow;
  }>("dds_correction_get", {
    p_viewer: { userId: viewer.userId },
    p_record_id: recordId,
    p_source_id: sourceId,
  });
  if (!data?.sourceRow || !data.correctionRow) {
    throw new Error("Исправление не найдено");
  }
  return {
    sourceId: data.sourceId ?? data.sourceRow.id,
    sourceRow: data.sourceRow,
    correctionRow: data.correctionRow,
  };
}

/**
 * «Исправить»: the corrected values are saved as a new operation standing in
 * for the source; the source itself is not touched. Saving again from the
 * same level updates that correction.
 */
export async function saveDdsCorrection(
  viewer: DdsRegistryViewer,
  sourceId: string,
  values: Record<string, string>,
): Promise<{ correctionId: string; records: EntityRecord[] }> {
  const data = await callLinkingRpc<{
    correctionId?: string;
    records?: unknown;
  }>("dds_correction_save", {
    p_viewer: { userId: viewer.userId },
    p_source_id: sourceId,
    p_values: values,
  });
  return {
    correctionId: data?.correctionId ?? "",
    records: storedRecords(data?.records),
  };
}

/**
 * Cancel a correction: it goes together with everything replaced by it, and
 * the record it stood in for returns.
 */
export async function deleteDdsCorrection(
  viewer: DdsRegistryViewer,
  recordId: string,
): Promise<DdsDeletedRecord[]> {
  const data = await callLinkingRpc<unknown>("dds_correction_delete", {
    p_viewer: { userId: viewer.userId },
    p_record_id: recordId,
  });
  return deletedRecords(data);
}

/**
 * Archive (`archived`) or restore an operation — what «Удалить» does: with
 * everything it is linked to. Returns the stored records of the group so the
 * caller can reflect them locally.
 */
export async function saveDdsArchive(
  viewer: DdsRegistryViewer,
  recordId: string,
  archived: boolean,
): Promise<EntityRecord[]> {
  const data = await callLinkingRpc<{ records?: unknown }>("dds_archive_save", {
    p_viewer: { userId: viewer.userId },
    p_record_id: recordId,
    p_archived: archived,
  });
  return storedRecords(data?.records);
}

/** Delete an archived operation for good, with everything it is linked to. */
export async function deleteDdsArchive(
  viewer: DdsRegistryViewer,
  recordId: string,
): Promise<DdsDeletedRecord[]> {
  const data = await callLinkingRpc<unknown>("dds_archive_delete", {
    p_viewer: { userId: viewer.userId },
    p_record_id: recordId,
  });
  return deletedRecords(data);
}

/**
 * Move one register line (both legs for a transfer) between two optional
 * neighbor lines in the global manual order (`dds_operation_order`).
 */
export async function moveDdsOperation(
  viewer: DdsRegistryViewer,
  input: {
    recordId: string;
    beforeId: string | null;
    afterId: string | null;
  },
): Promise<void> {
  await callLinkingRpc<unknown>("dds_move_operation", {
    p_viewer: { userId: viewer.userId },
    p_record_id: input.recordId,
    p_before_id: input.beforeId,
    p_after_id: input.afterId,
  });
}

/**
 * The operations of the bound entity the register never shows the viewer (a
 * higher level, a replaced record, an invisible wallet). The generic views of
 * the entity leave them out. Empty when Supabase is off or the migration is
 * not applied.
 */
export async function fetchDdsHiddenRecordIds(
  viewer: DdsRegistryViewer,
): Promise<readonly string[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase.rpc("dds_registry_hidden", {
    p_viewer: { userId: viewer.userId },
  });
  if (error) {
    if (isMissingDdsFunction(error)) return [];
    throw error;
  }
  return Array.isArray(data)
    ? data.filter((id): id is string => typeof id === "string")
    : [];
}
