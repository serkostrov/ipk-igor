import { useMemo } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { getCurrentUserRecordId } from "@/entities/entity";
import { fetchDdsSlices, type DdsSlices } from "../api/dds-slices-api";
import { buildFinanceDashboardData } from "../model/dds-calculations";
import { localIsoDate } from "../model/period";
import type {
  DashboardBalanceView,
  FinanceDashboardData,
} from "../model/types";

const EMPTY_SLICES: DdsSlices = {
  entries: [],
  categories: [],
  wallets: [],
  legalEntities: [],
  projects: [],
  plannedReceipts: [],
  plannedOutflows: [],
  hasOperations: false,
  hasArticles: false,
  hasWallets: false,
};

export function useDdsDashboard(input: {
  dateFrom: string;
  dateTo: string;
  selectedLegalIds: readonly string[];
  selectedWalletIds: readonly string[];
  selectedProjectIds: readonly string[];
  balanceView: DashboardBalanceView;
}): {
  data: FinanceDashboardData;
  legalEntities: Array<{ id: string; name: string }>;
  wallets: Array<{ id: string; name: string; legalEntityId: string | null }>;
  projects: Array<{ id: string; name: string }>;
  hasDdsEntity: boolean;
  hasWalletsEntity: boolean;
  hasArticlesEntity: boolean;
} {
  const today = useMemo(() => localIsoDate(), []);

  // The backend RPC prepares the normalized source arrays. It depends only on
  // the viewer — period / legal / wallet / project filters are applied
  // client-side in the calculation below, so changing a filter re-computes
  // without a refetch.
  const slices = useAsyncValue(async () => {
    const userId = getCurrentUserRecordId();
    return fetchDdsSlices({ userId });
  }, []);
  if (slices.status === "error") throw slices.error;
  const ready = slices.status === "ready" ? slices.value : EMPTY_SLICES;

  const data = useMemo(
    () =>
      buildFinanceDashboardData({
        balanceView: input.balanceView,
        dateFrom: input.dateFrom,
        dateTo: input.dateTo,
        today,
        entries: ready.entries,
        categories: ready.categories,
        wallets: ready.wallets,
        plannedReceipts: ready.plannedReceipts,
        plannedOutflows: ready.plannedOutflows,
        selectedLegalIds: input.selectedLegalIds,
        selectedWalletIds: input.selectedWalletIds,
        selectedProjectIds: input.selectedProjectIds,
      }),
    [
      ready,
      today,
      input.balanceView,
      input.dateFrom,
      input.dateTo,
      input.selectedLegalIds,
      input.selectedWalletIds,
      input.selectedProjectIds,
    ],
  );

  const wallets = useMemo(
    () =>
      ready.wallets
        .filter((wallet) => wallet.is_active)
        .map((wallet) => ({
          id: wallet.id,
          name: wallet.name,
          legalEntityId: wallet.legal_entity_id,
        })),
    [ready.wallets],
  );

  return {
    data,
    legalEntities: ready.legalEntities,
    wallets,
    projects: ready.projects,
    hasDdsEntity: ready.hasOperations,
    hasWalletsEntity: ready.hasWallets,
    hasArticlesEntity: ready.hasArticles,
  };
}
