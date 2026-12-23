import { useMemo, useState } from "react";
import {
  getEntityRecordById,
  getSystemUserName,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { formatTimestampDisplay } from "@/shared/lib/format-date";
import { Button } from "@/shared/ui/button";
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
  type TkpRecalcCompareRow,
  type TkpRecalcVersion,
} from "../api/tkp-recalc-api";
import { findFieldByName } from "../model/fields";

function statusLabel(status: string): string {
  if (status === "frozen") return "Зафиксирована";
  if (status === "in_progress") return "Идёт пересчет";
  if (status === "current") return "Текущая";
  return status || "—";
}

function participationLabel(value: string, versionNo: number): string {
  if (value === "исключен") return "Исключено из расчета";
  if (value === "добавлен") return `Добавлено в расчет в версии ${versionNo}`;
  if (value === "пересчет") return "Пересчет";
  if (value === "участвует") return "Участвует";
  return value || "—";
}

export function TkpRecalcHistoryTab({
  entity,
  record,
  entities,
  onOpenRelation,
}: {
  entity: Entity;
  record: EntityRecord;
  entities: readonly Entity[];
  onOpenRelation?: (entityId: string, recordId: string) => void;
}) {
  const reasonField = findFieldByName(entity, "Причина пересчета");
  const versionField = findFieldByName(entity, "Версия расчёта");
  const startedField = findFieldByName(entity, "Дата запуска пересчёта");
  const historyStamp = [
    record.id,
    reasonField ? record.values[reasonField.id] ?? "" : "",
    versionField ? record.values[versionField.id] ?? "" : "",
    startedField ? record.values[startedField.id] ?? "" : "",
  ].join(":");
  const history = useAsyncValue(() => {
    void historyStamp;
    return fetchTkpRecalcHistory(record.id);
  }, [historyStamp, record.id]);
  const versions = useMemo(
    () => (history.status === "ready" ? history.value.versions : []),
    [history],
  );
  const protocolEntity =
    entities.find((item) =>
      `${item.name} ${item.namePlural}`.toLocaleLowerCase("ru").includes(
        "протокол запуска",
      ),
    ) ?? null;
  const reviewEntity =
    entities.find((item) =>
      `${item.name} ${item.namePlural}`.toLocaleLowerCase("ru").includes(
        "разбор ткп",
      ),
    ) ?? null;
  const departmentsEntity =
    entities.find((item) => {
      const text = `${item.name} ${item.namePlural}`.toLocaleLowerCase("ru");
      return text === "отдел отделы" || text.startsWith("отдел");
    }) ?? null;

  const [leftId, setLeftId] = useState("");
  const [rightId, setRightId] = useState("");
  const compare = useAsyncValue(async () => {
    if (!leftId || !rightId || leftId === rightId) return [] as TkpRecalcCompareRow[];
    return compareTkpRecalcProtocols(leftId, rightId);
  }, [leftId, rightId]);

  const protocolOptions = useMemo(
    () =>
      versions
        .filter((item) => item.protocolId)
        .map((item) => ({
          id: item.protocolId!,
          label: `Версия ${item.versionNo}`,
        })),
    [versions],
  );

  return (
    <div className="grid gap-5">
      {history.status === "loading" ? (
        <p className="text-sm text-muted-foreground">Загрузка…</p>
      ) : history.status === "error" ? (
        <p className="text-sm text-destructive">
          Не удалось загрузить историю расчетов.
        </p>
      ) : versions.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Повторных расчетов пока нет. История появится после первого запуска
          пересчета.
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Версия</TableHead>
              <TableHead>Статус</TableHead>
              <TableHead>Дата</TableHead>
              <TableHead>ГИП</TableHead>
              <TableHead>Отделы</TableHead>
              <TableHead>Причина</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {versions.map((version) => (
              <VersionRow
                key={version.id}
                version={version}
                entities={entities}
                protocolEntity={protocolEntity}
                reviewEntity={reviewEntity}
                departmentsEntity={departmentsEntity}
                onOpenRelation={onOpenRelation}
              />
            ))}
          </TableBody>
        </Table>
      )}

      {versions.length > 0 ? (
        <section className="grid gap-3">
          <h3 className="text-sm font-medium">Матрица участников</h3>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Версия</TableHead>
                <TableHead>Отдел</TableHead>
                <TableHead>Руководитель</TableHead>
                <TableHead>Участие</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {versions.flatMap((version) =>
                version.departments.map((row) => (
                  <TableRow key={`${version.id}:${row.departmentId}`}>
                    <TableCell>{version.versionNo}</TableCell>
                    <TableCell>
                      <DepartmentName
                        entity={departmentsEntity}
                        recordId={row.departmentId}
                      />
                    </TableCell>
                    <TableCell>
                      {row.managerUserId
                        ? getSystemUserName(entities, row.managerUserId) ||
                          row.managerUserId
                        : "—"}
                    </TableCell>
                    <TableCell>
                      {participationLabel(row.participation, version.versionNo)}
                    </TableCell>
                  </TableRow>
                )),
              )}
            </TableBody>
          </Table>
        </section>
      ) : null}

      {protocolOptions.length >= 2 ? (
        <section className="grid gap-3">
          <h3 className="text-sm font-medium">Сравнение протоколов</h3>
          <div className="flex flex-wrap gap-2">
            <select
              className="h-9 rounded-md border border-border bg-background px-2 text-sm"
              value={leftId}
              onChange={(event) => setLeftId(event.target.value)}
            >
              <option value="">Прошлая версия</option>
              {protocolOptions.map((item) => (
                <option key={`l-${item.id}`} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
            <select
              className="h-9 rounded-md border border-border bg-background px-2 text-sm"
              value={rightId}
              onChange={(event) => setRightId(event.target.value)}
            >
              <option value="">Новая версия</option>
              {protocolOptions.map((item) => (
                <option key={`r-${item.id}`} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>
          {compare.status === "ready" && compare.value.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Поле</TableHead>
                  <TableHead>Было</TableHead>
                  <TableHead>Стало</TableHead>
                  <TableHead>Когда</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {compare.value.map((row) => (
                  <TableRow key={row.fieldId}>
                    <TableCell>{row.fieldName}</TableCell>
                    <TableCell className="max-w-64 truncate">
                      {row.oldValue || "—"}
                    </TableCell>
                    <TableCell className="max-w-64 truncate">
                      {row.newValue || "—"}
                    </TableCell>
                    <TableCell>
                      {row.changedAt
                        ? formatTimestampDisplay(row.changedAt)
                        : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : compare.status === "ready" && leftId && rightId ? (
            <p className="text-sm text-muted-foreground">
              Отличий в протоколах нет.
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function VersionRow({
  version,
  entities,
  protocolEntity,
  reviewEntity,
  departmentsEntity,
  onOpenRelation,
}: {
  version: TkpRecalcVersion;
  entities: readonly Entity[];
  protocolEntity: Entity | null;
  reviewEntity: Entity | null;
  departmentsEntity: Entity | null;
  onOpenRelation?: (entityId: string, recordId: string) => void;
}) {
  const deptNames = useAsyncValue(async () => {
    if (!departmentsEntity) {
      return version.departments.map((item) => item.departmentId).join(", ");
    }
    const names: string[] = [];
    for (const row of version.departments) {
      if (row.participation === "исключен") continue;
      const rec = await getEntityRecordById(departmentsEntity, row.departmentId);
      const nameField = findFieldByName(departmentsEntity, "Название", "text");
      names.push(
        (nameField && rec?.values[nameField.id]) || rec?.id || row.departmentId,
      );
    }
    return names.join(", ") || "—";
  }, [departmentsEntity, version]);

  return (
    <TableRow>
      <TableCell>{version.versionNo}</TableCell>
      <TableCell>{statusLabel(version.status)}</TableCell>
      <TableCell>
        {version.startedAt ? formatTimestampDisplay(version.startedAt) : "—"}
      </TableCell>
      <TableCell>
        {version.gipUserId
          ? getSystemUserName(entities, version.gipUserId) || version.gipUserId
          : "—"}
      </TableCell>
      <TableCell>
        {deptNames.status === "ready" ? deptNames.value : "…"}
      </TableCell>
      <TableCell className="max-w-56 truncate">{version.reason || "—"}</TableCell>
      <TableCell className="text-right">
        <div className="flex justify-end gap-2">
          {protocolEntity && version.protocolId ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                onOpenRelation?.(protocolEntity.id, version.protocolId!)
              }
            >
              Протокол
            </Button>
          ) : null}
          {reviewEntity && version.reviewId ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenRelation?.(reviewEntity.id, version.reviewId!)}
            >
              Разбор
            </Button>
          ) : null}
        </div>
      </TableCell>
    </TableRow>
  );
}

function DepartmentName({
  entity,
  recordId,
}: {
  entity: Entity | null;
  recordId: string;
}) {
  const name = useAsyncValue(async () => {
    if (!entity) return recordId;
    const rec = await getEntityRecordById(entity, recordId);
    const field = findFieldByName(entity, "Название", "text");
    return (field && rec?.values[field.id]) || recordId;
  }, [entity, recordId]);
  return <>{name.status === "ready" ? name.value : "…"}</>;
}
