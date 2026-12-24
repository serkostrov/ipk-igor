import { useMemo } from "react";
import { Loader } from "@/shared/ui/loader";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { todayIsoDate } from "@/shared/lib/business-days";
import {
  useEntityConfig,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { useDisplayValueContext } from "@/entities/access";
import { loadDdsSettings } from "../../finance-dashboards/api/dds-settings-api";
import { useDdsWalletBalances } from "../../dds-registry/lib/use-dds-balances";
import { buildDdsBalanceTable } from "../../dds-registry/model/balances";
import {
  buildPaymentRegistryReserve,
  type PaymentRegistryReserve,
} from "../model/registry-board";
import { PaymentRegistryWalletTable } from "./PaymentRegistryWalletTable";

const ALL_WALLETS: string[] = [];
const ALL_LEGALS: string[] = [];

function CombinedBalances({
  legalGroups,
  reserve,
}: {
  legalGroups: ReturnType<typeof buildDdsBalanceTable>["legalGroups"];
  reserve: PaymentRegistryReserve;
}) {
  if (legalGroups.length === 0 && reserve.rows.length === 0) return null;
  return (
    <section
      aria-label="Остатки по кошелькам"
      className="flex h-full min-h-0 min-w-0 flex-col"
    >
      <PaymentRegistryWalletTable legalGroups={legalGroups} reserve={reserve} />
    </section>
  );
}

function WalletBalancesWithDds({
  operations,
  reserve,
}: {
  operations: Entity;
  reserve: PaymentRegistryReserve;
}) {
  const today = todayIsoDate();
  const walletBalances = useDdsWalletBalances({
    entity: operations,
    walletIds: ALL_WALLETS,
    legalIds: ALL_LEGALS,
    dateFrom: null,
    dateTo: today,
  });
  const table = useMemo(
    () => buildDdsBalanceTable(walletBalances.balances),
    [walletBalances.balances],
  );

  if (walletBalances.loading && table.legalGroups.length === 0) {
    return (
      <div className="flex h-9 shrink-0 items-center">
        <Loader label="Загрузка остатков…" />
      </div>
    );
  }

  return <CombinedBalances legalGroups={table.legalGroups} reserve={reserve} />;
}

function WalletBalancesPanel({
  operations,
  registry,
  records,
}: {
  operations: Entity | null;
  registry: Entity;
  records: readonly EntityRecord[];
}) {
  const valueContext = useDisplayValueContext(registry);
  const reserve = useMemo(
    () => buildPaymentRegistryReserve(valueContext, registry, records),
    [records, registry, valueContext],
  );

  if (!operations) {
    return <CombinedBalances legalGroups={[]} reserve={reserve} />;
  }

  return <WalletBalancesWithDds operations={operations} reserve={reserve} />;
}

/**
 * Wallet remainders for the payment registry, as of the current date.
 * The summary shows the current wallet remainder, the reserved amount and
 * the unallocated remainder of each legal entity.
 */
export function PaymentRegistryWalletBalances({
  entity,
  records,
}: {
  entity: Entity;
  records: readonly EntityRecord[];
}) {
  const { entities } = useEntityConfig();
  const settings = useAsyncValue(loadDdsSettings, []);
  const operationsId =
    settings.status === "ready"
      ? (settings.value?.operations.entityId?.trim() ?? "")
      : "";
  const operations =
    operationsId.length > 0
      ? (entities.find((item) => item.id === operationsId) ?? null)
      : null;

  if (settings.status === "loading") {
    return (
      <div className="flex h-9 shrink-0 items-center">
        <Loader label="Загрузка остатков…" />
      </div>
    );
  }

  return (
    <WalletBalancesPanel
      operations={operations}
      registry={entity}
      records={records}
    />
  );
}
