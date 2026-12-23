import { useMemo } from "react";
import { Loader } from "@/shared/ui/loader";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { todayIsoDate } from "@/shared/lib/business-days";
import {
  formatEntityDecimalTotal,
  useEntityConfig,
  type Entity,
} from "@/entities/entity";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { loadDdsSettings } from "../../finance-dashboards/api/dds-settings-api";
import { useDdsWalletBalances } from "../../dds-registry/lib/use-dds-balances";
import { buildDdsBalanceTable } from "../../dds-registry/model/balances";
import { DdsWalletSummaryTable } from "../../dds/wallet-summary/ui";
import type { PaymentRegistryReserve } from "../model/registry-board";

const ALL_WALLETS: string[] = [];
const ALL_LEGALS: string[] = [];

function ReserveTable({ reserve }: { reserve: PaymentRegistryReserve }) {
  return (
    <section aria-label="Зарезервировано в оплату" className="mt-2">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="h-8">Зарезервировано в оплату</TableHead>
            <TableHead className="h-8 text-right">Сумма с НДС</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {reserve.rows.length === 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell className="py-1 text-muted-foreground">
                Нет платежей в статусе «Ожидает оплаты»
              </TableCell>
              <TableCell className="py-1 text-right tabular-nums">
                {formatEntityDecimalTotal(0)}
              </TableCell>
            </TableRow>
          ) : (
            reserve.rows.map((row) => (
              <TableRow key={row.legalId} className="hover:bg-transparent">
                <TableCell className="py-1">{row.legalName}</TableCell>
                <TableCell className="py-1 text-right tabular-nums">
                  {formatEntityDecimalTotal(row.amount)}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
        {reserve.rows.length > 0 ? (
          <TableFooter>
            <TableRow className="hover:bg-transparent">
              <TableCell className="py-1 font-medium">Итого</TableCell>
              <TableCell className="py-1 text-right font-medium tabular-nums">
                {formatEntityDecimalTotal(reserve.total)}
              </TableCell>
            </TableRow>
          </TableFooter>
        ) : null}
      </Table>
    </section>
  );
}

function WalletBalancesPanel({
  entity,
  reserve,
}: {
  entity: Entity;
  reserve?: PaymentRegistryReserve;
}) {
  const today = todayIsoDate();
  const walletBalances = useDdsWalletBalances({
    entity,
    walletIds: ALL_WALLETS,
    legalIds: ALL_LEGALS,
    dateFrom: null,
    dateTo: today,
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

  return (
    <section aria-label="Остатки по кошелькам" className="min-w-0">
      {table.rows.length > 0 ? (
        <DdsWalletSummaryTable
          compact
          rows={table.rows}
          partRows={table.partRows}
          safeRows={table.safeRows}
          legalGroups={table.legalGroups}
          enablePartBreakdown
          closingOnly
        />
      ) : null}
      {reserve ? <ReserveTable reserve={reserve} /> : null}
    </section>
  );
}

/**
 * Wallet remainders for the payment registry, as of the current date.
 * The DDS journal keeps the full period cash-flow table.
 */
export function PaymentRegistryWalletBalances({
  reserve,
}: {
  reserve?: PaymentRegistryReserve;
}) {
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

  if (!operations) {
    return reserve ? <ReserveTable reserve={reserve} /> : null;
  }
  return <WalletBalancesPanel entity={operations} reserve={reserve} />;
}
