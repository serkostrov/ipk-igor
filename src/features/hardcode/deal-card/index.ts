export {
  CONTRACT_STAGE_ENTITY_KEYS,
  isContractStagesEntity,
  isDealsEntity,
} from "./match";
export {
  getDealCardSection,
  withDealCardHardcodeTabs,
  type DealCardSection,
} from "./model/tabs";
export {
  STAGE_PAYMENTS_HARDCODE_TAB_ID,
  STAGE_PAYMENTS_HARDCODE_TAB_NAME,
  createStagePaymentsHardcodeTab,
  isStagePaymentsHardcodeTab,
  withStagePaymentsHardcodeTab,
} from "./model/stage-payments-tab";
export {
  resolveDealCardVisibility,
  type DealCardVisibility,
} from "./model/visibility";
export {
  DealCardHardcodeSlot,
  DealLinkedTabExtras,
} from "./ui/DealCardHardcodeSlot";
export { DealPaymentCalendarPanel } from "./ui/DealPaymentCalendarPanel";
export { StagePaymentsHardcodeSlot } from "./ui/StagePaymentsHardcodeSlot";
export { useStagePaymentsDds } from "./lib/use-stage-payments-dds";
export { DealFinanceSummary } from "./ui/DealFinanceSummary";
