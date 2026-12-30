export { getPaymentRequestDraftSummary } from "./payment-requests/model/draft-summary";
export {
  AttendanceClockCard,
  EmployeePayrollPanel,
  PaymentRequestFillButton,
  PayrollPage,
  PayrollSettings,
} from "./payroll";
export {
  isEmployeePaymentRequest,
  isUsersPayrollTab,
} from "./payroll/model/tabs";
export {
  isPaymentDistributionSplitTask,
  isPaymentRegistryEntity,
  isPaymentRequestDistributionToPayMove,
  isPaymentRequestEntity,
} from "./payment-requests/model/match";
export { maybeSendPaymentRequestToPayOnStageChange } from "./payment-requests/lib/maybe-send-payment-to-pay";
export { PaymentSendToPayDialogHost } from "./payment-requests/ui/PaymentSendToPayDialogHost";
export {
  isPaymentRegistryActionsHardcodeTab,
  withPaymentRegistryActionsHardcodeTab,
} from "./payment-requests/model/registry-actions-tab";
export { PaymentDistributionSplitPanel } from "./payment-requests/ui/PaymentDistributionSplitPanel";
export { PaymentRegistryActionsSlot } from "./payment-requests/ui/PaymentRegistryActionsSlot";
export { PaymentRegistrySplitDialog } from "./payment-requests/ui/PaymentRegistrySplitDialog";
export { PaymentRegistryWalletBalances } from "./payment-requests/ui/PaymentRegistryWalletBalances";
export {
  PAYMENT_REGISTRY_COLUMNS,
  buildPaymentRegistryReserve,
  excludePaymentRegistryPaidStatusOptions,
  isPaymentRegistryDistributionRecord,
  isPaymentRegistryPaidRecord,
  isPaymentRegistryPaidStatusOption,
  paymentRegistryColumnAmount,
  paymentRegistryColumnId,
  paymentRegistryDesiredDate,
  paymentRegistryReserveAmount,
  paymentRegistryStatusName,
  paymentRegistryUnallocatedRemainder,
  type PaymentRegistryReserve,
} from "./payment-requests/model/registry-board";
export {
  applyPaymentRequestRelationCascade,
  isPaymentRequestRelationCascadeField,
} from "./payment-requests/model/relation-cascade";
export { isDdsOperationsEntity } from "./dds/match";
export { PaymentPlanLinkSection } from "./payment-calendar/ui/PaymentPlanLinkSection";
export type { ReceiptDraft } from "./payment-calendar/ui/PaymentCalendarPage";
export {
  savePaymentPlanLinks,
  validatePaymentPlanLinks,
} from "./payment-calendar/lib/plan-link-actions";
export type { PlanLinkItem } from "./payment-calendar/model/plan-links";

export {
  applyTkpGipDepartmentUsers,
  type TkpGipDepartmentUsersResult,
} from "./tkp-gip/apply-gip-department-users";
export {
  dedupeDeptCalculationSiblingPairs,
  ensureDeptCalculationGipRows,
  persistDeptCalculationRelatedUpdate,
  syncDeptCalculationCatalogManagers,
} from "./tkp-gip/fan-out-related-persist";
export {
  maybeEnsureDeptCalculationGipAfterStageChange,
  maybeEnsureDeptCalculationGipForParent,
  maybeEnsureDeptCalculationGipForTask,
  tkpStageDepartmentRootsMissing,
} from "./tkp-gip/gip-filling-phase";
export {
  isTkpGipFillingStageName,
  isTkpGipFillingStageOption,
  isTkpHostOnGipFillingStage,
} from "@/entities/entity";
export {
  buildTkpGipSoftFillParentRecord,
  collectDeptCalculationRecordsForParent,
  collectDeptCalculationSiblingRecords,
  collectTkpStageDepartmentPairs,
  collectTkpStageRootIds,
  ensureTkpGipDepartmentInGroupsValue,
  findDeptCalculationUserFields,
  findDeptCalculationsGroupsField,
  findGipDepartmentRecordId,
  findTkpGipUserField,
  findTkpLeadRelationField,
  formatTkpGipDepartmentExtras,
  isDeptCalculationsEntity,
  isGipDepartmentRecord,
  isTkpAnalysisEntity,
  resolveDeptCalculationsCreateFanOut,
  resolveTkpGipLeadContext,
  resolveTkpGipUserIdsFromHost,
  serializeTkpStageDepartmentPairs,
  unionTkpStageDepartmentGroupsValues,
  withGipDepartmentPairs,
  type TkpStageDepartmentPair,
} from "./tkp-gip/match";

