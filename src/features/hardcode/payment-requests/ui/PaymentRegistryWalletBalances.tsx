import { useMemo } from "react";
import { Loader } from "@/shared/ui/loader";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useEntityConfig, type Entity } from "@/entities/entity";
import { loadDdsSettings } from "../../finance-dashboards/api/dds-settings-api";
import { useDdsWalletBalances } from "../../dds-registry/lib/use-dds-balances";
import { buildDdsBalanceTable } from "../../dds-registry/model/balances";
import { DdsWalletSummaryTable } from "../../dds/wallet-summary/ui";

const ALL_WALLETS: string[] = [];
const ALL_LEGALS: string[] = [];

function WalletBalancesPanel({ entity }: { entity: Entity }) {
  const walletBalances = useDdsWalletBalances({
    entity,
    walletIds: ALL_WALLETS,
    legalIds: ALL_LEGALS,
    dateFrom: null,
    dateTo: null,
  });
  const table = useMemo(
    () => buildDdsBalanceTable(walletBalances.balances),
    [walletBalances.balances],
  );

  if (walletBalances.loading && table.rows.length === 0) {
    return (
      <div className="flex h-9 shrink-0 items-center">
        <Loader label="Загрузка остатков…" />
      </div>
    );
  }

  if (table.rows.length === 0) return null;

  return (
    <section aria-label="Остатки по кошелькам" className="shrink-0">
      <DdsWalletSummaryTable
        rows={table.rows}
        partRows={table.partRows}
        safeRows={table.safeRows}
        legalGroups={table.legalGroups}
        enablePartBreakdown
      />
    </section>
  );
}

/**
 * Same wallet cash-flow table as the DDS journal, for the payment registry.
 * Period is the journal default: from the starting balances, all visible wallets.
 */
export function PaymentRegistryWalletBalances() {
  const { entities } = useEntityConfig();
  const settings = useAsyncValue(loadDdsSettings, []);
  const operationsId =
    settings.status === "ready"
      ? (settings.value?.operations.entityId?.trim() ?? "")
      : "";
  const operations =
    operationsId.length > 0
      ? (entities.find((entity) => entity.id === operationsId) ?? null)
      : null;

  if (settings.status === "loading") {
    return (
      <div className="flex h-9 shrink-0 items-center">
        <Loader label="Загрузка остатков…" />
      </div>
    );
  }

  if (!operations) return null;
  return <WalletBalancesPanel entity={operations} />;
}
