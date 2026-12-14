/**
 * Entrypoint for TKP GIP cost + commercial pricing on record page and tasks.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { retainVisibleEntityRecords, useCurrentRole } from "@/entities/access";
import {
  collectDeptCalculationRecordsForParent,
  collectTkpStageDepartmentPairs,
  filterDeptCalculationRecordsForAssignee,
  findDeptCalculationsGroupsField,
  getEntityRecordById,
  getEntityRecordsLinkedByField,
  getSystemUserName,
  parseEntityListValueIds,
  primeEntityRecordsByIds,
  updateEntityRecord,
  useCurrentUserRecordId,
  useEntityConfig,
  useEntityValueContext,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { getSessionUser } from "@/entities/session";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { resolveDeptCalculationsNestedTarget } from "../../dept-calculations/model/resolve-nested";
import { adaptDeptRecordsToGipDepartments } from "../../tkp-gip-cost/model/adapt-departments";
import {
  calculateReviewCostBreakdown,
  type ReviewGipCostCalculation,
} from "../../tkp-gip-cost/model/gip-cost";
import { GipCostSummary } from "../../tkp-gip-cost/ui/GipCostSummary";
import {
  appendTkpPriceRevision,
  fetchTkpPriceRevisions,
  updateTkpPriceRevision,
} from "../../tkp-commercial/api/price-revisions-api";
import type { TkpPriceRevisionSummary } from "../../tkp-commercial/model/types";
import {
  CommercialPricingPanel,
  type CommercialPricingPanelSaveInput,
} from "../../tkp-commercial/ui/CommercialPricingPanel";
import {
  extractTkpFinanceIndicators,
  syncTkpFinanceIndicatorsToHosts,
} from "../lib/sync-tkp-finance-indicators";
import {
  findDeptCalculationsLinkedEntity,
  readTkpGipExecutionDurationDays,
  writeTkpGipExecutionDurationPatch,
} from "../model/match-related";
import {
  isTkpHostOnCommercialPriceStage,
  shouldShowTkpPriceHardcodeTab,
} from "../model/commercial-stage";
import { resolveTkpReviewCostVisibility } from "../model/visibility";
import {
  BIND_PRICE_REVISION_KEY,
  PENDING_NEW_PRICE_KEY,
} from "../lib/tkp-file-bind";
import { findOpenCommercialFormTask } from "../lib/find-open-commercial-form-task";
import {
  buildTkpApprovalClearedPatch,
  isTkpApprovalInProgress,
  readTkpApprovalState,
  resolveTkpSentStatusOptionId,
} from "../lib/tkp-approval";
import {
  countTkpRevisionFilesById,
  deleteTkpRevisionFile,
  listTkpRevisionFiles,
  readTkpDocumentFileEntries,
  replaceTkpRevisionFile,
  uploadTkpRevisionFiles,
} from "../lib/revision-files";
import { isTkpFullyApproved } from "../lib/tkp-approval-progress";
import { collectTkpMissingSourceFromDeptRows } from "../../tkp-volumes/model/missing-source-data";
import { TkpNoVolumeBanner } from "../../tkp-volumes/ui/TkpNoVolumeBanner";
import { RevisionFilesPanel } from "./RevisionFilesPanel";
import { TkpPendingPriceVersionBanner } from "./TkpPendingPriceVersionBanner";
import { TkpSendToCustomerPanel } from "./TkpSendToCustomerPanel";

export type TkpReviewHardcodeSection = "gip" | "commercial";

const ALL_TKP_REVIEW_SECTIONS: readonly TkpReviewHardcodeSection[] = [
  "gip",
  "commercial",
];

export function TkpReviewHardcodeSlot({
  entity,
  record,
  readOnly = false,
  /** Which blocks to render (GIP on dept tab, commercial on «Цена ТКП»). */
  sections = ALL_TKP_REVIEW_SECTIONS,
  /** Task form pins duration above the table — skip footer duplicate. */
  hideExecutionDuration = false,
  /**
   * Task steps 8–9 embed the GIP summary for the assignee even when the
   * role matrix would hide it on the record card (e.g. chief engineer).
   */
  forceShowGipCalculation = false,
  /**
   * When the «Цена ТКП» tab is already visible, always render the commercial
   * panel (never a blank tab body). Stage gate belongs in tab injection.
   */
  forceShowCommercialPricing = false,
}: {
  entity: Entity;
  record: EntityRecord;
  readOnly?: boolean;
  sections?: readonly TkpReviewHardcodeSection[];
  hideExecutionDuration?: boolean;
  forceShowGipCalculation?: boolean;
  forceShowCommercialPricing?: boolean;
}) {
  const role = useCurrentRole();
  const visibility = useMemo(
    () => resolveTkpReviewCostVisibility(role, entity.id),
    [entity.id, role],
  );
  const { entities } = useEntityConfig();
  const ctx = useEntityValueContext();
  const currentUserId = useCurrentUserRecordId();
  const [history, setHistory] = useState<TkpPriceRevisionSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [autoExpandRevisionId, setAutoExpandRevisionId] = useState<
    string | null
  >(null);

  // Task UI may overlay form drafts on `record`; files always come from store.
  const liveEntity = useMemo(
    () => entities.find((item) => item.id === entity.id) ?? entity,
    [entities, entity],
  );
  const liveRecordValue = useAsyncValue(
    () => getEntityRecordById(liveEntity, record.id),
    [liveEntity, record.id],
  );
  const liveRecord =
    liveRecordValue.status === "ready"
      ? (liveRecordValue.value ?? record)
      : record;

  const deptEntity = useMemo(
    () => findDeptCalculationsLinkedEntity(liveEntity, entities),
    [liveEntity, entities],
  );

  const deptRecordsValue = useAsyncValue(async () => {
    if (!deptEntity) return [] as EntityRecord[];
    const loaded = await collectDeptCalculationRecordsForParent(deptEntity, {
      entity: liveEntity,
      recordId: liveRecord.id,
    });
    const preload = new Set<string>();
    const nested = resolveDeptCalculationsNestedTarget(deptEntity, entities);
    if (nested) {
      for (const row of loaded) {
        const lines = await getEntityRecordsLinkedByField(
          nested.entity,
          nested.parentLinkFieldId,
          row.id,
        );
        for (const line of lines) preload.add(line.id);
      }
    }
    const groupsField = findDeptCalculationsGroupsField(deptEntity);
    if (groupsField) {
      for (const row of loaded) {
        for (const pair of collectTkpStageDepartmentPairs(
          row.values[groupsField.id],
        )) {
          if (pair.departmentId.trim()) preload.add(pair.departmentId);
        }
      }
    }
    await primeEntityRecordsByIds([...preload]);
    // Full GIP / commercial basis must sum every department — record ACL on
    // «Расчёты отделов» would otherwise zero the summary (and цена ТКП base).
    const showFullGipTotals =
      visibility.showGipCalculation ||
      forceShowGipCalculation ||
      forceShowCommercialPricing ||
      visibility.showCommercialPricing;
    if (showFullGipTotals && !visibility.showDepartmentRestrictedTotals) {
      return loaded;
    }
    const linked = await retainVisibleEntityRecords(deptEntity, loaded);
    if (!visibility.showDepartmentRestrictedTotals) return linked;
    const sessionId = getSessionUser()?.id ?? null;
    return filterDeptCalculationRecordsForAssignee({
      entity: deptEntity,
      records: linked,
      entities,
      assigneeUserId: currentUserId ?? sessionId,
      assigneeUserIds: [currentUserId, sessionId].filter((id): id is string =>
        Boolean(id),
      ),
      leadParent: { entity: liveEntity, record: liveRecord },
      restrictToOwnDepartments: true,
    });
  }, [
    currentUserId,
    deptEntity,
    entities,
    forceShowCommercialPricing,
    forceShowGipCalculation,
    liveEntity,
    liveRecord,
    visibility.showCommercialPricing,
    visibility.showDepartmentRestrictedTotals,
    visibility.showGipCalculation,
  ]);
  const deptRecords = useMemo(
    () => (deptRecordsValue.status === "ready" ? deptRecordsValue.value : []),
    [deptRecordsValue],
  );

  const gipBreakdown = useMemo(() => {
    if (!deptEntity) {
      return calculateReviewCostBreakdown({ departments: [] });
    }
    const departments = adaptDeptRecordsToGipDepartments({
      ctx,
      hostEntity: deptEntity,
      records: deptRecords,
      entities,
    });
    return calculateReviewCostBreakdown({ departments });
  }, [ctx, deptEntity, deptRecords, entities]);

  const gipCalculation =
    gipBreakdown.gipCalculation as ReviewGipCostCalculation;
  const commercialBasis =
    gipCalculation.calculationVersion === 2 ||
    gipCalculation.calculationVersion === 3
      ? gipCalculation.commercialBasis
      : {
          costWithFixed: gipCalculation.costWithFixed,
          contractorWorkTotal: gipCalculation.contractorWorkTotal ?? 0,
          additionalWorkTotal: gipCalculation.additionalWorkTotal ?? 0,
          contractorWorkBase: gipCalculation.contractorTotal,
          additionalWorkBase: 0,
        };

  const executionDurationDays = readTkpGipExecutionDurationDays(
    liveRecord.values,
    liveEntity,
  );
  const pendingNewPriceVersion =
    liveRecord.values[PENDING_NEW_PRICE_KEY] === "1";
  const approvalState = readTkpApprovalState(liveRecord.values);
  const openFormTaskValue = useAsyncValue(
    () => findOpenCommercialFormTask(liveEntity.id, liveRecord.id),
    [liveEntity.id, liveRecord.id],
  );
  const openCommercialFormTask =
    openFormTaskValue.status === "ready" ? openFormTaskValue.value : null;
  /** Manager is still forming / reworking the price — unlock edit. */
  const reworkUnlocked = openCommercialFormTask != null;
  const approvalInProgress = useMemo(() => {
    if (reworkUnlocked) return false;
    const sent = resolveTkpSentStatusOptionId(liveEntity, entities);
    if (sent) {
      const current =
        parseEntityListValueIds(liveRecord.values[sent.fieldId] ?? "")[0] ?? "";
      if (current === sent.optionId) return false;
    }
    if (
      isTkpApprovalInProgress({
        entity: liveEntity,
        values: liveRecord.values,
        entities,
      })
    ) {
      return true;
    }
    // Soft keys after «На согласование» — even when the list field is absent.
    const submittedId = approvalState.revisionId;
    if (!submittedId) return false;
    return history[0]?.id === submittedId;
  }, [
    approvalState.revisionId,
    entities,
    history,
    liveEntity,
    liveRecord.values,
    reworkUnlocked,
  ]);

  // Soft keys from an earlier upload can leave a false «На согласовании»
  // banner while «Сформировать ТКП» is still open/returned — clear them.
  useEffect(() => {
    if (!reworkUnlocked) return;
    if (!approvalState.revisionId && !approvalState.submittedAt) return;
    const timer = window.setTimeout(() => {
      void updateEntityRecord(
        liveEntity.id,
        liveRecord.id,
        buildTkpApprovalClearedPatch(),
      ).catch((error: unknown) => {
        console.error("[tkp] clear approval soft keys failed", error);
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    approvalState.revisionId,
    approvalState.submittedAt,
    liveEntity.id,
    liveRecord.id,
    reworkUnlocked,
  ]);

  const revisionFileEntries = useMemo(
    () =>
      readTkpDocumentFileEntries({
        entity: liveEntity,
        record: liveRecord,
      }),
    [liveEntity, liveRecord],
  );
  const fileCountByRevisionId = useMemo(
    () => countTkpRevisionFilesById(revisionFileEntries),
    [revisionFileEntries],
  );

  const reloadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const rows = await fetchTkpPriceRevisions(liveEntity.id, liveRecord.id);
      setHistory(rows);
    } catch (error) {
      console.error("[tkp-price-revisions] load failed", error);
    } finally {
      setHistoryLoading(false);
    }
  }, [liveEntity.id, liveRecord.id]);

  useEffect(() => {
    if (!visibility.showCommercialPricing && !forceShowCommercialPricing) {
      return;
    }
    // Defer so we don't call setState synchronously in the effect body.
    const timer = window.setTimeout(() => {
      void reloadHistory();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    forceShowCommercialPricing,
    reloadHistory,
    visibility.showCommercialPricing,
  ]);

  async function handleSaveDuration(days: number) {
    const patch = writeTkpGipExecutionDurationPatch(liveEntity, days);
    await updateEntityRecord(liveEntity.id, liveRecord.id, patch);
  }

  async function pushFinanceToHosts(
    calculation: CommercialPricingPanelSaveInput["calculation"],
  ) {
    try {
      await syncTkpFinanceIndicatorsToHosts({
        tkpEntity: liveEntity,
        tkpRecord: liveRecord,
        entities,
        indicators: extractTkpFinanceIndicators({
          gipCalculation,
          commercial: calculation,
        }),
        mode: "overwrite",
      });
    } catch (error) {
      console.error("[tkp] sync finance indicators failed", error);
    }
  }

  async function handleSaveRevision(input: CommercialPricingPanelSaveInput) {
    const authorName = currentUserId
      ? (getSystemUserName(entities, currentUserId) ?? null)
      : null;
    const saved = await appendTkpPriceRevision({
      entityId: liveEntity.id,
      recordId: liveRecord.id,
      priceMode: input.mode,
      saleCoefficient:
        input.mode === "coefficient" ? input.saleCoefficient : null,
      manualTotalBeforeVat:
        input.mode === "manual" ? input.manualTotalBeforeVat : null,
      retroAmount: input.retroAmount ?? 0,
      calculation: input.calculation,
      gipCalculation,
      createdByName: authorName,
      idempotencyKey: crypto.randomUUID(),
    });
    if (pendingNewPriceVersion) {
      setAutoExpandRevisionId(saved.id);
      await updateEntityRecord(liveEntity.id, liveRecord.id, {
        [PENDING_NEW_PRICE_KEY]: "1",
        [BIND_PRICE_REVISION_KEY]: saved.id,
      });
    }
    await pushFinanceToHosts(input.calculation);
    const revisionLabel =
      saved.revisionNumber != null ? `#${saved.revisionNumber}` : "";
    toast.success(
      pendingNewPriceVersion
        ? `Версия цены ${revisionLabel} сохранена — загрузите файлы ТКП в строке ревизии ниже`
        : "Версия цены сохранена",
    );
    await reloadHistory();
  }

  async function handleUpdateRevision(input: CommercialPricingPanelSaveInput) {
    const latest = history[0];
    if (!latest) {
      throw new Error("Нет ревизии для редактирования");
    }
    const authorName = currentUserId
      ? (getSystemUserName(entities, currentUserId) ?? null)
      : null;
    await updateTkpPriceRevision({
      revisionId: latest.id,
      priceMode: input.mode,
      saleCoefficient:
        input.mode === "coefficient" ? input.saleCoefficient : null,
      manualTotalBeforeVat:
        input.mode === "manual" ? input.manualTotalBeforeVat : null,
      retroAmount: input.retroAmount ?? 0,
      calculation: input.calculation,
      gipCalculation,
      createdByName: authorName,
    });
    await pushFinanceToHosts(input.calculation);
    await reloadHistory();
  }

  async function handleStartNewPriceVersion() {
    await updateEntityRecord(liveEntity.id, liveRecord.id, {
      [PENDING_NEW_PRICE_KEY]: "1",
    });
    toast.message(
      "Сохраните новую версию цены, затем загрузите файлы в строке ревизии",
    );
  }

  async function handleUploadRevisionFiles(revisionId: string, files: File[]) {
    const result = await uploadTkpRevisionFiles({
      entity: liveEntity,
      record: liveRecord,
      entities,
      revisionId,
      files,
    });
    if (result.createdFilesTab) {
      toast.message(`Создана вкладка «${result.filesTabName}»`);
    }
    // RevisionFilesPanel already toasts the file bind; only add approval kick.
    if (result.approvalStarted) {
      toast.success("Запущено согласование новой версии ТКП");
    }
    await reloadHistory();
  }

  async function handleDeleteRevisionFile(revisionId: string, entryId: string) {
    await deleteTkpRevisionFile({
      entity: liveEntity,
      record: liveRecord,
      entities,
      revisionId,
      entryId,
    });
    await reloadHistory();
  }

  async function handleReplaceRevisionFile(
    revisionId: string,
    entryId: string,
    file: File,
  ) {
    await replaceTkpRevisionFile({
      entity: liveEntity,
      record: liveRecord,
      entities,
      revisionId,
      entryId,
      file,
    });
    await reloadHistory();
  }

  const wantGip = sections.includes("gip");
  const wantCommercial = sections.includes("commercial");
  const onCommercialStage = isTkpHostOnCommercialPriceStage(
    liveEntity,
    liveRecord.values,
    entities,
  );
  const showCommercialBlock =
    wantCommercial &&
    (forceShowCommercialPricing ||
      shouldShowTkpPriceHardcodeTab({
        showCommercialPricing: visibility.showCommercialPricing,
        onCommercialStage,
        hasPriceRevisions: history.length > 0,
      }));

  const showGipBlock =
    wantGip && (visibility.showGipCalculation || forceShowGipCalculation);

  const canEditCommercial =
    !readOnly && showCommercialBlock && visibility.canEditCommercialPricing;
  const canEditGipDuration =
    !readOnly &&
    !forceShowGipCalculation &&
    (visibility.showGipCalculation || visibility.showCommercialPricing);

  // Prefer an explicit expand (after save); otherwise open the latest row so
  // replace/delete controls are visible while editing is allowed.
  const expandRevisionId =
    autoExpandRevisionId ??
    (!approvalInProgress && canEditCommercial
      ? (history[0]?.id ?? null)
      : null);

  if (!showGipBlock && !showCommercialBlock) {
    return null;
  }

  return (
    <div className="flex flex-col gap-4" data-testid="tkp-review-hardcode-slot">
      <TkpNoVolumeBanner entity={entity} record={record} readOnly={readOnly} />
      {showGipBlock ? (
        <GipCostSummary
          calculation={gipCalculation}
          executionDurationDays={executionDurationDays}
          canEditExecutionDuration={canEditGipDuration}
          hideExecutionDuration={hideExecutionDuration}
          onSaveExecutionDuration={
            canEditGipDuration && !hideExecutionDuration
              ? handleSaveDuration
              : undefined
          }
        />
      ) : null}

      {showCommercialBlock ? (
        <div className="space-y-3">
          {pendingNewPriceVersion ? (
            <TkpPendingPriceVersionBanner
              latestRevisionId={history[0]?.id ?? null}
            />
          ) : null}
          <CommercialPricingPanel
            key={history[0]?.id ?? "draft"}
            basis={commercialBasis}
            canEdit={canEditCommercial}
            latestRevision={history[0] ?? null}
            history={history}
            onSaveRevision={handleSaveRevision}
            onUpdateRevision={
              canEditCommercial && !approvalInProgress
                ? handleUpdateRevision
                : undefined
            }
            onStartNewPriceVersion={
              canEditCommercial ? handleStartNewPriceVersion : undefined
            }
            pendingNewPriceVersion={pendingNewPriceVersion}
            approvalInProgress={approvalInProgress}
            approvalRevisionId={approvalState.revisionId}
            approvalSubmittedAt={approvalState.submittedAt}
            fileCountByRevisionId={fileCountByRevisionId}
            autoExpandRevisionId={expandRevisionId}
            renderRevisionFiles={(entry) => {
              const isLatest = history[0]?.id === entry.id;
              const canMutateLatest =
                canEditCommercial && isLatest && !approvalInProgress;
              return (
                <RevisionFilesPanel
                  revisionId={entry.id}
                  revisionNumber={entry.revisionNumber}
                  files={listTkpRevisionFiles(revisionFileEntries, entry.id)}
                  canEdit={canMutateLatest}
                  highlightUpload={autoExpandRevisionId === entry.id}
                  isLatest={isLatest}
                  onUpload={
                    canMutateLatest
                      ? (files) => handleUploadRevisionFiles(entry.id, files)
                      : undefined
                  }
                  onDelete={
                    canMutateLatest
                      ? (entryId) => handleDeleteRevisionFile(entry.id, entryId)
                      : undefined
                  }
                  onReplace={
                    canMutateLatest
                      ? (entryId, file) =>
                          handleReplaceRevisionFile(entry.id, entryId, file)
                      : undefined
                  }
                />
              );
            }}
          />
          {historyLoading ? (
            <p className="text-xs text-muted-foreground">
              Загрузка истории цен…
            </p>
          ) : null}
          <TkpSendToCustomerPanel
            entity={entity}
            record={record}
            revisionId={approvalState.revisionId}
            fullyApproved={isTkpFullyApproved(record.values)}
            readOnly={readOnly}
          />
        </div>
      ) : null}
      {showGipBlock
        ? (() => {
            const missing = collectTkpMissingSourceFromDeptRows(deptRecords);
            if (missing.length === 0) return null;
            return (
              <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
                <p className="text-sm font-medium">
                  Недостающие исходные данные (от отделов)
                </p>
                <ul className="list-disc space-y-1 pl-4 text-sm text-muted-foreground">
                  {missing.map((item) => (
                    <li key={item.id}>{item.text}</li>
                  ))}
                </ul>
              </div>
            );
          })()
        : null}
    </div>
  );
}