export {
  resolveDeptCalculationsHostFields,
  resolveDeptCalculationsSubtaskFields,
} from "./dept-calculations/model/fields";
export {
  calculateDeptCalculationsBreakdown,
  formatDeptDeadlineDays,
  formatDeptHours,
  formatDeptMoney,
  resolveDeptLineCategoryLabel,
  resolveDeptLineCost,
  resolveDeptLineTaxStatusLabel,
} from "./dept-calculations/model/aggregation";
export {
  isDeptCalcLineHoursType,
  validateDeptCalcLineValues,
} from "./dept-calculations/lib/validate-dept-calc-line";
export { resolveDeptCalculationsNestedTarget } from "./dept-calculations/model/resolve-nested";
export {
  buildDeptCalculationStageGroups,
  resolveDeptCalculationDepartmentLabel,
  resolveDeptCalculationManagerName,
} from "./dept-calculations/model/stage-groups";
export {
  filterDeptCalculationRecordsForAssignee,
  isTkpLeadGipUser,
  resolveEditableDeptCalculationRecordIds,
} from "./dept-calculations/model/assignee-records";
export { isDeptCalculationFillTask } from "./dept-calculations/lib/assert-dept-calc-lines";
export {
  deptCalcApprovalDisplayDescription,
  deptCalcApprovalRecordId,
  isDeptCalcApprovalTask,
  registerDeptCalcApprovalHooks,
} from "./dept-calculations/lib/dept-calc-approval";
export {
  isDeptCalculationsHardReadOnly,
  isTkpDeptCalcInteractiveFillTask,
  resolveDeptCalcTabEditGrant,
  roleCanEditDeptCalculations,
  type DeptCalcTabEditGrant,
} from "./dept-calculations/lib/dept-calc-tab-edit-grant";
export { addDepartmentToTkpStages } from "./dept-calculations/lib/add-department-to-stages";
export { useDeptCalcRows } from "./dept-calculations/lib/use-deptcalc-rows";
export { fetchDeptCalcRows } from "./dept-calculations/api/deptcalc-rows";
export { AddDeptCalcDepartmentDialog } from "./dept-calculations/ui/AddDeptCalcDepartmentDialog";

export { DdsRegisterView } from "./dds-registry/ui/DdsRegisterView";
export { useDdsRegisterBinding } from "./dds-registry/lib/use-dds-register";
export { useDdsHiddenRecordIds } from "./dds-registry/lib/use-dds-hidden-record-ids";
export { saveDdsCorrection } from "./dds-registry/api/registry-api";
export {
  notifyPaymentCalendarDdsChanged,
  useDetailsPostpayDate,
} from "./payment-calendar";
export { DdsReportView } from "./dds-report/ui/DdsReportView";
export { DdsMultiFilterSelect } from "./dds/ui/DdsFilterSelect";

export {
  resolveDdsAmountToneClass,
  DDS_EXPENSE_AMOUNT_CLASS,
  DDS_INCOME_AMOUNT_CLASS,
} from "./dds/amount-tone";
export {
  buildDdsWalletPartBreakdown,
  resolveDdsCashFlowConfig,
  type DdsWalletCashFlow,
  type DdsWalletPartBreakdownRow,
  type DdsWalletSummaryLegalGroup,
} from "./dds/wallet-summary/model";
export {
  matchWalletPart,
  matchWalletPartFromArticle,
  WALLET_PART_LABELS,
  WALLET_PARTS,
  type WalletPart,
} from "./dds/wallet-parts";
export {
  isCreditPart,
  isOwnCashPart,
  OWN_CASH_PARTS,
  partDisplayLabel,
  usedCreditAmount,
} from "./dds/wallet-summary/balance-engine";
export { DdsWalletSummaryTable } from "./dds/wallet-summary/ui";
export { DdsWalletTimelinePeriodBalances } from "./dds/wallet-summary/timeline-period-balances";
export { DdsWalletTimelineSection } from "./dds/wallet-summary/timeline-section";

