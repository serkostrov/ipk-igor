import {
  getEntityRecordById,
  getEntityRecordTitle,
  getEntityRecordsByIds,
  getEntityRecordsLinkedByField,
  getEntityValueContext,
  isEntityMirrorTab,
  isEntityNameField,
  isEntityTabWithLinkedEntity,
  parseEntityRelationIds,
  resolveEntityTabParentLinkFieldIds,
  type Entity,
  type EntityRecord,
  type EntityTab,
} from "@/entities/entity";
import { loadContractPaymentSettings } from "@/features/hardcode/deal-card/model/contract-payment-settings";

export type ProjectContractStage = {
  id: string;
  name: string;
  startDate: string | null;
  endDate: string | null;
  order: number;
};

export type ProjectContractStagesResult = {
  stages: ProjectContractStage[];
  message: string | null;
};

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function findContractTab(
  project: Entity,
  contractEntityId: string | undefined,
): EntityTab | null {
  const named = project.tabs.find(
    (tab) => normalizeName(tab.name) === "договор",
  );
  if (named) return named;
  if (!contractEntityId) return null;
  return (
    project.tabs.find(
      (tab) =>
        isEntityTabWithLinkedEntity(tab) &&
        tab.linkedEntityId === contractEntityId,
    ) ?? null
  );
}

async function loadLinkedRecordsFromTab(
  parent: Entity,
  parentRecordId: string,
  tab: EntityTab,
  entities: readonly Entity[],
) {
  if (isEntityTabWithLinkedEntity(tab) && tab.linkedEntityId) {
    const linked = entities.find((entity) => entity.id === tab.linkedEntityId);
    if (!linked) return [];
    const fieldIds = resolveEntityTabParentLinkFieldIds(tab, linked, parent.id);
    const records = (
      await Promise.all(
        fieldIds.map((fieldId) =>
          getEntityRecordsLinkedByField(linked, fieldId, parentRecordId),
        ),
      )
    ).flat();
    const unique = new Map(records.map((record) => [record.id, record]));
    return [...unique.values()];
  }

  if (isEntityMirrorTab(tab) && tab.sourceRelationFieldId) {
    const parentRecord = await getEntityRecordById(parent, parentRecordId);
    if (!parentRecord) return [];
    const ids = parseEntityRelationIds(
      parentRecord.values[tab.sourceRelationFieldId],
    );
    const linked = tab.linkedEntityId
      ? entities.find((entity) => entity.id === tab.linkedEntityId)
      : null;
    if (!linked) return [];
    const records = await Promise.all(
      ids.map((id) => getEntityRecordById(linked, id)),
    );
    return records.filter((record) => record != null);
  }

  return [];
}

async function loadContractIdsFromTab(
  project: Entity,
  projectRecordId: string,
  tab: EntityTab,
  entities: readonly Entity[],
): Promise<string[]> {
  const records = await loadLinkedRecordsFromTab(
    project,
    projectRecordId,
    tab,
    entities,
  );
  return records.map((record) => record.id);
}

function findRelationField(entity: Entity, names: readonly string[]) {
  const wanted = names.map(normalizeName);
  return (
    entity.fields.find(
      (field) =>
        (field.type === "relation" || field.type === "belonging") &&
        wanted.includes(normalizeName(field.name)),
    ) ?? null
  );
}

function recordTitle(
  entity: Entity,
  record: EntityRecord,
  entities: readonly Entity[],
): string {
  const ctx = getEntityValueContext(entities);
  const liveEntity = ctx.entityById.get(entity.id) ?? entity;
  const liveRecord =
    ctx.recordById.get(record.id)?.record ??
    liveEntity.records.find((item) => item.id === record.id) ??
    record;
  const title = getEntityRecordTitle(ctx, liveEntity, liveRecord, "").trim();
  if (title && title !== record.id) return title;

  const nameField = liveEntity.fields.find((field) => isEntityNameField(field));
  const raw = nameField ? (liveRecord.values[nameField.id] ?? "").trim() : "";
  if (raw && raw !== record.id && !raw.includes("{{")) return raw;

  for (const field of liveEntity.fields) {
    if (field.type !== "text" && field.type !== "textarea") continue;
    const value = (liveRecord.values[field.id] ?? "").trim();
    if (value && value !== record.id && !value.includes("{{")) return value;
  }
  return "Без названия";
}

