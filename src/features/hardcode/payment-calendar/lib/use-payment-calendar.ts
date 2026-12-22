import { useMemo, useSyncExternalStore } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { readVisibleEntityRecords, scopeValueContext } from "@/entities/access";
import { useNow } from "@/shared/hooks/use-now";
import { toProjectIsoDate } from "@/shared/lib/datetime";
import {
  getWorkCalendarConfig,
  subscribeWorkCalendarConfig,
} from "@/entities/work-calendar";
import {
  getContractPaymentSettingsVersion,
  loadContractPaymentSettings,
  subscribeContractPaymentSettings,
} from "../../deal-card/model/contract-payment-settings";
import {
  getCurrentUserRecordId,
  getRecordPrimeVersion,
  useEntityConfig,
  useEntityValueContext,
  usePageRecordScope,
} from "@/entities/entity";
import {
  fetchPaymentCalendarSlice,
  type PaymentCalendarScope,
} from "../api/calendar-slice-api";
import {
  listPaymentCalendarSourceIds,
  resolvePaymentCalendarSources,
  type PaymentCalendarSources,
} from "../match";
import {
  collectPaymentCalendarData,
  collectPaymentCalendarRequests,
  collectPaymentCalendarStages,
} from "../model/collect";
import {
  validatePaymentCalendarSettings,
  type PaymentSettingsIssue,
} from "../model/payment-settings-validation";
import { buildPaymentCalendar } from "../model/schedule";
import type { PaymentCalendar } from "../model/types";
import {
  getPaymentAllocationsVersion,
  subscribePaymentAllocations,
  useManualReceiptIds,
  usePaymentAllocations,
} from "./use-payment-allocations";
import {
  getPaymentCalendarDdsVersion,
  subscribePaymentCalendarDdsChanged,
  usePaymentCalendarFact,
} from "./use-payment-calendar-fact";

export type PaymentCalendarState = {
  sources: PaymentCalendarSources | null;
  ready: boolean;
  calendar: PaymentCalendar | null;
  today: string;
  loadingSettings: boolean;
  configIssues: PaymentSettingsIssue[];
  /** Effective visible DDS record IDs from `dds_registry_rows`, or null on fallback. */
  effectiveDdsIds: ReadonlySet<string> | null;
  /** True when `dds_settings.operations.status` defines conducted fact on the server. */
  hasStatusField: boolean;
};

/**
 * Loads a scoped payment calendar slice from Supabase (`payment_calendar_slice`),
 * falling back to the client computation only when the server RPC is not yet
 * available on the stand.
 */
