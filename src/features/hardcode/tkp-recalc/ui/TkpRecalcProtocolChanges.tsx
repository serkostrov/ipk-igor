import {
  getSystemUserNameByAuthId,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { formatTimestampDisplay } from "@/shared/lib/format-date";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import {
  compareTkpRecalcProtocols,
  fetchTkpRecalcHistory,
} from "../api/tkp-recalc-api";
import { tkpRecalcCompareValue } from "../lib/compare-value";
import { findFieldByName, isLaunchProtocolEntity } from "../model/fields";

export function TkpRecalcProtocolChanges({
  entity,
  record,
  entities,
}: {
  entity: Entity;
  record: EntityRecord;
  entities: readonly Entity[];
}) {
  const leadField = findFieldByName(entity, "Лид");
  const versionField = findFieldByName(entity, "Версия расчёта");
  const leadId = leadField ? (record.values[leadField.id] ?? "").trim() : "";
  const versionNo = versionField
    ? Number.parseInt(record.values[versionField.id] ?? "", 10)
    : NaN;
  const relevant =
    isLaunchProtocolEntity(entity) &&
    leadId !== "" &&
    Number.isFinite(versionNo);

  const compare = useAsyncValue(async () => {
    if (!relevant || versionNo < 2) return null;
    const history = await fetchTkpRecalcHistory(leadId);
    const previous = history.versions.find(
      (item) => item.versionNo === versionNo - 1,
    );
    if (!previous?.protocolId) return null;
    const rows = await compareTkpRecalcProtocols(
      previous.protocolId,
      record.id,
    );
    return { previousVersionNo: previous.versionNo, rows };
  }, [leadId, record.id, relevant, versionNo]);

  if (!relevant || versionNo < 2) return null;
  if (compare.status === "loading") {
    return (
      <p className="mt-4 text-sm text-muted-foreground">
        Загрузка изменений протокола…
      </p>
    );
  }
  if (compare.status !== "ready" || !compare.value) return null;

  return (
    <section className="mt-4 grid gap-3">
      <h3 className="text-sm font-medium">
        Изменения относительно версии {compare.value.previousVersionNo}
      </h3>
      {compare.value.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Отличий относительно предыдущей версии нет.
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Поле</TableHead>
              <TableHead>Было</TableHead>
              <TableHead>Стало</TableHead>
              <TableHead>Когда</TableHead>
              <TableHead>Кто</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {compare.value.rows.map((row) => (
              <TableRow key={row.fieldId}>
                <TableCell>{row.fieldName}</TableCell>
                <TableCell className="max-w-64 truncate">
                  {tkpRecalcCompareValue(row.oldValue)}
                </TableCell>
                <TableCell className="max-w-64 truncate">
                  {tkpRecalcCompareValue(row.newValue)}
                </TableCell>
                <TableCell>
                  {row.changedAt ? formatTimestampDisplay(row.changedAt) : "—"}
                </TableCell>
                <TableCell>
                  {row.actorName ||
                    (row.actorId
                      ? getSystemUserNameByAuthId(entities, row.actorId) ||
                        row.actorId
                      : "—")}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
