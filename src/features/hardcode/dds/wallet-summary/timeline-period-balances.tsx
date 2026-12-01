import type { Entity, EntityRecord } from "@/entities/entity";
import { DdsWalletTimelineSection } from "./timeline-section";
import type { DdsWalletTimelineColumn } from "./use-wallet-timeline-cashflow";

type DdsWalletTimelinePeriodBalancesProps = {
  entity: Entity;
  historyRecords: EntityRecord[];
  columns: DdsWalletTimelineColumn[];
  listWidth: number;
  chartWidth: number;
  columnWidth: number;
  rowHeight: number;
  isWeekendColumn?: (column: DdsWalletTimelineColumn) => boolean;
  /**
   * Align values with the calendar's plan[/deviation]/fact header.
   * 2 = plan+fact, 3 = plan+deviation+fact.
   */
  paymentColumnCount?: 2 | 3;
};

/**
 * DDS timeline footer: closing balance tree (wallets × parts) at the bottom.
 */
export function DdsWalletTimelinePeriodBalances(
  props: DdsWalletTimelinePeriodBalancesProps,
) {
  return (
    <DdsWalletTimelineSection
      {...props}
      metric="closing"
      title="Остаток на конец периода"
    />
  );
}
