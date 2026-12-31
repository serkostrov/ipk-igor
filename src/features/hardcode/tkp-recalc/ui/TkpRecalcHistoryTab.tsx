import { useMemo, useState } from "react";
import {
  getEntityRecordById,
  getSystemUserName,
  getSystemUserNameByAuthId,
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
  type TkpRecalcEvent,
  type TkpRecalcVersion,
} from "../api/tkp-recalc-api";
import { tkpRecalcCompareValue } from "../lib/compare-value";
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

function formatHours(value: number): string {
  return `${value.toLocaleString("ru-RU")} ч`;
}

function formatMoney(value: number): string {
  return `${value.toLocaleString("ru-RU")} ₽`;
}

function eventLabel(event: TkpRecalcEvent): string {
  if (event.kind === "start") return "Запущен пересчет";
  if (event.kind === "freeze") return "Версия зафиксирована";
  if (event.kind === "assign_gip") return "Назначен ГИП";
  if (event.kind === "create_review") return "Создан разбор версии";
  if (event.kind === "commit_departments") return "Выбраны отделы версии";
  if (event.kind === "spawn_task") return "Создано задание";
  if (event.kind === "calc_completed") return "Расчёт отдела выполнен";
  return event.kind;
}

function payloadCount(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function eventDetail(event: TkpRecalcEvent): string {
  const payload = event.payload;
  if (event.kind === "start") {
    const parts = [
      typeof payload.reason === "string" && payload.reason
        ? `причина: ${payload.reason}`
        : "",
      typeof payload.comment === "string" && payload.comment
        ? `комментарий: ${payload.comment}`
        : "",
      payloadCount(payload.annulledTaskIds) > 0
        ? `аннулировано заданий: ${payloadCount(payload.annulledTaskIds)}`
        : "",
      payloadCount(payload.releasedTaskIds) > 0
        ? `снято заданий: ${payloadCount(payload.releasedTaskIds)}`
        : "",
    ].filter(Boolean);
    return parts.join(" · ") || "—";
  }
  if (event.kind === "commit_departments") {
    const parts = [
      payloadCount(payload.added) > 0
        ? `добавлено отделов: ${payloadCount(payload.added)}`
        : "",
      payloadCount(payload.excluded) > 0
        ? `исключено отделов: ${payloadCount(payload.excluded)}`
        : "",
      payloadCount(payload.spawnedTaskIds) > 0
        ? `создано заданий: ${payloadCount(payload.spawnedTaskIds)}`
        : "",
    ].filter(Boolean);
    return parts.join(" · ") || "—";
  }
  if (event.kind === "spawn_task" && typeof payload.name === "string") {
    return payload.name;
  }
  if (event.kind === "assign_gip") return "Создан протокол новой версии";
  if (event.kind === "create_review") return "Создан разбор новой версии";
  if (event.kind === "freeze") return "Результаты версии сохранены без изменений";
  return "—";
}

function matrixStatus(
  versions: TkpRecalcVersion[],
  departmentId: string,
): string {
  const last = versions[versions.length - 1];
  const row = last?.departments.find(
    (item) => item.departmentId === departmentId,
  );
  if (!row) return "—";
  if (row.participation === "исключен") return "Исключен";
  if (row.participation === "добавлен") return "Добавлен";
  if (row.participation === "пересчет") return "Пересчет";
  if (row.participation === "участвует") return "Участвует";
  return row.participation || "—";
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
    reasonField ? (record.values[reasonField.id] ?? "") : "",
    versionField ? (record.values[versionField.id] ?? "") : "",
    startedField ? (record.values[startedField.id] ?? "") : "",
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
      `${item.name} ${item.namePlural}`
        .toLocaleLowerCase("ru")
        .includes("протокол запуска"),
    ) ?? null;
  const reviewEntity =
    entities.find((item) =>
      `${item.name} ${item.namePlural}`
        .toLocaleLowerCase("ru")
        .includes("разбор ткп"),
    ) ?? null;
  const departmentsEntity =
    entities.find((item) => {
      const text = `${item.name} ${item.namePlural}`.toLocaleLowerCase("ru");
      return text === "отдел отделы" || text.startsWith("отдел");
    }) ?? null;
  const calcEntity =
    entities.find((item) => {
      const text = `${item.name} ${item.namePlural}`.toLocaleLowerCase("ru");
      return text.includes("расчет отдела") || text.includes("расчёт отдела");
    }) ?? null;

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
  const [leftId, setLeftId] = useState("");
  const [rightId, setRightId] = useState("");
  const compareLeftId = leftId || protocolOptions[0]?.id || "";
  const compareRightId =
    rightId || protocolOptions[protocolOptions.length - 1]?.id || "";

  const compare = useAsyncValue(async () => {
    if (!compareLeftId || !compareRightId || compareLeftId === compareRightId) {
      return [] as TkpRecalcCompareRow[];
    }
    return compareTkpRecalcProtocols(compareLeftId, compareRightId);
  }, [compareLeftId, compareRightId]);

  const currentVersion =
    versions.find((item) => item.status === "current") ??
    versions.find((item) => item.status === "in_progress") ??
    null;
  const events = versions.flatMap((version) =>
    version.events.map((event) => ({ versionNo: version.versionNo, event })),
  );
  const matrixDepartments = useMemo(() => {
    const rows = new Map<string, string>();
    for (const version of versions) {
      for (const department of version.departments) {
        if (!rows.has(department.departmentId)) {
          rows.set(
            department.departmentId,
            department.departmentName || department.departmentId,
          );
        }
      }
    }
    return [...rows.entries()].map(([id, name]) => ({ id, name }));
  }, [versions]);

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
              <TableHead>Трудозатраты</TableHead>
              <TableHead>Итог ТКП</TableHead>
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

      {currentVersion ? (
        <section className="grid gap-3">
          <h3 className="text-sm font-medium">
            Текущий расчет · версия {currentVersion.versionNo}
          </h3>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Отдел</TableHead>
                <TableHead>Руководитель</TableHead>
                <TableHead>Участие</TableHead>
                <TableHead>Задание</TableHead>
                <TableHead>Часы</TableHead>
                <TableHead>Стоимость</TableHead>
                <TableHead>Комментарий</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {currentVersion.departments.map((row) => (
                <TableRow key={`current:${row.departmentId}`}>
                  <TableCell>
                    {row.departmentName || (
                      <DepartmentName
                        entity={departmentsEntity}
                        recordId={row.departmentId}
                      />
                    )}
                  </TableCell>
                  <TableCell>
                    {row.managerName ||
                      (row.managerUserId
                        ? getSystemUserName(entities, row.managerUserId) ||
                          row.managerUserId
                        : "—")}
                  </TableCell>
                  <TableCell>
                    {participationLabel(
                      row.participation,
                      currentVersion.versionNo,
                    )}
                  </TableCell>
                  <TableCell>{row.taskStatus || "—"}</TableCell>
                  <TableCell>{formatHours(row.totals.hours)}</TableCell>
                  <TableCell>
                    {formatMoney(row.totals.cost || row.totals.labor)}
                  </TableCell>
                  <TableCell className="max-w-56 truncate">
                    {row.comment || "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}

      {versions.length > 0 ? (
        <section className="grid gap-3">
          <h3 className="text-sm font-medium">Матрица участников</h3>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Подразделение</TableHead>
                {versions.map((version) => (
                  <TableHead key={version.id}>
                    Версия {version.versionNo}
                  </TableHead>
                ))}
                <TableHead>Статус</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {matrixDepartments.map((department) => (
                <TableRow key={department.id}>
                  <TableCell>
                    {department.name || (
                      <DepartmentName
                        entity={departmentsEntity}
                        recordId={department.id}
                      />
                    )}
                  </TableCell>
                  {versions.map((version) => {
                    const row = version.departments.find(
                      (item) => item.departmentId === department.id,
                    );
                    if (!row) {
                      return (
                        <TableCell key={`${version.id}:${department.id}`}>
                          Не участвует
                        </TableCell>
                      );
                    }
                    return (
                      <TableCell key={`${version.id}:${department.id}`}>
                        <div className="grid gap-1">
                          <span>
                            {row.participation === "исключен"
                              ? "Не участвует"
                              : "Участвует"}
                          </span>
                          {calcEntity && row.calcRecordId ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                onOpenRelation?.(
                                  calcEntity.id,
                                  row.calcRecordId!,
                                )
                              }
                            >
                              Расчет
                            </Button>
                          ) : null}
                        </div>
                      </TableCell>
                    );
                  })}
                  <TableCell>
                    {matrixStatus(versions, department.id)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}

      {events.length > 0 ? (
        <section className="grid gap-3">
          <h3 className="text-sm font-medium">История изменений</h3>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Когда</TableHead>
                <TableHead>Версия</TableHead>
                <TableHead>Событие</TableHead>
                <TableHead>Детали</TableHead>
                <TableHead>Кто</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map(({ versionNo, event }, index) => (
                <TableRow key={`${versionNo}:${event.kind}:${index}`}>
                  <TableCell>
                    {event.createdAt
                      ? formatTimestampDisplay(event.createdAt)
                      : "—"}
                  </TableCell>
                  <TableCell>{versionNo}</TableCell>
                  <TableCell>{eventLabel(event)}</TableCell>
                  <TableCell className="max-w-80 truncate">
                    {eventDetail(event)}
                  </TableCell>
                  <TableCell>{event.actorName || "—"}</TableCell>
                </TableRow>
              ))}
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
              value={compareLeftId}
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
              value={compareRightId}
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
                  <TableHead>Кто</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {compare.value.map((row) => (
                  <TableRow key={row.fieldId}>
                    <TableCell>{row.fieldName}</TableCell>
                    <TableCell className="max-w-64 truncate">
                      {tkpRecalcCompareValue(row.oldValue)}
                    </TableCell>
                    <TableCell className="max-w-64 truncate">
                      {tkpRecalcCompareValue(row.newValue)}
                    </TableCell>
                    <TableCell>
                      {row.changedAt
                        ? formatTimestampDisplay(row.changedAt)
                        : "—"}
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
          ) : compare.status === "ready" && compareLeftId && compareRightId ? (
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
    const named = version.departments
      .filter((item) => item.participation !== "исключен")
      .map((item) => item.departmentName)
      .filter(Boolean);
    if (named.length > 0) return named.join(", ");
    if (!departmentsEntity) {
      return version.departments.map((item) => item.departmentId).join(", ");
    }
    const names: string[] = [];
    for (const row of version.departments) {
      if (row.participation === "исключен") continue;
      const rec = await getEntityRecordById(
        departmentsEntity,
        row.departmentId,
      );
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
      <TableCell>{formatHours(version.totals.hours)}</TableCell>
      <TableCell>
        {formatMoney(version.totals.cost || version.totals.labor)}
      </TableCell>
      <TableCell className="max-w-56 truncate">
        {version.versionNo === 1 ? "—" : version.reason || "—"}
      </TableCell>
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
              onClick={() =>
                onOpenRelation?.(reviewEntity.id, version.reviewId!)
              }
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
