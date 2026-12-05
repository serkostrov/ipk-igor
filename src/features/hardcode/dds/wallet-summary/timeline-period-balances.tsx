import {
  DdsWalletTimelineSection,
  type DdsWalletTimelineSectionProps,
} from "./timeline-section";

type DdsWalletTimelinePeriodBalancesProps = Omit<
  DdsWalletTimelineSectionProps,
  "metric" | "title"
>;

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