function readDate(values: Record<string, string>, fieldId: string | undefined) {
  if (!fieldId) return null;
  const raw = (values[fieldId] ?? "").trim();
  return raw ? raw.slice(0, 10) : null;
}

function readOrder(
  values: Record<string, string>,
  fieldId: string | undefined,
) {
  if (!fieldId) return null;
  const parsed = Number(String(values[fieldId] ?? "").replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

export async function loadProjectContractStages(
  projectEntityId: string,
  projectRecordId: string,
  entities: readonly Entity[],
): Promise<ProjectContractStagesResult> {
  const settings = await loadContractPaymentSettings();
  const project = entities.find((entity) => entity.id === projectEntityId);
  const contractEntity = settings?.contractEntityId
    ? entities.find((entity) => entity.id === settings.contractEntityId)
    : entities.find((entity) => {
        const name = normalizeName(entity.name);
        return name === "договор" || name === "договоры";
      });
  const stageEntity = settings?.stageEntityId
    ? entities.find((entity) => entity.id === settings.stageEntityId)
    : entities.find((entity) => {
        const name = normalizeName(entity.name);
        return name === "этап по договору" || name === "этапы по договору";
      });

  if (!project || !stageEntity) {
    return {
      stages: [],
      message:
        "Не найдены договор или этапы договора. Проверьте вкладку «Договор» у проекта.",
    };
  }

  const contractTab = findContractTab(project, contractEntity?.id);
  if (!contractTab) {
    return {
      stages: [],
      message: "У проекта нет вкладки «Договор».",
    };
  }

  const contractIds = await loadContractIdsFromTab(
    project,
    projectRecordId,
    contractTab,
    entities,
  );
  if (contractIds.length === 0) {
    return {
      stages: [],
      message: "На вкладке «Договор» у проекта пока нет договора.",
    };
  }

  const contractForStages =
    (contractTab.linkedEntityId
      ? entities.find((entity) => entity.id === contractTab.linkedEntityId)
      : null) ?? contractEntity;
  const stageTab = contractForStages
    ? (contractForStages.tabs.find(
        (tab) => normalizeName(tab.name) === "этапы",
      ) ??
      contractForStages.tabs.find(
        (tab) =>
          isEntityTabWithLinkedEntity(tab) &&
          tab.linkedEntityId === stageEntity.id,
      ) ??
      null)
    : null;

  const stageEntityFromTab = stageTab?.linkedEntityId
    ? entities.find((entity) => entity.id === stageTab.linkedEntityId)
    : null;
  const stageSource = stageEntityFromTab ?? stageEntity;

  let records =
    stageTab && contractForStages
      ? (
          await Promise.all(
            contractIds.map((contractId) =>
              loadLinkedRecordsFromTab(
                contractForStages,
                contractId,
                stageTab,
                entities,
              ),
            ),
          )
        ).flat()
      : [];

  if (records.length === 0) {
    const contractLinkId =
      settings?.stage.contract ||
      findRelationField(stageSource, ["Договор"])?.id ||
      "";
    if (!contractLinkId && !stageTab) {
      return {
        stages: [],
        message: "У этапов договора не настроена связь с договором.",
      };
    }
    if (contractLinkId) {
      records = (
        await Promise.all(
          contractIds.map((contractId) =>
            getEntityRecordsLinkedByField(
              stageSource,
              contractLinkId,
              contractId,
            ),
          ),
        )
      ).flat();
    }
  }
  const unique = new Map(records.map((record) => [record.id, record]));
  const fullRecords = await getEntityRecordsByIds(stageSource, [
    ...unique.keys(),
  ]);
  for (const record of fullRecords) unique.set(record.id, record);
  const stages = [...unique.values()]
    .map((record, index) => ({
      id: record.id,
      name: recordTitle(stageSource, record, entities),
      startDate: readDate(record.values, settings?.stage.start),
      endDate: readDate(record.values, settings?.stage.end),
      order:
        readOrder(record.values, settings?.stage.order) ??
        (readDate(record.values, settings?.stage.start)
          ? Date.parse(readDate(record.values, settings?.stage.start) ?? "")
          : index),
    }))
    .sort(
      (left, right) =>
        left.order - right.order || left.name.localeCompare(right.name, "ru"),
    )
    .map((stage, index) => ({ ...stage, order: index + 1 }));

  if (stages.length === 0) {
    return {
      stages: [],
      message: "В договоре проекта пока нет этапов.",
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
