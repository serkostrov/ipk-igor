import { copyTriggerTabsOntoRecord } from "@/entities/automation/lib/copy-trigger-tabs";
import {
  getEntityConfig,
  getEntityRecordById,
  getEntityTabFilesValueKey,
  getEntityTabRecordsValueKey,
  invalidateErEntityRecords,
  isTkpAnalysisEntity,
  refreshEntityRecordsByIds,
  type Entity,
} from "@/entities/entity";
import {
  syncRelatedLeadsForLead,
  syncRelatedLeadsForTkp,
  type RelatedLeadSyncRow,
} from "../api/related-leads-api";
import { isLeadsEntity } from "../../tkp-review/model/lead-match";

async function copyParentTabs(
  parent: Entity,
  parentId: string,
  childIds: readonly string[],
): Promise<void> {
  const parentRecord = await getEntityRecordById(parent, parentId);
  if (!parentRecord) return;
  for (const childId of childIds) {
    const child = await getEntityRecordById(parent, childId);
    if (!child) continue;
    await copyTriggerTabsOntoRecord({
      sourceEntity: parent,
      sourceValues: parentRecord.values,
      targetEntity: parent,
      targetRecordId: childId,
      copyRecords: true,
      copyFiles: true,
    });
  }
}

async function afterSync(
  parentLeadId: string,
  rows: RelatedLeadSyncRow[],
): Promise<RelatedLeadSyncRow[]> {
  const entities = getEntityConfig().entities;
  const leadEntity = entities.find((entity) => isLeadsEntity(entity)) ?? null;
  const childIds = rows
    .map((row) => row.childLeadId)
    .filter((id): id is string => Boolean(id));
  if (leadEntity && childIds.length > 0) {
    const freshIds: string[] = [];
    for (const row of rows) {
      if (!row.childLeadId) continue;
      if (row.created) {
        freshIds.push(row.childLeadId);
        continue;
      }
      const child = await getEntityRecordById(leadEntity, row.childLeadId);
      const hasFiles = leadEntity.tabs.some((tab) => {
        if (tab.kind !== "files" && tab.kind !== "records") return false;
        const key =
          tab.kind === "files"
            ? getEntityTabFilesValueKey(tab.id)
            : getEntityTabRecordsValueKey(tab.id);
        return Boolean(child?.values[key]?.trim());
      });
      if (!hasFiles) freshIds.push(row.childLeadId);
    }
    if (freshIds.length > 0) {
      await copyParentTabs(leadEntity, parentLeadId, freshIds);
    }
    await refreshEntityRecordsByIds([parentLeadId, ...childIds]);
    invalidateErEntityRecords(leadEntity.id, [parentLeadId, ...childIds]);
  }
  return rows;
}

export async function syncRelatedLeadsAfterTkpSave(
  tkpRecordId: string,
): Promise<RelatedLeadSyncRow[]> {
  const rows = await syncRelatedLeadsForTkp(tkpRecordId);
  const parentLeadId = rows[0]?.parentLeadId;
  if (!parentLeadId) return rows;
  return afterSync(parentLeadId, rows);
}

export async function retryRelatedLeadsSync(
  leadId: string,
): Promise<RelatedLeadSyncRow[]> {
  const rows = await syncRelatedLeadsForLead(leadId);
  return afterSync(leadId, rows);
}

export function isTkpRecordEntity(entity: Entity): boolean {
  return isTkpAnalysisEntity(entity);
}
