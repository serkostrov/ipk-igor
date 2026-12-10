import { useMemo } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  ensureEntityRecords,
  findBranchesEntity,
  findLegalEntitiesEntity,
  getRelationRecordOptions,
  getSystemUsersEntity,
  parseEntityRelationIds,
  RelationSelect,
  serializeEntityRelationIds,
  useEntityConfig,
} from "@/entities/entity";
import {
  expandFeedPollAudience,
  type FeedPollAudienceMode,
} from "@/entities/news-feed";
import { Label } from "@/shared/ui/label";
import { cn } from "@/shared/lib/cn";

const MODE_OPTIONS: {
  value: FeedPollAudienceMode;
  label: string;
  hint: string;
}[] = [
  {
    value: "legal_entities",
    label: "Юрлица",
    hint: "Сотрудники выбранных юридических лиц",
  },
  {
    value: "branches",
    label: "Филиалы",
    hint: "Сотрудники выбранных филиалов / офисов",
  },
  {
    value: "employees",
    label: "Сотрудники",
    hint: "Конкретные люди из списка",
  },
];

export type PollAudienceDraft = {
  mode: FeedPollAudienceMode;
  legalEntityIds: string[];
  branchIds: string[];
  employeeRecordIds: string[];
};

export function NewsFeedPollAudienceFields({
  value,
  onChange,
  disabled = false,
}: {
  value: PollAudienceDraft;
  onChange: (next: PollAudienceDraft) => void;
  disabled?: boolean;
}) {
  const { entities } = useEntityConfig();

  const legalEntitiesEntity = useMemo(
    () => findLegalEntitiesEntity(entities),
    [entities],
  );
  const branchesEntity = useMemo(
    () => findBranchesEntity(entities),
    [entities],
  );
  const usersEntity = useMemo(() => getSystemUsersEntity(entities), [entities]);

  const catalogsReady = useAsyncValue(async () => {
    const ids = [
      legalEntitiesEntity?.id,
      branchesEntity?.id,
      usersEntity?.id,
    ].filter((id): id is string => Boolean(id));
    await Promise.all(ids.map((id) => ensureEntityRecords(id)));
    return true;
  }, [legalEntitiesEntity?.id, branchesEntity?.id, usersEntity?.id]);

  // Recompute when ensureEntityRecords merges rows into the store.
  void catalogsReady;

  const legalEntityOptions = useMemo(
    () => getRelationRecordOptions(legalEntitiesEntity, entities),
    [legalEntitiesEntity, entities],
  );
  const branchOptions = useMemo(
    () => getRelationRecordOptions(branchesEntity, entities),
    [branchesEntity, entities],
  );
  const employeeOptions = useMemo(
    () => getRelationRecordOptions(usersEntity, entities),
    [usersEntity, entities],
  );

  const targets = useMemo(() => {
    if (value.mode === "branches") {
      return value.branchIds.map((id) => ({
        kind: "branch" as const,
        id,
      }));
    }
    if (value.mode === "employees") {
      return value.employeeRecordIds.map((id) => ({
        kind: "employee" as const,
        id,
      }));
    }
    return value.legalEntityIds.map((id) => ({
      kind: "legal_entity" as const,
      id,
    }));
  }, [value]);

  const preview = useAsyncValue(
    () =>
      expandFeedPollAudience({
        entities,
        mode: value.mode,
        targets,
      }),
    [entities, value.mode, targets],
  );

  return (
    <div className="space-y-3 rounded-lg border border-border/80 bg-muted/10 p-3">
      <div>
        <p className="text-sm font-medium">Кто может голосовать</p>
        <p className="text-xs text-muted-foreground">
          Аудитория опроса не зависит от того, кому видна новость
        </p>
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        {MODE_OPTIONS.map((option) => {
          const active = value.mode === option.value;
          const modeDisabled =
            disabled ||
            (option.value === "branches" && !branchesEntity) ||
            (option.value === "employees" && !usersEntity) ||
            (option.value === "legal_entities" && !legalEntitiesEntity);
          return (
            <button
              key={option.value}
              type="button"
              disabled={modeDisabled}
              onClick={() => onChange({ ...value, mode: option.value })}
              className={cn(
                "rounded-lg border px-3 py-2 text-left transition-colors",
                active
                  ? "border-primary/40 bg-primary/5"
                  : "border-border hover:bg-muted/40",
                modeDisabled && "cursor-not-allowed opacity-50",
              )}
            >
              <p className="text-sm font-medium">{option.label}</p>
              <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                {option.hint}
              </p>
            </button>
          );
        })}
      </div>

      {value.mode === "legal_entities" ? (
        legalEntitiesEntity ? (
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              Юридические лица
            </Label>
            <RelationSelect
              id="feed-poll-legal"
              multiple
              disabled={disabled}
              options={legalEntityOptions}
              value={serializeEntityRelationIds(value.legalEntityIds)}
              placeholder="Выберите юрлица"
              aria-label="Юрлица аудитории опроса"
              onChange={(next) =>
                onChange({
                  ...value,
                  legalEntityIds: parseEntityRelationIds(next),
                })
              }
            />
            <p className="text-[11px] text-muted-foreground">
              Пустой список — все сотрудники с доступом к CRM
            </p>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Каталог «Юрлица» не найден
          </p>
        )
      ) : null}

      {value.mode === "branches" ? (
        branchesEntity ? (
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Филиалы</Label>
            <RelationSelect
              id="feed-poll-branches"
              multiple
              disabled={disabled}
              options={branchOptions}
              value={serializeEntityRelationIds(value.branchIds)}
              placeholder="Выберите филиалы"
              aria-label="Филиалы аудитории опроса"
              onChange={(next) =>
                onChange({
                  ...value,
                  branchIds: parseEntityRelationIds(next),
                })
              }
            />
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Каталог «Филиалы» не найден в конфигурации сущностей
          </p>
        )
      ) : null}

      {value.mode === "employees" ? (
        usersEntity ? (
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Сотрудники</Label>
            <RelationSelect
              id="feed-poll-employees"
              multiple
              disabled={disabled}
              options={employeeOptions}
              value={serializeEntityRelationIds(value.employeeRecordIds)}
              placeholder="Найдите сотрудников по имени"
              aria-label="Сотрудники аудитории опроса"
              onChange={(next) =>
                onChange({
                  ...value,
                  employeeRecordIds: parseEntityRelationIds(next),
                })
              }
            />
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Сущность пользователей не найдена
          </p>
        )
      ) : null}

      <div className="rounded-md border border-border/70 bg-background/80 px-3 py-2">
        {preview?.status === "ready" ? (
          <div className="space-y-1">
            <p className="text-sm font-medium tabular-nums">
              {preview.value.eligibleCount}{" "}
              {pluralParticipants(preview.value.eligibleCount)}
            </p>
            {preview.value.sampleNames.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                Например: {preview.value.sampleNames.join(", ")}
                {preview.value.eligibleCount > preview.value.sampleNames.length
                  ? "…"
                  : ""}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                По выбранным условиям пока никого нет
              </p>
            )}
          </div>
        ) : preview?.status === "error" ? (
          <p className="text-xs text-destructive">
            Не удалось посчитать аудиторию
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">Считаем участников…</p>
        )}
      </div>
    </div>
  );
}

function pluralParticipants(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return "участник";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return "участника";
  }
  return "участников";
}
