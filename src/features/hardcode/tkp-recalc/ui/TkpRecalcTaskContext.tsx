import {
  getEntityConfig,
  isDeptCalculationsEntity,
  isTkpAnalysisEntity,
  type Entity,
} from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { formatTimestampDisplay } from "@/shared/lib/format-date";
import {
  compareTkpRecalcProtocols,
  fetchTkpRecalcTaskContext,
} from "../api/tkp-recalc-api";
import { tkpRecalcCompareValue } from "../lib/compare-value";
import { isLaunchProtocolEntity } from "../model/fields";
import { isLeadsEntity } from "../../tkp-review/model/lead-match";

function participationNote(value: string, versionNo: number): string | null {
  if (value === "добавлен") return `Добавлено в расчет в версии ${versionNo}`;
  if (value === "пересчет") return "Пересчет";
  if (value === "исключен") return "Исключено из расчета";
  return null;
}

export function TkpRecalcTaskContext({
  entity,
  recordId,
  onOpenRelation,
}: {
  entity: Entity | null;
  recordId: string;
  onOpenRelation?: (entityId: string, recordId: string) => void;
}) {
  const relevant =
    entity &&
    (isLeadsEntity(entity) ||
      isTkpAnalysisEntity(entity) ||
      isLaunchProtocolEntity(entity) ||
      isDeptCalculationsEntity(entity));
  const context = useAsyncValue(async () => {
    if (!relevant) return null;
    return fetchTkpRecalcTaskContext(recordId);
  }, [recordId, relevant]);
  const data = context.status === "ready" ? context.value : null;
  const compare = useAsyncValue(async () => {
    if (!data?.previousProtocolId || !data.protocolId) return [];
    return compareTkpRecalcProtocols(data.previousProtocolId, data.protocolId);
  }, [data?.previousProtocolId, data?.protocolId]);

  if (!data?.versionNo) return null;

  const entities = getEntityConfig().entities;
  const protocol =
    entities.find((item) => isLaunchProtocolEntity(item)) ?? null;
  const review = entities.find((item) => isTkpAnalysisEntity(item)) ?? null;
  const calc = entities.find((item) => isDeptCalculationsEntity(item)) ?? null;
  const lead = entities.find((item) => isLeadsEntity(item)) ?? null;
  const note = participationNote(data.participation, data.versionNo);

  return (
    <aside className="rounded-lg border border-border bg-muted/30 px-3.5 py-3 text-sm">
      <p className="font-medium">Версия расчета {data.versionNo}</p>
      {data.reason ? (
        <p className="mt-1 text-muted-foreground">Причина: {data.reason}</p>
      ) : null}
      {data.comment ? (
        <p className="mt-1 text-muted-foreground">
          Комментарий: {data.comment}
        </p>
      ) : null}
      {data.startedAt ? (
        <p className="mt-1 text-muted-foreground">
          Запуск: {formatTimestampDisplay(data.startedAt)}
          {data.startedByName ? ` · ${data.startedByName}` : ""}
        </p>
      ) : null}
      {note ? <p className="mt-1 text-muted-foreground">{note}</p> : null}
      <div className="mt-2 flex flex-wrap gap-3">
        {lead ? (
          <button
            type="button"
            className="text-primary underline-offset-2 hover:underline"
            onClick={() => onOpenRelation?.(lead.id, data.leadId)}
          >
            Лид
          </button>
        ) : null}
        {protocol && data.protocolId ? (
          <button
            type="button"
            className="text-primary underline-offset-2 hover:underline"
            onClick={() => onOpenRelation?.(protocol.id, data.protocolId!)}
          >
            Актуальный протокол
          </button>
        ) : null}
        {protocol && data.previousProtocolId ? (
          <button
            type="button"
            className="text-primary underline-offset-2 hover:underline"
            onClick={() =>
              onOpenRelation?.(protocol.id, data.previousProtocolId!)
            }
          >
            Прошлый протокол
          </button>
        ) : null}
        {review && data.previousReviewId ? (
          <button
            type="button"
            className="text-primary underline-offset-2 hover:underline"
            onClick={() => onOpenRelation?.(review.id, data.previousReviewId!)}
          >
            Прошлый разбор
          </button>
        ) : null}
        {calc && data.previousCalcId ? (
          <button
            type="button"
            className="text-primary underline-offset-2 hover:underline"
            onClick={() => onOpenRelation?.(calc.id, data.previousCalcId!)}
          >
            Прошлый расчет отдела
          </button>
        ) : null}
      </div>
      {compare.status === "ready" && compare.value.length > 0 ? (
        <ul className="mt-2 grid gap-1 text-muted-foreground">
          {compare.value.slice(0, 8).map((row) => (
            <li key={row.fieldId}>
              {row.fieldName}: {tkpRecalcCompareValue(row.oldValue)} →{" "}
              {tkpRecalcCompareValue(row.newValue)}
              {row.actorName ? ` · ${row.actorName}` : ""}
            </li>
          ))}
        </ul>
      ) : null}
      {data.previousDepartments.length > 0 ? (
        <div className="mt-3">
          <p className="font-medium">Отделы версии {data.versionNo - 1}</p>
          <ul className="mt-1 grid gap-1 text-muted-foreground">
            {data.previousDepartments.map((item) => (
              <li key={item.departmentId}>
                {item.departmentName || "Отдел"}
                {item.managerName ? ` · ${item.managerName}` : ""}
                {item.calcRecordId && calc ? (
                  <>
                    {" · "}
                    <button
                      type="button"
                      className="text-primary underline-offset-2 hover:underline"
                      onClick={() =>
                        onOpenRelation?.(calc.id, item.calcRecordId!)
                      }
                    >
                      прошлый расчет
                    </button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {data.otherDepartments.length > 0 ? (
        <div className="mt-3">
          <p className="font-medium">
            Отделы, не участвовавшие в версии {data.versionNo - 1}
          </p>
          <ul className="mt-1 grid gap-1 text-muted-foreground">
            {data.otherDepartments.map((item) => (
              <li key={item.departmentId}>
                {item.departmentName || "Отдел"}
                {item.managerName ? ` · ${item.managerName}` : ""}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </aside>
  );
}
