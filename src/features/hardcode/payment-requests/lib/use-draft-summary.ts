import { useMemo, useSyncExternalStore } from "react";
import {
  useErRecordsPage,
  type Entity,
  type ErPageQuery,
} from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  getContractPaymentSettingsVersion,
  loadContractPaymentSettings,
  subscribeContractPaymentSettings,
} from "../../deal-card/model/contract-payment-settings";
import {
  formatPaymentRequestDraftSummary,
  paymentRequestDraftQueries,
  resolvePaymentRequestDraftBindings,
} from "../model/draft-summary";

/**
 * Money summary of the «Черновик» column on the payment-request kanban,
 * counted on the server over the same records as the column: `board` is the
 * kanban's page query (search, filters, hidden options). `null` for any
 * other column or entity, and while loading — the caller shows the count.
 */
export function usePaymentRequestDraftSummary(
  entity: Entity,
  groupFieldId: string,
  columnId: string,
  board: ErPageQuery | null,
): string | null {
  const settingsVersion = useSyncExternalStore(
    subscribeContractPaymentSettings,
    getContractPaymentSettingsVersion,
    getContractPaymentSettingsVersion,
  );
  const settings = useAsyncValue(loadContractPaymentSettings, [
    settingsVersion,
  ]);
  const settingsValue = settings.status === "ready" ? settings.value : null;

  const queries = useMemo(() => {
    if (!board) return null;
    const bindings = resolvePaymentRequestDraftBindings(
      entity,
      settingsValue,
      groupFieldId,
      columnId,
    );
    return bindings
      ? paymentRequestDraftQueries(bindings, columnId, board)
      : null;
  }, [board, columnId, entity, groupFieldId, settingsValue]);

  const entityId = queries ? entity.id : null;
  const totals = useErRecordsPage(entityId, queries?.totals ?? null);
  const missingRate = useErRecordsPage(entityId, queries?.missingRate ?? null);

  if (!queries || !totals.data || !missingRate.data) return null;
  return formatPaymentRequestDraftSummary(totals.data, missingRate.data);
}