export {
  buildProfitLossReport,
  getProfitLossRow,
  profitLossPercentValue,
  sumProfitLossValues,
} from "./opiu/model/calculation";
export {
  buildProfitLossPeriodMonths,
  buildProfitLossYearMonths,
} from "./opiu/model/months";
export type {
  ProfitLossMonth,
  ProfitLossReport,
  ProfitLossReportRow,
} from "./opiu/model/types";
export { useOpiuReport } from "./opiu/lib/use-opiu-report";
export { OpiuReportTable } from "./opiu/ui/OpiuReportTable";

export { FinanceDashboardsPage } from "./finance-dashboards/ui/FinanceDashboardsPage";
export {
  loadDdsSettings,
  readLoadedDdsSettings,
  validateDdsSettings,
} from "./finance-dashboards/api/dds-settings-api";
export { ddsRefPath } from "./finance-dashboards/model/dds-settings";

export {
  calculateReviewCostBreakdown,
  calculateReviewExecutionDurationTotal,
  formatReviewExecutionDuration,
  formatReviewExecutionDurationTotal,
  GipCostSummary,
  isValidReviewExecutionDuration,
  parseReviewExecutionDuration,
  resolveReviewGipExecutionDurationHighlight,
  reviewExpenseCategoryLabel,
  reviewGipTotalAmount,
  type ReviewGipCommercialBasis,
  type ReviewGipCostCalculation,
  type ReviewGipCostGroup,
  type ReviewGipCostItem,
} from "./tkp-gip-cost";

export {
  appendTkpPriceRevision,
  buildTkpCommercialDocumentFile,
  buildTkpCommercialDocumentHtml,
  calculateTkpCommercialV7,
  CommercialCalculationMetrics,
  CommercialMetricDetails,
  CommercialPriceHistoryTable,
  CommercialPricingPanel,
  fetchTkpPriceRevisions,
  fmtMoney,
  formatPercent,
  TKP_COMMERCIAL_MAX_MONEY,
  TKP_COMMERCIAL_VAT_RATE,
  tkpSalePriceModeLabel,
  updateTkpPriceRevision,
  type CommercialPricingPanelSaveInput,
  type TkpCommercialCalculation,
  type TkpCommercialInput,
  type TkpPriceRevisionSummary,
  type TkpSalePriceMode,
  type UpdateTkpPriceRevisionInput,
} from "./tkp-commercial";

export {
  TkpReviewHardcodeSlot,
  type TkpReviewHardcodeSection,
} from "./tkp-review/ui/TkpReviewHardcodeSlot";
export { TkpGipExecutionDurationAsk } from "./tkp-review/ui/TkpGipExecutionDurationAsk";
export {
  isTkpChiefCostApproveAutomationTask,
  isTkpFinalCostReviewAutomationTask,
  isTkpGipFillAutomationTask,
} from "./tkp-review/lib/assert-gip-execution-duration";
export {
  findTkpCalcDeadlineField,
  resolveTkpCalcDeadlineMaxIso,
  TKP_CALC_DEADLINE_FIELD_ID,
} from "./tkp-review/lib/assert-tkp-calc-deadline";
export {
  readTkpGipExecutionDurationDays,
  writeTkpGipExecutionDurationPatch,
} from "./tkp-review/model/match-related";
export {
  isTkpChiefEngineerRole,
  isTkpCommercialGroupHeadRole,
  isTkpDepartmentHeadRole,
  isTkpDeptCalculationsBrowseOnlyRole,
  isTkpGipRole,
  isTkpLeadGipRole,
  resolveTkpReviewCostVisibility,
} from "./tkp-review/model/visibility";
export type { TkpReviewCostVisibility } from "./tkp-review/model/visibility";
export {
  filterFilesTabEntriesForDepartmentHead,
  isDepartmentHeadHiddenFilesFolder,
  isManagerDocumentsFolder,
} from "./tkp-review/lib/files-folder-visibility";
export {
  TKP_PRICE_HARDCODE_TAB_ID,
  TKP_PRICE_HARDCODE_TAB_NAME,
  createTkpPriceHardcodeTab,
  isTkpPriceHardcodeTab,
  withTkpPriceHardcodeTab,
} from "./tkp-review/model/price-tab";
export {
  isTkpCommercialPriceFormAutomationTask,
  isTkpCommercialPriceStageName,
  isTkpGipCostReviewStageName,
  isTkpHostOnCommercialPriceStage,
  shouldShowTkpPriceHardcodeTab,
} from "./tkp-review/model/commercial-stage";

