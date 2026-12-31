/**
 * The cells of one register row, from the date to the row menu. The same
 * cells draw the lines of the table and the records inside the opened
 * details of a line.
 */

import { Fragment, type ReactNode } from "react";
import { MoreHorizontal, type LucideIcon } from "lucide-react";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { TableCell } from "@/shared/ui/table";
import { cn } from "@/shared/lib/cn";
import { formatDateDisplay } from "@/shared/lib/format-date";
import {
  DDS_EXPENSE_AMOUNT_CLASS,
  DDS_INCOME_AMOUNT_CLASS,
} from "../../dds/amount-tone";
import { WALLET_PART_LABELS } from "../../dds/wallet-parts";
import { formatMoney } from "../../finance-dashboards/lib/format";
import type { DdsRegisterColumnKey } from "../model/columns";
import { ddsReplacedLabel } from "../model/correction";
import type { DdsRegistryLine } from "../model/group";
import type { DdsRegistryRow } from "../model/types";

/** One line of a row menu; `danger` marks the ones that remove something. */
export type DdsRowAction = {
  icon: LucideIcon;
  label: string;
  pick: () => void;
  danger?: boolean;
};

const CELL_CLASS = "px-2 py-1.5 text-xs";
/** Text cells end with an ellipsis; the full text stays in the tooltip. */
const TEXT_CELL_CLASS = cn(CELL_CLASS, "truncate");
/** A state mark under the date of a cell («архив», «исправлена», «· часть N»). */
export const BADGE_CLASS =
  "rounded bg-muted px-1 py-0.5 text-[10px] font-medium text-muted-foreground";

function moneyCell(value: number | null): string {
  return value == null ? "—" : formatMoney(value);
}

function entryDateLabel(value: string | null): string {
  return value ? formatDateDisplay(value) : "—";
}

/** The safe the line names: a transfer's — its legs' («— → Сейф Валя»). */
function lineSafeLabel(
  transfer: boolean,
  legs: readonly DdsRegistryRow[] | null,
  safeName: string | null,
): string | null {
  if (!transfer || !legs) return safeName;
  // One leg when a filter left it alone in the list.
  if (legs.length === 1) return legs[0].safeName;
  const [from, to] = legs;
  if (!from?.safeName && !to?.safeName) return null;
  return `${from?.safeName ?? "—"} → ${to?.safeName ?? "—"}`;
}

function amountToneClass(movement: DdsRegistryRow["movement"]): string {
  if (movement === "Поступление") return DDS_INCOME_AMOUNT_CLASS;
  if (movement === "Выбытие") return DDS_EXPENSE_AMOUNT_CLASS;
  return "";
}

/**
 * The cells of one record. A transfer (`line.legs`) is one line of the
 * table: both wallets in the wallet cell, «Перевод» for its type, its
 * amounts in a neutral tone — the money leaves one wallet and arrives on
 * another, it is neither an income nor an expense.
 */