export function usePaymentCalendar(
  scope?: PaymentCalendarScope,
): PaymentCalendarState {
  const { entities } = useEntityConfig();
  const ctx = useEntityValueContext();
  const settingsVersion = useSyncExternalStore(
    subscribeContractPaymentSettings,
    getContractPaymentSettingsVersion,
    getContractPaymentSettingsVersion,
  );
  const ddsVersion = useSyncExternalStore(
    subscribePaymentCalendarDdsChanged,
    getPaymentCalendarDdsVersion,
    getPaymentCalendarDdsVersion,
  );
  const allocVersion = useSyncExternalStore(
    subscribePaymentAllocations,
    getPaymentAllocationsVersion,
    getPaymentAllocationsVersion,
  );
  // Plan dates depend on the admin work calendar.
  const workCalendar = useSyncExternalStore(
    subscribeWorkCalendarConfig,
    getWorkCalendarConfig,
    getWorkCalendarConfig,
  );

  const settings = useAsyncValue(loadContractPaymentSettings, [
    settingsVersion,
  ]);
  const configIssues = useMemo(
    () =>
      settings.status === "ready" && settings.value
        ? validatePaymentCalendarSettings(settings.value, entities)
        : [],
    [entities, settings],
  );
  const sources = useMemo(
    () =>
      resolvePaymentCalendarSources(
        entities,
        settings.status === "ready" ? settings.value : null,
      ),
    [entities, settings],
  );

  const dealId = scope?.dealId;
  const stageId = scope?.stageId;
  const openForDdsId = scope?.openForDdsId;
  const includeEffectiveIds = scope?.includeEffectiveIds === true;

  // Primary path: single scoped server RPC (avoids loading 8 entities into store).
  const canQueryServer =
    sources != null &&
    sources.contract != null &&
    sources.stage != null &&
    sources.details != null &&
    sources.dds != null;
  const serverSlice = useAsyncValue(async () => {
    void settingsVersion;
    void ddsVersion;
    void allocVersion;
    void workCalendar;
    // Re-read when any of the bound entities gets a local mutation in this tab.
    void sources?.stage;
    void sources?.details;
    void sources?.contract;
    void sources?.deal;
    void sources?.dds;
    void sources?.request;
    void sources?.payment;
    if (!canQueryServer) return null;
    return fetchPaymentCalendarSlice(
      { userId: getCurrentUserRecordId() },
      { dealId, stageId, openForDdsId, includeEffectiveIds },
    );
  }, [
    canQueryServer,
    settingsVersion,
    ddsVersion,
    allocVersion,
    workCalendar,
    sources?.stage,
    sources?.details,
    sources?.contract,
    sources?.deal,
    sources?.dds,
    sources?.request,
    sources?.payment,
    dealId,
    stageId,
    openForDdsId,
    includeEffectiveIds,
  ]);

  const useFallback =
    canQueryServer &&
    serverSlice.status === "ready" &&
    serverSlice.value === null;

  // Fallback path (only when `payment_calendar_slice` RPC is not installed yet).
  const fallbackSourceIds = useMemo(
    () => (useFallback && sources ? listPaymentCalendarSourceIds(sources) : []),
    [useFallback, sources],
  );
  const { ready: recordsReady } = usePageRecordScope(fallbackSourceIds);
  const visibleIds = useAsyncValue(async () => {
    const map = new Map<string, Set<string>>();
    if (!useFallback) return map;
    for (const id of fallbackSourceIds) {
      const source = entities.find((item) => item.id === id);
      if (!source) continue;
      const records = await readVisibleEntityRecords(source);
      map.set(source.id, new Set(records.map((item) => item.id)));
    }
    return map;
  }, [entities, fallbackSourceIds, useFallback]);
  const scoped =
    useFallback && visibleIds.status === "ready"
      ? scopeValueContext(ctx, visibleIds.value)
      : null;

  const allocations = usePaymentAllocations(undefined, {
    enabled: useFallback,
  });
  const manual = useManualReceiptIds(useFallback);
  const serverFact = usePaymentCalendarFact(
    sources?.dds ?? null,
    useFallback && Boolean(sources?.dds),
  );
  const manualReceiptIds = manual.status === "ready" ? manual.value : null;
  const allocationList =
    allocations.status === "ready" ? allocations.value : null;
  const factReady = !useFallback || serverFact.status === "ready";
  const resolvedServerFact =
    useFallback && serverFact.status === "ready" ? serverFact.value : null;

  const clientToday = toProjectIsoDate(new Date(useNow(60_000)));
  const primeVersion = getRecordPrimeVersion();

  const fallbackReady =
    useFallback &&
    recordsReady &&
    factReady &&
    allocationList != null &&
    scoped != null &&
    manualReceiptIds != null;

  const fallbackCalendar = useMemo(() => {
    if (!sources || !fallbackReady || !scoped) return null;
    const includeRequests = !dealId && !stageId && !openForDdsId;
    const { stages, receipts, requests } = resolvedServerFact
      ? {
          stages: collectPaymentCalendarStages(scoped, sources),
          receipts: resolvedServerFact.receipts,
          requests: includeRequests
            ? collectPaymentCalendarRequests(scoped, sources)
            : [],
        }
      : {
          ...collectPaymentCalendarData(scoped, sources),
          requests: includeRequests
            ? collectPaymentCalendarRequests(scoped, sources)
            : [],
        };
    return buildPaymentCalendar({
      stages,
      receipts,
      requests,
      allocations: allocationList,
      manualReceiptIds,
      today: clientToday,
      requireDateUpToToday: resolvedServerFact
        ? !resolvedServerFact.hasStatusField
        : true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- primeVersion re-runs the read after async priming
  }, [
    scoped,
    sources,
    fallbackReady,
    allocationList,
    manualReceiptIds,
    clientToday,
    primeVersion,
    workCalendar,
    resolvedServerFact,
  ]);

  if (settings.status === "error") throw settings.error;
  if (serverSlice.status === "error") throw serverSlice.error;
  if (useFallback && visibleIds.status === "error") throw visibleIds.error;
  if (useFallback && allocations.status === "error") throw allocations.error;
  if (useFallback && manual.status === "error") throw manual.error;
  if (useFallback && serverFact.status === "error") throw serverFact.error;

  if (serverSlice.status === "ready" && serverSlice.value != null) {
    return {
      sources,
      ready: true,
      calendar: serverSlice.value.calendar,
      today: serverSlice.value.today || clientToday,
      loadingSettings: settings.status === "loading",
      configIssues,
      effectiveDdsIds: serverSlice.value.effectiveDdsIds,
      hasStatusField: serverSlice.value.hasStatusField,
    };
  }

  return {
    sources,
    ready: fallbackReady,
    calendar: fallbackCalendar,
    today: clientToday,
    loadingSettings: settings.status === "loading",
    configIssues,
    effectiveDdsIds: resolvedServerFact?.effectiveIds ?? null,
    hasStatusField: resolvedServerFact?.hasStatusField ?? false,
  };
}
