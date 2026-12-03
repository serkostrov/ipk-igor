/**
 * Block completing «Сформировать ТКП» without a file on the latest price revision.
 */

import { registerBeforeAutomationTaskCompleteHook } from "@/entities/automation/lib/hardcode-hooks";
import {
  getEntityConfig,
  getEntityRecordById,
  isTkpAnalysisEntity,
} from "@/entities/entity";
import { fetchTkpPriceRevisions } from "../../tkp-commercial/api/price-revisions-api";
import { isTkpCommercialPriceFormAutomationTask } from "../model/commercial-stage";
import {
  listTkpRevisionFiles,
  readTkpDocumentFileEntries,
} from "./revision-files";

export async function assertTkpRevisionFilesForComplete(options: {
  entityId: string;
  recordId: string;
  triggerOptionId?: string | null;
  taskName?: string | null;
}): Promise<void> {
  if (
    !isTkpCommercialPriceFormAutomationTask({
      entityId: options.entityId,
      triggerOptionId: options.triggerOptionId,
      taskName: options.taskName,
    })
  ) {
    return;
  }

  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === options.entityId) ?? null;
  if (!entity || !isTkpAnalysisEntity(entity)) return;

  const record = await getEntityRecordById(entity, options.recordId);
  if (!record) return;

  const revisions = await fetchTkpPriceRevisions(entity.id, record.id);
  const latest = revisions[0] ?? null;
  if (!latest) {
    throw new Error(
      "Сохраните цену ТКП и загрузите файл к ревизии перед завершением задания",
    );
  }

  const entries = readTkpDocumentFileEntries({ entity, record });
  const files = listTkpRevisionFiles(entries, latest.id);
  if (files.length === 0) {
    const label =
      latest.revisionNumber != null ? `#${latest.revisionNumber}` : "текущей";
    throw new Error(
      `Загрузите хотя бы один файл ТКП к ревизии ${label} перед завершением задания`,
    );
  }
}

registerBeforeAutomationTaskCompleteHook(
  (args) => assertTkpRevisionFilesForComplete(args),
  "tkp-revision-files",
);