export function RegistryRowCells({
  line,
  columnKeys,
  showWalletPart,
  leading,
  dateAction,
  note,
  actions,
}: {
  line: DdsRegistryLine;
  columnKeys: readonly DdsRegisterColumnKey[];
  showWalletPart: boolean;
  /** Before the date: indent of a record inside opened details. */
  leading?: ReactNode;
  /** Immediately after the date: expander toggle for a line with details. */
  dateAction?: ReactNode;
  /** A note on a record of the details («исходник», «часть 1»). */
  note?: ReactNode;
  actions: readonly DdsRowAction[];
}) {
  const row = line.row;
  const transfer = line.legs !== null;
  const route =
    row.transferFromWalletName && row.transferToWalletName
      ? `${row.transferFromWalletName} → ${row.transferToWalletName}`
      : null;
  const safe = lineSafeLabel(transfer, line.legs, row.safeName);
  // A part of a wallet follows it: «Кошелёк · депозит».
  const walletPartLabel =
    transfer || !showWalletPart || row.walletPart === "main"
      ? null
      : WALLET_PART_LABELS[row.walletPart];
  const walletTitle =
    transfer && route
      ? route
      : [row.walletName, walletPartLabel].filter(Boolean).join(" · ") ||
        undefined;
  const cells: Record<DdsRegisterColumnKey, ReactNode> = {
    date: (
      <TableCell className={cn(CELL_CLASS, "whitespace-nowrap")}>
        <span className="flex items-center gap-1">
          {leading}
          {/* The marks fold under the date: they never widen the column. */}
          <span className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
            {entryDateLabel(row.entryDate)}
            {dateAction}
            {note}
            {row.isArchived ? <span className={BADGE_CLASS}>архив</span> : null}
            {row.isReplaced ? (
              <span
                className={BADGE_CLASS}
                title="Для вашего уровня заменена другой записью"
              >
                {ddsReplacedLabel(row)}
              </span>
            ) : null}
            {row.isCorrection ? (
              <span
                className={BADGE_CLASS}
                title="Исправление: действует взамен исходной записи"
              >
                испр.
              </span>
            ) : null}
          </span>
        </span>
      </TableCell>
    ),
    number: (
      <TableCell className={cn(TEXT_CELL_CLASS, "tabular-nums")}>
        {row.number ?? "—"}
      </TableCell>
    ),
    amountWithVat: (
      <TableCell
        className={cn(
          CELL_CLASS,
          "tabular-nums",
          !transfer && amountToneClass(row.movement),
        )}
      >
        {moneyCell(row.amountWithVat)}
      </TableCell>
    ),
    vat: (
      <TableCell className={cn(CELL_CLASS, "tabular-nums")}>
        {moneyCell(row.vat)}
      </TableCell>
    ),
    amountWithoutVat: (
      <TableCell className={cn(CELL_CLASS, "tabular-nums")}>
        {moneyCell(row.amountWithoutVat)}
      </TableCell>
    ),
    legalEntity: (
      <TableCell
        className={TEXT_CELL_CLASS}
        title={row.legalEntityName ?? undefined}
      >
        {row.legalEntityName ?? "—"}
      </TableCell>
    ),
    wallet: (
      <TableCell className={TEXT_CELL_CLASS} title={walletTitle}>
        {transfer && route ? (
          // A line each: on one, a long route loses the wallet it goes to.
          <>
            <span className="block truncate">{row.transferFromWalletName}</span>
            <span className="block truncate">→ {row.transferToWalletName}</span>
          </>
        ) : (
          <>
            {row.walletName ?? "—"}
            {walletPartLabel ? (
              <span className="ml-1 text-[10px] text-muted-foreground">
                · {walletPartLabel}
              </span>
            ) : null}
          </>
        )}
      </TableCell>
    ),
    safe: (
      <TableCell className={TEXT_CELL_CLASS} title={safe ?? undefined}>
        {safe ?? "—"}
      </TableCell>
    ),
    counterparty: (
      <TableCell
        className={TEXT_CELL_CLASS}
        title={row.counterpartyName ?? undefined}
      >
        {row.counterpartyName ?? "—"}
      </TableCell>
    ),
    name: (
      <TableCell className={TEXT_CELL_CLASS} title={row.name ?? undefined}>
        {row.name ?? "—"}
      </TableCell>
    ),
    article: (
      <TableCell
        className={TEXT_CELL_CLASS}
        title={row.articleName ?? undefined}
      >
        {row.articleName ?? "—"}
        {row.isInternalTransfer && !transfer ? (
          <span className="ml-1 text-[10px] text-muted-foreground">
            (перевод)
          </span>
        ) : null}
        {row.splitPosition ? (
          <span className="ml-1 text-[10px] text-muted-foreground">
            · часть {row.splitPosition}
          </span>
        ) : null}
      </TableCell>
    ),
    project: (
      <TableCell
        className={TEXT_CELL_CLASS}
        title={row.projectName ?? undefined}
      >
        {row.projectName ?? "—"}
      </TableCell>
    ),
    rbpMonths: (
      <TableCell className={cn(CELL_CLASS, "tabular-nums")}>
        {row.rbpMonths ?? "—"}
      </TableCell>
    ),
    movement: (
      <TableCell
        className={TEXT_CELL_CLASS}
        title={transfer ? "Перевод" : (row.movement ?? undefined)}
      >
        {transfer ? "Перевод" : (row.movement ?? "—")}
      </TableCell>
    ),
    activity: (
      <TableCell
        className={TEXT_CELL_CLASS}
        title={row.activityType ?? undefined}
      >
        {row.activityType ?? "—"}
      </TableCell>
    ),
    verified: (
      <TableCell className={CELL_CLASS}>
        {row.isVerified ? "Да" : "—"}
      </TableCell>
    ),
    status: (
      <TableCell
        className={TEXT_CELL_CLASS}
        title={row.statusName ?? undefined}
      >
        {row.statusName ?? "—"}
      </TableCell>
    ),
    actions: <RowActionsCell actions={actions} />,
  };
  return columnKeys.map((key) => <Fragment key={key}>{cells[key]}</Fragment>);
}

/** The «⋮» of a row; an empty cell when the viewer has nothing to do with it. */
export function RowActionsCell({
  actions,
}: {
  actions: readonly DdsRowAction[];
}) {
  return (
    <TableCell className={cn(CELL_CLASS, "pr-2 text-right")}>
      {/* The block wrapper keeps the row at the text height. */}
      <div className="-my-1.5 -mr-1 flex h-7 items-center justify-end">
        {actions.length === 0 ? null : (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-7"
                  aria-label="Действия с операцией"
                />
              }
            >
              <MoreHorizontal className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {actions.map((action) => {
                const Icon = action.icon;
                return (
                  <DropdownMenuItem
                    key={action.label}
                    variant={action.danger ? "destructive" : "default"}
                    onClick={action.pick}
                  >
                    <Icon className="mr-2 size-4" />
                    {action.label}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </TableCell>
  );
}
