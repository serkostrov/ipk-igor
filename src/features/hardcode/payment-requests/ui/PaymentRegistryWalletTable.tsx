import { useMemo, type ReactNode } from "react";
import {
  formatEntityDecimalTotal,
  type EntityAggregateRow,
} from "@/entities/entity";
import { cn } from "@/shared/lib/cn";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { DDS_EXPENSE_AMOUNT_CLASS } from "../../dds/amount-tone";
import type { DdsWalletSummaryLegalGroup } from "../../dds/wallet-summary/model";
import {
  paymentRegistryReserveAmount,
  paymentRegistryUnallocatedRemainder,
  type PaymentRegistryReserve,
} from "../model/registry-board";

const UNASSIGNED_LEGAL_ID = "__none__";
const UNASSIGNED_LEGAL_NAME = "Без юрлица";

type LegalMoneyGroup = DdsWalletSummaryLegalGroup & {
  remainder: number;
  reserve: number;
  unallocated: number;
};

function remainderOf(row: EntityAggregateRow): number {
  return row.cashFlow?.closing ?? 0;
}

function MoneyCell({
  value,
  strong = false,
  muted = false,
}: {
  value: number | null;
  strong?: boolean;
  muted?: boolean;
}) {
  return (
    <TableCell
      className={cn(
        "py-1 text-right tabular-nums",
        strong && "font-medium",
        muted && "text-muted-foreground",
        value != null && value < 0 && DDS_EXPENSE_AMOUNT_CLASS,
      )}
    >
      {value == null ? "" : formatEntityDecimalTotal(value)}
    </TableCell>
  );
}

function mergeLegalGroups(
  legalGroups: readonly DdsWalletSummaryLegalGroup[],
  reserve: PaymentRegistryReserve,
): LegalMoneyGroup[] {
  const groups: LegalMoneyGroup[] = legalGroups.map((group) => {
    const remainder = group.wallets.reduce(
      (sum, wallet) => sum + remainderOf(wallet),
      0,
    );
    const reserved = paymentRegistryReserveAmount(
      reserve,
      group.legalEntityId,
      group.legalEntityLabel,
    );
    return {
      ...group,
      remainder,
      reserve: reserved,
      unallocated: paymentRegistryUnallocatedRemainder(remainder, reserved),
    };
  });

  const seenIds = new Set(groups.map((group) => group.legalEntityId));
  const seenNames = new Set(
    groups.map((group) =>
      group.legalEntityLabel.trim().toLocaleLowerCase("ru"),
    ),
  );
  for (const row of reserve.rows) {
    if (seenIds.has(row.legalId)) continue;
    if (seenNames.has(row.legalName.trim().toLocaleLowerCase("ru"))) continue;
    groups.push({
      legalEntityId: row.legalId,
      legalEntityLabel: row.legalName,
      wallets: [],
      remainder: 0,
      reserve: row.amount,
      unallocated: paymentRegistryUnallocatedRemainder(0, row.amount),
    });
  }

  groups.sort((left, right) => {
    if (left.legalEntityId === UNASSIGNED_LEGAL_ID) return 1;
    if (right.legalEntityId === UNASSIGNED_LEGAL_ID) return -1;
    return left.legalEntityLabel.localeCompare(right.legalEntityLabel, "ru");
  });
  return groups;
}

export function PaymentRegistryWalletTable({
  legalGroups,
  reserve,
}: {
  legalGroups: readonly DdsWalletSummaryLegalGroup[];
  reserve: PaymentRegistryReserve;
}) {
  const groups = useMemo(
    () => mergeLegalGroups(legalGroups, reserve),
    [legalGroups, reserve],
  );

  const footer = useMemo(
    () =>
      groups.reduce(
        (acc, group) => ({
          remainder: acc.remainder + group.remainder,
          reserve: acc.reserve + group.reserve,
          unallocated: acc.unallocated + group.unallocated,
        }),
        { remainder: 0, reserve: 0, unallocated: 0 },
      ),
    [groups],
  );

  if (groups.length === 0) return null;

  const bodyRows: ReactNode[] = [];
  for (const group of groups) {
    const singleWallet = group.wallets.length === 1 ? group.wallets[0] : null;
    const walletLabel = singleWallet?.groups[0]?.label ?? "";

    bodyRows.push(
      <TableRow key={group.legalEntityId} className="hover:bg-transparent">
        <TableCell className="whitespace-nowrap py-1 font-medium text-foreground">
          {group.legalEntityLabel || UNASSIGNED_LEGAL_NAME}
        </TableCell>
        <TableCell className="whitespace-nowrap py-1 font-medium">
          {singleWallet ? walletLabel : group.wallets.length > 1 ? "" : "—"}
        </TableCell>
        <MoneyCell value={group.remainder} strong />
        <MoneyCell value={group.reserve} strong />
        <MoneyCell value={group.unallocated} strong />
      </TableRow>,
    );

    if (group.wallets.length < 2) continue;
    for (const wallet of group.wallets) {
      bodyRows.push(
        <TableRow key={wallet.key} className="bg-muted/10 hover:bg-muted/20">
          <TableCell className="py-1" />
          <TableCell className="whitespace-nowrap py-1 pl-6 text-sm text-muted-foreground">
            {wallet.groups[0]?.label ?? "—"}
          </TableCell>
          <MoneyCell value={remainderOf(wallet)} muted />
          <MoneyCell value={null} />
          <MoneyCell value={null} />
        </TableRow>,
      );
    }
  }

  const headClass = "h-8 whitespace-normal";

  return (
    <div className="flex h-full max-h-[min(24rem,46vh)] min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs">
      <Table
        containerClassName="min-h-0 flex-1 overflow-auto"
        className="h-full"
      >
        <TableHeader className="sticky top-0 z-[1] bg-card">
          <TableRow className="hover:bg-transparent">
            <TableHead className={headClass}>Юридическое лицо</TableHead>
            <TableHead className={headClass}>Кошелёк</TableHead>
            <TableHead className={cn(headClass, "text-right")}>
              Остаток
            </TableHead>
            <TableHead className={cn(headClass, "text-right")}>
              Сумма в резерве
            </TableHead>
            <TableHead className={cn(headClass, "text-right")}>
              Нераспределённый остаток
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {bodyRows}
          <TableRow
            aria-hidden
            className="h-full border-0 hover:bg-transparent"
          >
            <TableCell colSpan={5} className="p-0" />
          </TableRow>
        </TableBody>
        <TableFooter className="sticky bottom-0 z-[1] border-t border-border bg-muted">
          <TableRow className="hover:bg-transparent">
            <TableCell className="py-1 font-medium text-foreground">
              Итого
            </TableCell>
            <TableCell className="py-1" />
            <MoneyCell value={footer.remainder} strong />
            <MoneyCell value={footer.reserve} strong />
            <MoneyCell value={footer.unallocated} strong />
          </TableRow>
        </TableFooter>
      </Table>
    </div>
  );
}
