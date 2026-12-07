import type { ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { formatEntityDecimalTotal } from "@/entities/entity";
import { cn } from "@/shared/lib/cn";
import type { DdsWalletTimelineColumn } from "./wallet-summary/model";

/**
 * Row tints of the DDS report sections: blue — balances, grey — reference
 * rows that never join the money totals.
 */
const ROW_TONE = {
  section: { tint: "#3b82f622", cell: "#3b82f628" },
  reference: { tint: "#64748b14", cell: null },
} as const;

type DdsRowTone = keyof typeof ROW_TONE;

const ROW_LABEL_CLASS =
  "text-[11px] font-normal leading-none tracking-normal normal-case";

type DdsTimelineRowProps = {
  label: string;
  depth: number;
  columns: readonly DdsWalletTimelineColumn[];
  listWidth: number;
  chartWidth: number;
  columnWidth: number;
  rowHeight: number;
  /** Weekend tint for day scale. */
  isWeekendColumn?: (column: DdsWalletTimelineColumn) => boolean;
  expandable?: boolean;
  collapsed?: boolean;
  onToggle?: () => void;
  strong?: boolean;
  tone?: DdsRowTone;
  /** Content of one period cell. */
  children: (column: DdsWalletTimelineColumn, columnIndex: number) => ReactNode;
};

/** A row of a DDS report section: sticky label + one cell per period. */
export function DdsTimelineRow({
  label,
  depth,
  columns,
  listWidth,
  chartWidth,
  columnWidth,
  rowHeight,
  isWeekendColumn,
  expandable = false,
  collapsed = false,
  onToggle,
  strong = false,
  tone = "section",
  children,
}: DdsTimelineRowProps) {
  const { tint } = ROW_TONE[tone];
  return (
    <div
      className="flex h-7 shrink-0 border-b border-border/50"
      style={{ height: rowHeight, backgroundColor: tint }}
    >
      <button
        type="button"
        className={cn(
          "sticky left-0 z-10 flex h-full shrink-0 items-center gap-1.5 border-r border-border pr-2 text-left shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)]",
          ROW_LABEL_CLASS,
          "bg-card text-foreground",
          expandable && "hover:bg-muted/40",
          strong && "font-medium",
        )}
        style={{
          width: listWidth,
          paddingLeft: 8 + depth * 14,
          backgroundImage: `linear-gradient(${tint}, ${tint})`,
        }}
        aria-expanded={expandable ? !collapsed : undefined}
        onClick={() => {
          if (expandable) onToggle?.();
        }}
      >
        {expandable ? (
          collapsed ? (
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          )
        ) : (
          <span className="size-3.5 shrink-0" aria-hidden />
        )}
        <span className="min-w-0 flex-1 truncate leading-none">{label}</span>
      </button>
      <div className="flex h-full shrink-0" style={{ width: chartWidth }}>
        {columns.map((column, columnIndex) => (
          <div
            key={column.key}
            className={cn(
              "flex h-full items-stretch border-l border-border/40 p-0",
              isWeekendColumn?.(column) && "bg-muted/30",
            )}
            style={{ width: columnWidth }}
          >
            {children(column, columnIndex)}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Amount cell of a DDS report row: whole rubles, the exact sum in a tooltip. */
export function DdsTimelineAmountCell({
  value,
  title,
  strong = false,
  tone = "section",
}: {
  value: number | null | undefined;
  title?: string;
  strong?: boolean;
  tone?: DdsRowTone;
}) {
  if (value == null) return null;
  const label = formatEntityDecimalTotal(value, 0);
  const cell = ROW_TONE[tone].cell;
  return (
    <div
      className={cn(
        "flex size-full min-w-0 items-center justify-center border-0 px-1.5 text-center text-[11px] leading-none tabular-nums",
        strong ? "font-medium" : "font-normal",
      )}
      style={{
        backgroundColor: cell ?? undefined,
        color: "var(--foreground)",
      }}
      title={title ?? label}
    >
      <span className="truncate">{label}</span>
    </div>
  );
}
