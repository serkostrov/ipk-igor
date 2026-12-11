import { formatTimestampDisplay } from "@/shared/lib/format-date";
import {
  getEntityCreatedAtLabel,
  isEntityCreatedAtVisibleOnRecord,
  type Entity,
} from "@/entities/entity";

type RecordCreatedAtMetaProps = {
  entity: Pick<Entity, "createdAtSettings">;
  createdAt: string | null | undefined;
};

/** System record creation stamp — not a configurable field. */
export function RecordCreatedAtMeta({
  entity,
  createdAt,
}: RecordCreatedAtMetaProps) {
  if (!isEntityCreatedAtVisibleOnRecord(entity)) return null;

  const raw = createdAt?.trim() ?? "";
  if (!raw) return null;
  const stamp = formatTimestampDisplay(raw);
  if (!stamp) return null;

  return (
    <p className="mt-8 text-center text-xs text-muted-foreground/80">
      {getEntityCreatedAtLabel(entity)} {stamp}
    </p>
  );
}