export {
  findProjectsEntity,
  findProjectTasksLinkedEntity,
  isProjectsEntity,
  isProjectTasksEntity,
  PROJECT_GANTT_ENTITY_KEYS,
  PROJECT_GANTT_TASKS_ENTITY_KEYS,
  PROJECT_GANTT_HARDCODE_TAB_ID,
  PROJECT_GANTT_HARDCODE_TAB_NAME,
  createProjectGanttHardcodeTab,
  isProjectGanttHardcodeTab,
  withProjectGanttHardcodeTab,
  resolveProjectGanttVisibility,
  ProjectGanttHardcodeSlot,
  type ProjectGanttVisibility,
} from "./project-gantt";
export {
  ProjectSchedulePanel,
  ScheduleBuildWizard,
  ScheduleSettings,
  DependencyMatrix,
  commitProjectScheduleImport,
  generateProjectSchedule,
  generateProjectScheduleLinks,
  fetchProjectScheduleApprovalSlice,
  registerScheduleApprovalHooks,
  fetchProjectScheduleSlice,
  parseDepartmentTasksXlsx,
  classifyScheduleTaskName,
  generateScheduleLinks,
  calculateScheduleCpm,
} from "./project-schedule";
export {
  CONTRACT_STAGE_ENTITY_KEYS,
  DealCardHardcodeSlot,
  DealFinanceSummary,
  DealLinkedTabExtras,
  DealPaymentCalendarPanel,
  STAGE_PAYMENTS_HARDCODE_TAB_ID,
  STAGE_PAYMENTS_HARDCODE_TAB_NAME,
  StagePaymentsHardcodeSlot,
  useStagePaymentsDds,
  createStagePaymentsHardcodeTab,
  getDealCardSection,
  isContractStagesEntity,
  isDealsEntity,
  isStagePaymentsHardcodeTab,
  resolveDealCardVisibility,
  withDealCardHardcodeTabs,
  withStagePaymentsHardcodeTab,
  type DealCardSection,
  type DealCardVisibility,
} from "./deal-card";
export {
  buildTkpApprovalClearedPatch,
  findTkpApprovalListField,
  findTkpStatusField,
  readTkpApprovalState,
  resolveTkpApprovalChainReady,
  resolveTkpApprovalPendingOptionId,
  resolveTkpApproveGipStatusOptionId,
  resolveTkpSentStatusOptionId,
  TKP_APPROVAL_REVISION_KEY,
  TKP_APPROVAL_SUBMITTED_AT_KEY,
} from "./tkp-review/lib/tkp-approval";
export {
  assertTkpSendToCustomer,
  buildTkpSendClearedPatch,
  buildTkpSendToCustomerPatch,
  isTkpSendToCustomerAutomationTask,
  TKP_SEND_AT_KEY,
  TKP_SEND_CALL_AT_KEY,
  TKP_SEND_REVISION_KEY,
} from "./tkp-review/lib/assert-tkp-send-to-customer";
export {
  buildTkpApprovalApprovePatch,
  buildTkpApprovalReturnPatch,
  buildTkpApprovalResubmitPatch,
  isTkpFullyApproved,
  parseTkpApprovalStep,
  TKP_APPROVAL_HISTORY_KEY,
  TKP_APPROVAL_RETURN_TO_STEP_KEY,
  TKP_APPROVAL_STEP_KEY,
  type TkpApprovalStep,
} from "./tkp-review/lib/tkp-approval-progress";
export { resolveTkpDocumentFilesTarget } from "./tkp-review/lib/resolve-tkp-files-target";
export { useEnsureTkpFinanceIndicators } from "./tkp-review/lib/use-ensure-tkp-finance-indicators";
export {
  countTkpRevisionFilesById,
  deleteTkpRevisionFile,
  listTkpRevisionFiles,
  readTkpDocumentFileEntries,
  replaceTkpRevisionFile,
  uploadTkpRevisionFiles,
} from "./tkp-review/lib/revision-files";
export { RevisionFilesPanel } from "./tkp-review/ui/RevisionFilesPanel";
export { TkpSendToCustomerPanel } from "./tkp-review/ui/TkpSendToCustomerPanel";

