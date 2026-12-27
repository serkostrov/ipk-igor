import {
  getEntityRecordsByIds,
  isTkpAnalysisEntity,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { isLaunchProtocolEntity, isRecordFrozen } from "../model/fields";

/** На вкладках текущей карточки оставляем незамороженную версию, если она есть. */
export async function filterTkpRecalcCurrentRecords(
  linkedEntity: Entity,
  records: EntityRecord[],
  host: Entity | null,
  hostRecord: EntityRecord | null,
): Promise<EntityRecord[]> {
  if (records.length <= 1) return records;
  const protocolOrReview =
    isLaunchProtocolEntity(linkedEntity) || isTkpAnalysisEntity(linkedEntity);
  if (!protocolOrReview) return records;
  if (host && hostRecord && isRecordFrozen(host, hostRecord)) {
    return records.filter((record) => isRecordFrozen(linkedEntity, record));
  }
  const open = records.filter(
    (record) => !isRecordFrozen(linkedEntity, record),
  );
  return open.length > 0 ? open : records;
}

export async function pickUnfrozenLinkedChildId(
  childEntity: Entity,
  ids: readonly string[],
): Promise<string | null> {
  if (ids.length === 0) return null;
  const records = await getEntityRecordsByIds(childEntity, [...ids]);
  const open = records.find((record) => !isRecordFrozen(childEntity, record));
  return open?.id ?? null;
}
