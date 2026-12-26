import {
  getEntityRecordsByIds,
  getEntityRecordsLinkedByField,
  isEntityNameField,
  isEntityTabWithLinkedEntity,
  type Entity,
  type EntityRecord,
  type EntityTab,
} from "@/entities/entity";
import { loadContractPaymentSettings } from "@/features/hardcode/deal-card/model/contract-payment-settings";

export type ProjectStage = {
  id: string;
  name: string;
  startDate: string | null;
  endDate: string | null;
  order: number;
};

export type ProjectStagesResult = {
  stages: ProjectStage[];
  message: string | null;
};

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function findNamedField(
  entity: Entity,
  names: readonly string[],
  types?: readonly string[],
) {
  const wanted = names.map(normalizeName);
  return (
    entity.fields.find(
      (field) =>
        wanted.includes(normalizeName(field.name)) &&
        (types == null || types.includes(field.type)),
    ) ?? null
  );
}

function findProjectStagesTab(
  project: Entity,
  stageEntityId: string,
): EntityTab | null {
  const named = project.tabs.find(
    (tab) =>
      isEntityTabWithLinkedEntity(tab) &&
      normalizeName(tab.name) === "этапы" &&
      tab.linkedEntityId === stageEntityId,
  );
  if (named) return named;
  return (
    project.tabs.find(
      (tab) =>
        isEntityTabWithLinkedEntity(tab) &&
        tab.linkedEntityId === stageEntityId,
    ) ?? null
  );
}

function recordTitle(entity: Entity, record: EntityRecord): string {
  const nameField =
    entity.fields.find((field) => isEntityNameField(field)) ??
    findNamedField(entity, ["Название"]);
  const raw = nameField ? (record.values[nameField.id] ?? "").trim() : "";
  if (raw && raw !== record.id && !raw.includes("{{")) return raw;

  for (const field of entity.fields) {
    if (field.type !== "text" && field.type !== "textarea") continue;
    const value = (record.values[field.id] ?? "").trim();
    if (value && value !== record.id && !value.includes("{{")) return value;
  }
  return "Без названия";
}

function readDate(values: Record<string, string>, fieldId: string | undefined) {
  if (!fieldId) return null;
  const raw = (values[fieldId] ?? "").trim();
  return raw ? raw.slice(0, 10) : null;
}

export async function loadProjectStages(
  projectEntityId: string,
  projectRecordId: string,
  entities: readonly Entity[],
): Promise<ProjectStagesResult> {
  const settings = await loadContractPaymentSettings();
  const project = entities.find((entity) => entity.id === projectEntityId);
  const stageEntity = settings?.stageEntityId
    ? entities.find((entity) => entity.id === settings.stageEntityId)
    : entities.find((entity) => {
        const name = normalizeName(entity.name);
        return name === "этап по договору" || name === "этапы по договору";
      });

  if (!project || !stageEntity) {
    return {
      stages: [],
      message: "Не найдены этапы проекта. Проверьте вкладку «Этапы».",
    };
  }

  const stageTab = findProjectStagesTab(project, stageEntity.id);
  const projectLinkId =
    stageTab?.parentLinkFieldId ||
    findNamedField(stageEntity, ["Проект"], ["relation", "belonging"])?.id ||
    "";

  if (!stageTab && !projectLinkId) {
    return {
      stages: [],
      message: "У проекта нет вкладки «Этапы».",
    };
  }

  const records = projectLinkId
    ? await getEntityRecordsLinkedByField(
        stageEntity,
        projectLinkId,
        projectRecordId,
      )
    : [];
  const unique = new Map(records.map((record) => [record.id, record]));
  const fullRecords = await getEntityRecordsByIds(stageEntity, [
    ...unique.keys(),
  ]);
  for (const record of fullRecords) unique.set(record.id, record);

  const startFieldId =
    settings?.stage.start ||
    findNamedField(stageEntity, ["Дата начала"], ["datetime"])?.id;
  const endFieldId =
    settings?.stage.end ||
    findNamedField(stageEntity, ["Дата окончания"], ["datetime"])?.id;

  const stages = [...unique.values()]
    .map((record, index) => {
      const startDate = readDate(record.values, startFieldId);
      return {
        id: record.id,
        name: recordTitle(stageEntity, record),
        startDate,
        endDate: readDate(record.values, endFieldId),
        order: startDate ? Date.parse(startDate) : index,
      };
    })
    .sort(
      (left, right) =>
        left.order - right.order || left.name.localeCompare(right.name, "ru"),
    )
    .map((stage, index) => ({ ...stage, order: index + 1 }));

  if (stages.length === 0) {
    return {
      stages: [],
      message: "У проекта пока нет этапов. Этапы появляются из договора.",
    };
  }

  return { stages, message: null };
}

export function formatStagePeriod(
  startDate: string | null,
  endDate: string | null,
): string | null {
  const format = (value: string) => {
    const [year, month, day] = value.split("-");
    if (!year || !month || !day) return value;
    return `${day}.${month}.${year}`;
  };
  if (startDate && endDate) return `${format(startDate)} — ${format(endDate)}`;
  if (startDate) return `с ${format(startDate)}`;
  if (endDate) return `до ${format(endDate)}`;
  return null;
}