export {
  appendTkpNoVolumeIssue,
  departmentReportedNoVolume,
  isNoVolumeOutcomeLabel,
  parseTkpNoVolumeIssues,
  resolveTkpNoVolumeIssue,
  TKP_NO_VOLUME_ISSUES_KEY,
  type TkpNoVolumeIssue,
} from "./tkp-volumes/model/no-volume";
export {
  collectTkpMissingSourceFromDeptRows,
  isTkpMissingSourceLocked,
  parseTkpMissingSourceData,
  saveTkpMissingSourceData,
  TKP_MISSING_SOURCE_DATA_KEY,
  TKP_MISSING_SOURCE_SUBMITTED_AT_KEY,
  type TkpMissingSourceEntry,
} from "./tkp-volumes/model/missing-source-data";
export { TkpNoVolumeBanner } from "./tkp-volumes/ui/TkpNoVolumeBanner";
export { TkpMissingSourceAsk } from "./tkp-volumes/ui/TkpMissingSourceAsk";
export { registerTkpNoVolumeAfterCompleteHook } from "./tkp-volumes/lib/register-no-volume-hook";
export { registerTkpApprovalAfterCompleteHook } from "./tkp-review/lib/register-tkp-approval-hook";
export { registerLeadTkpDepartmentsAfterCompleteHook } from "./tkp-gip/register-lead-tkp-departments-hook";
export {
  findLeadParentField,
  isRelatedLeadsHardcodeTab,
  RelatedLeadParentBanner,
  RelatedLeadsSettings,
  RelatedLeadsTab,
  relatedLeadLaborNeedsDuration,
  syncRelatedLeadsAfterRecordSave,
  withRelatedLeadsHardcodeTab,
} from "./related-leads";
export { useEnsureLeadTkpDepartments } from "./tkp-gip/use-ensure-lead-tkp-departments";
export {
  LEAD_TKP_DEPARTMENTS_FIELD_ID,
  LEAD_TKP_STAGE_DEPARTMENTS_FIELD_ID,
  syncTkpDepartmentsToLead,
} from "./tkp-gip/sync-lead-tkp-departments";
export {
  CompletedLeadBanner,
  isLeadClosed,
  isLeadStageArtifactEntity,
  useHostLeadClosed,
  useLeadStageViewOnly,
} from "./completed-lead";
export {
  filterTkpRecalcCurrentRecords,
  isRecordFrozen,
  isTkpRecalcHistoryHardcodeTab,
  maybeStartTkpRecalcOnStageChange,
  pickUnfrozenLinkedChildId,
  TkpRecalcFrozenBanner,
  TkpRecalcHistoryTab,
  TkpRecalcProtocolChanges,
  TkpRecalcStartDialogHost,
  TkpRecalcTaskContext,
  withTkpRecalcHistoryHardcodeTab,
} from "./tkp-recalc";

// Side-effect: register after-complete hardcode handlers.
import "./tkp-gip/gip-filling-phase";
import "./tkp-gip/advance-gip-only-after-departments";
import "./dept-calculations/lib/assert-dept-calc-lines";
import "./dept-calculations/lib/assert-gip-calc-lines";
import "./tkp-review/lib/assert-tkp-calc-deadline";
import "./tkp-review/lib/assert-tkp-revision-files";
import "./tkp-gip/assert-related-lead-amount";
import { registerTkpNoVolumeAfterCompleteHook as __registerTkpNoVolume } from "./tkp-volumes/lib/register-no-volume-hook";
import { registerTkpApprovalAfterCompleteHook as __registerTkpApproval } from "./tkp-review/lib/register-tkp-approval-hook";
import { registerLeadTkpDepartmentsAfterCompleteHook as __registerLeadTkpDepartments } from "./tkp-gip/register-lead-tkp-departments-hook";
import { registerDeptCalcApprovalHooks as __registerDeptCalcApproval } from "./dept-calculations/lib/dept-calc-approval";
import { registerGipCalcStatusHooks as __registerGipCalcStatus } from "./dept-calculations/lib/gip-calc-status";
import { registerRelatedLeadsAfterCompleteHook as __registerRelatedLeads } from "./related-leads/lib/register-related-leads-hook";
import "./related-leads/lib/assert-related-labor-duration";
import { registerTkpRecalcHooks as __registerTkpRecalc } from "./tkp-recalc/lib/register-tkp-recalc-hooks";
import { registerScheduleApprovalHooks as __registerScheduleApproval } from "./project-schedule/lib/register-schedule-approval-hooks";
__registerTkpNoVolume();
__registerTkpApproval();
__registerLeadTkpDepartments();
__registerDeptCalcApproval();
__registerGipCalcStatus();
__registerRelatedLeads();
__registerTkpRecalc();
__registerScheduleApproval();
