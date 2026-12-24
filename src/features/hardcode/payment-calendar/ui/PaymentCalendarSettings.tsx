import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  fetchEntityRecordsForEntity,
  getEntityFieldValueKind,
  getEntityRelationTargetId,
  isEntityNameField,
  resolveEntityListFieldOptions,
  useEntityConfig,
  type Entity,
  type EntityField,
  type EntityFieldType,
} from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { cn } from "@/shared/lib/cn";
import { notifyError } from "@/shared/lib/notify";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Chip } from "@/shared/ui/chip";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import {
  blankContractPaymentSettings,
  blankPaymentRequestSettings,
  blankPaymentSplitSettings,
  fetchPaymentSettingsForEdit,
  savePaymentSettings,
  type ContractPaymentSettings,
  type PaymentRequestSettings,
  type PaymentSplitSettings,
} from "../../deal-card/model/contract-payment-settings";
import { fetchDdsSettings } from "../../finance-dashboards/api/dds-settings-api";
import {
  ddsRefPath,
  type DdsSettings,
} from "../../finance-dashboards/model/dds-settings";
import {
  validatePaymentCalendarSettingsServer,
  type PaymentCalendarSettingsServerIssue,
} from "../api/payment-settings-api";
import {
  applyDdsSettingsToPaymentSettings,
  validatePaymentCalendarSettings,
} from "../model/payment-settings-validation";

const NONE = "__none__";
const RELATION_TYPES: EntityFieldType[] = ["relation", "belonging"];
const DATE_TYPES: EntityFieldType[] = ["datetime"];
const LIST_TYPES: EntityFieldType[] = ["list"];
const DAYS_TYPES: EntityFieldType[] = ["daysCount", "number"];
const NUMBER_TYPES: EntityFieldType[] = [
  "number",
  "numberSum",
  "formula",
  "rollup",
  "text",
];
const RATE_TYPES: EntityFieldType[] = [...NUMBER_TYPES, "list"];

const SERVER_ISSUE_LABELS: Record<
  PaymentCalendarSettingsServerIssue["kind"],
  (ref: string) => string
> = {
  entity: (ref) => `сущность ${ref} не найдена в БД`,
  field: (ref) => `поле ${ref} не найдено на сущности в БД`,
  record: (ref) => `статья ${ref} не найдена в БД`,
};

function toggleIn(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
}

function entityPickerLabel(
  entity: Entity,
  entities: readonly Entity[],
): string {
  const targets = Array.from(
    new Set(
      entity.fields
        .filter((f) => f.type === "relation" || f.type === "belonging")
        .map((f) => getEntityRelationTargetId(f))
        .map((id) => (id ? entities.find((e) => e.id === id)?.name : null))
        .filter((name): name is string => !!name && name !== entity.name),
    ),
  );
  return targets.length
    ? `${entity.name} · ${targets.join(", ")}`
    : entity.name;
}

export function PaymentCalendarSettings() {
  const { entities } = useEntityConfig();
  const [draft, setDraft] = useState<ContractPaymentSettings | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [ddsSettings, setDdsSettings] = useState<DdsSettings | null>(null);
  const [serverIssues, setServerIssues] = useState<
    PaymentCalendarSettingsServerIssue[]
  >([]);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [section, setSection] = useState<
    "chain" | "stages" | "dds" | "requests"
  >("chain");

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [doc, dds, found] = await Promise.all([
          fetchPaymentSettingsForEdit(),
          fetchDdsSettings().catch(() => null),
          validatePaymentCalendarSettingsServer().catch(
            () => [] as PaymentCalendarSettingsServerIssue[],
          ),
        ]);
        if (!active) return;
        const initial =
          doc.settings ??
          (dds
            ? applyDdsSettingsToPaymentSettings(
                blankContractPaymentSettings(),
                dds,
              )
            : blankContractPaymentSettings());
        setDraft(initial);
        setUpdatedAt(doc.updatedAt);
        setDdsSettings(dds);
        setServerIssues(found);
      } catch (error) {
        if (active) setLoadError(error);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const localIssues = useMemo(
    () =>
      draft
        ? validatePaymentCalendarSettings(draft, entities, ddsSettings)
        : [],
    [draft, entities, ddsSettings],
  );

  const combinedIssues = useMemo(
    () => [
      ...serverIssues.map((item) => ({
        key: `srv:${item.kind}:${item.path}:${item.ref}`,
        path: item.path,
        message: SERVER_ISSUE_LABELS[item.kind](item.ref),
      })),
      ...localIssues.map((item) => ({
        key: `loc:${item.kind}:${item.path}:${item.ref}`,
        path: item.path,
        message: item.message,
      })),
    ],
    [serverIssues, localIssues],
  );

  // Load article records directly from DB (admin settings only; avoids reading full store).
  const articleEntityId = draft?.articleEntityId || null;
  const articleNameFieldId = useMemo(() => {
    if (!articleEntityId) return null;
    if (ddsSettings?.articles.entityId === articleEntityId) {
      const leaf = ddsRefPath(ddsSettings.articles.name).slice(-1)[0];
      if (leaf) return leaf;
    }
    const entity = entities.find((item) => item.id === articleEntityId);
    return (
      entity?.fields.find(
        (field) => isEntityNameField(field) || field.type === "text",
      )?.id ?? null
    );
  }, [articleEntityId, ddsSettings, entities]);

  const articleParentFieldId = useMemo(() => {
    if (!articleEntityId) return null;
    if (ddsSettings?.articles.entityId === articleEntityId) {
      return ddsRefPath(ddsSettings.articles.parent).slice(-1)[0] ?? null;
    }
    return null;
  }, [articleEntityId, ddsSettings]);

  const articleRecords = useAsyncValue(async () => {
    if (!articleEntityId) return [] as Array<{ id: string; label: string }>;
    const records = await fetchEntityRecordsForEntity(articleEntityId);
    const roots = articleParentFieldId
      ? records.filter(
          (record) =>
            String(record.values[articleParentFieldId] ?? "").trim() === "",
        )
      : records;
    const list = roots.length > 0 ? roots : records;
    return list
      .map((record) => ({
        id: record.id,
        label:
          (articleNameFieldId
            ? String(record.values[articleNameFieldId] ?? "").trim()
            : "") || record.id,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, "ru"));
  }, [articleEntityId, articleNameFieldId, articleParentFieldId]);

  const save = async () => {
    if (!draft || saving) return;
    setSaving(true);
    try {
      const nextUpdatedAt = await savePaymentSettings(draft, updatedAt);
      setUpdatedAt(nextUpdatedAt);
      setServerIssues(
        await validatePaymentCalendarSettingsServer().catch(() => []),
      );
      toast.success("Настройки платёжного календаря сохранены");
    } catch (error) {
      notifyError("Не удалось сохранить настройки платёжного календаря", error);
    } finally {
      setSaving(false);
    }
  };

  const syncFromDds = () => {
    if (!draft || !ddsSettings) return;
    setDraft(applyDdsSettingsToPaymentSettings(draft, ddsSettings));
    toast.success("Поля ДДС подтянуты из настроек ДДС — нажмите «Сохранить»");
  };

  if (loadError) {
    return (
      <Alert variant="warning">
        Не удалось загрузить настройки платёжного календаря.
      </Alert>
    );
  }
  if (!draft) {
    return <div className="text-sm text-muted-foreground">Загрузка…</div>;
  }

  const byId = (id: string) => entities.find((item) => item.id === id) ?? null;
  const dealEntity = byId(draft.dealEntityId);
  const contractEntity = byId(draft.contractEntityId);
  const stageEntity = byId(draft.stageEntityId);
  const detailsEntity = byId(draft.detailsEntityId);
  const ddsEntity = byId(draft.ddsEntityId);
  const articleEntity = byId(draft.articleEntityId);
  const requestEntity = byId(draft.requestEntityId ?? "");
  const requestConfig: PaymentRequestSettings =
    draft.request ?? blankPaymentRequestSettings();
  const paymentEntity = byId(draft.paymentEntityId ?? "");
  const paymentConfig: PaymentSplitSettings =
    draft.payment ?? blankPaymentSplitSettings();

  const patchStage = (patch: Partial<ContractPaymentSettings["stage"]>) =>
    setDraft({ ...draft, stage: { ...draft.stage, ...patch } });
  const patchOrder = (patch: Partial<ContractPaymentSettings["order"]>) =>
    setDraft({ ...draft, order: { ...draft.order, ...patch } });
  const patchDetails = (patch: Partial<ContractPaymentSettings["details"]>) =>
    setDraft({ ...draft, details: { ...draft.details, ...patch } });
  const patchContract = (patch: Partial<ContractPaymentSettings["contract"]>) =>
    setDraft({ ...draft, contract: { ...draft.contract, ...patch } });
  const patchDeal = (patch: Partial<ContractPaymentSettings["deal"]>) =>
    setDraft({ ...draft, deal: { ...draft.deal, ...patch } });
  const patchDds = (patch: Partial<ContractPaymentSettings["dds"]>) =>
    setDraft({ ...draft, dds: { ...draft.dds, ...patch } });
  const patchRequest = (patch: Partial<PaymentRequestSettings>) =>
    setDraft({
      ...draft,
      request: { ...requestConfig, ...patch },
    });
  const patchPayment = (patch: Partial<PaymentSplitSettings>) =>
    setDraft({
      ...draft,
      payment: { ...paymentConfig, ...patch },
    });

  const requestStageField = requestEntity?.fields.find(
    (field) => field.id === requestConfig.stage,
  );
  const requestStageOptions = requestStageField
    ? resolveEntityListFieldOptions(requestStageField, entities)
    : [];

  const orderField = stageEntity?.fields.find(
    (field) => field.id === draft.stage.order,
  );
  const orderOptions = orderField
    ? resolveEntityListFieldOptions(orderField, entities)
    : [];

  const movementField =
    ddsEntity?.fields.find((field) => field.id === draft.dds.direction) ??
    articleEntity?.fields.find(
      (field) => field.id === draft.dds.articleDirection,
    ) ??
    null;
  const movementOptions = movementField
    ? resolveEntityListFieldOptions(movementField, entities)
    : [];

  const sections = [
    { id: "chain", label: "Цепочка" },
    { id: "stages", label: "Этапы" },
    { id: "dds", label: "ДДС" },
    { id: "requests", label: "Заявки" },
  ] as const;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">
            Платёжный календарь
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Откуда календарь берёт сделки, этапы, оплаты и заявки. Если
            структура данных изменится, достаточно переназначить поля.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {ddsSettings ? (
            <Button
              type="button"
              variant="outline"
              onClick={syncFromDds}
              disabled={saving}
            >
              Подтянуть из ДДС
            </Button>
          ) : null}
          <Button type="button" onClick={() => void save()} disabled={saving}>
            {saving ? "Сохранение…" : "Сохранить"}
          </Button>
        </div>
      </div>

      {combinedIssues.length > 0 ? (
        <Alert
          variant="warning"
          title={`Проблемные привязки (${combinedIssues.length})`}
          className="shrink-0"
        >
          <ul className="list-disc pl-5">
            {combinedIssues.map((issue) => (
              <li key={issue.key}>
                {issue.path}: {issue.message}
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}

      <Tabs
        value={section}
        onValueChange={(value) => {
          if (
            value === "chain" ||
            value === "stages" ||
            value === "dds" ||
            value === "requests"
          ) {
            setSection(value);
          }
        }}
        className="min-h-0 flex-1 gap-4 overflow-hidden"
      >
        <TabsList
          className="w-full max-w-full shrink-0 justify-start overflow-x-auto"
          aria-label="Разделы платёжного календаря"
        >
          {sections.map((item) => (
            <TabsTrigger
              key={item.id}
              value={item.id}
              className="flex-none px-3"
            >
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>

        <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto pb-6">
          {section === "chain" ? (
            <>
              <Section
                title="Основные сущности"
                description="Цепочка сущностей, из которых платёжный календарь и карточка сделки строят план оплат."
              >
                <Row label="Сделка">
                  <EntitySelect
                    entities={entities}
                    value={draft.dealEntityId}
                    onChange={(id) => setDraft({ ...draft, dealEntityId: id })}
                  />
                </Row>
                <Row label="Договор">
                  <EntitySelect
                    entities={entities}
                    value={draft.contractEntityId}
                    onChange={(id) =>
                      setDraft({ ...draft, contractEntityId: id })
                    }
                  />
                </Row>
                <Row label="Этап по договору">
                  <EntitySelect
                    entities={entities}
                    value={draft.stageEntityId}
                    onChange={(id) => setDraft({ ...draft, stageEntityId: id })}
                  />
                </Row>
                <Row label="Детали оплаты">
                  <EntitySelect
                    entities={entities}
                    value={draft.detailsEntityId}
                    onChange={(id) =>
                      setDraft({ ...draft, detailsEntityId: id })
                    }
                  />
                </Row>
                <Row label="Юрлицо">
                  <EntitySelect
                    entities={entities}
                    value={draft.legalEntityId}
                    onChange={(id) => setDraft({ ...draft, legalEntityId: id })}
                  />
                </Row>
                <Row label="Контрагент">
                  <EntitySelect
                    entities={entities}
                    value={draft.counterpartyEntityId}
                    onChange={(id) =>
                      setDraft({ ...draft, counterpartyEntityId: id })
                    }
                  />
                </Row>
              </Section>
            </>
          ) : null}

          {section === "stages" ? (
            <>
              <Section
                title="Этап по договору и порядок оплаты"
                description="Суммы, даты и варианты порядка оплаты этапа."
              >
                <FieldRow
                  label="Договор этапа"
                  entity={stageEntity}
                  entities={entities}
                  value={draft.stage.contract}
                  types={RELATION_TYPES}
                  targetEntityId={draft.contractEntityId}
                  onChange={(id) => patchStage({ contract: id })}
                />
                <FieldRow
                  label="Начало этапа"
                  entity={stageEntity}
                  entities={entities}
                  value={draft.stage.start}
                  types={DATE_TYPES}
                  onChange={(id) => patchStage({ start: id })}
                />
                <FieldRow
                  label="Окончание этапа"
                  entity={stageEntity}
                  entities={entities}
                  value={draft.stage.end}
                  types={DATE_TYPES}
                  onChange={(id) => patchStage({ end: id })}
                />
                <FieldRow
                  label="Сумма этапа без НДС"
                  entity={stageEntity}
                  entities={entities}
                  value={draft.stage.net}
                  types={NUMBER_TYPES}
                  onChange={(id) => patchStage({ net: id })}
                />
                <FieldRow
                  label="Ставка НДС этапа"
                  entity={stageEntity}
                  entities={entities}
                  value={draft.stage.rate}
                  types={RATE_TYPES}
                  onChange={(id) => patchStage({ rate: id })}
                />
                <FieldRow
                  label="Сумма НДС этапа"
                  entity={stageEntity}
                  entities={entities}
                  value={draft.stage.vat}
                  types={NUMBER_TYPES}
                  onChange={(id) => patchStage({ vat: id })}
                />
                <FieldRow
                  label="Сумма этапа с НДС"
                  entity={stageEntity}
                  entities={entities}
                  value={draft.stage.gross}
                  types={NUMBER_TYPES}
                  onChange={(id) => patchStage({ gross: id })}
                />
                <FieldRow
                  label="Порядок оплаты (список)"
                  entity={stageEntity}
                  entities={entities}
                  value={draft.stage.order}
                  types={LIST_TYPES}
                  onChange={(id) =>
                    setDraft({
                      ...draft,
                      stage: { ...draft.stage, order: id },
                      order: { advance: "", mixed: "", postpay: "" },
                    })
                  }
                />
                <Row label="= Полный аванс">
                  <OptionSelect
                    options={orderOptions}
                    value={draft.order.advance}
                    onChange={(id) => patchOrder({ advance: id })}
                  />
                </Row>
                <Row label="= Частичный аванс">
                  <OptionSelect
                    options={orderOptions}
                    value={draft.order.mixed}
                    onChange={(id) => patchOrder({ mixed: id })}
                  />
                </Row>
                <Row label="= Постоплата">
                  <OptionSelect
                    options={orderOptions}
                    value={draft.order.postpay}
                    onChange={(id) => patchOrder({ postpay: id })}
                  />
                </Row>
                <FieldRow
                  label="Статья плана (опционально)"
                  entity={stageEntity}
                  entities={entities}
                  value={draft.stage.planArticle ?? ""}
                  types={RELATION_TYPES}
                  targetEntityId={draft.articleEntityId}
                  onChange={(id) =>
                    patchStage({ planArticle: id || undefined })
                  }
                />
                <FieldRow
                  label="Вид деятельности (опционально)"
                  entity={stageEntity}
                  entities={entities}
                  value={draft.stage.activity ?? ""}
                  types={LIST_TYPES}
                  onChange={(id) => patchStage({ activity: id || undefined })}
                />
              </Section>

              <Section
                title="Детали оплаты"
                description="Аванс, дата аванса, приёмка этапа и отсрочка по договору (формат «Количество дней»)."
              >
                <FieldRow
                  label="Связь с этапом"
                  entity={detailsEntity}
                  entities={entities}
                  value={draft.details.stage}
                  types={RELATION_TYPES}
                  targetEntityId={draft.stageEntityId}
                  onChange={(id) => patchDetails({ stage: id })}
                />
                <FieldRow
                  label="Аванс без НДС"
                  entity={detailsEntity}
                  entities={entities}
                  value={draft.details.advanceNet}
                  types={NUMBER_TYPES}
                  onChange={(id) => patchDetails({ advanceNet: id })}
                />
                <FieldRow
                  label="Аванс с НДС"
                  entity={detailsEntity}
                  entities={entities}
                  value={draft.details.advanceGross}
                  types={NUMBER_TYPES}
                  onChange={(id) => patchDetails({ advanceGross: id })}
                />
                <FieldRow
                  label="Дата аванса"
                  entity={detailsEntity}
                  entities={entities}
                  value={draft.details.advanceDate}
                  types={DATE_TYPES}
                  onChange={(id) => patchDetails({ advanceDate: id })}
                />
                <FieldRow
                  label="Приёмка этапа"
                  entity={detailsEntity}
                  entities={entities}
                  value={draft.details.acceptance}
                  types={DAYS_TYPES}
                  onChange={(id) => patchDetails({ acceptance: id })}
                />
                <FieldRow
                  label="Отсрочка по договору"
                  entity={detailsEntity}
                  entities={entities}
                  value={draft.details.deferral}
                  types={DAYS_TYPES}
                  onChange={(id) => patchDetails({ deferral: id })}
                />
              </Section>
            </>
          ) : null}

          {section === "chain" ? (
            <Section
              title="Договор и Сделка"
              description="Связь договора со сделкой и наследование юрлица, контрагента и статьи плана."
            >
              <FieldRow
                label="Договор → Сделка"
                entity={contractEntity}
                entities={entities}
                value={draft.contract.deal}
                types={RELATION_TYPES}
                targetEntityId={draft.dealEntityId}
                onChange={(id) => patchContract({ deal: id })}
              />
              <FieldRow
                label="Договор → Сумма без НДС"
                entity={contractEntity}
                entities={entities}
                value={draft.contract.net}
                types={NUMBER_TYPES}
                onChange={(id) => patchContract({ net: id })}
              />
              <FieldRow
                label="Договор → Сумма с НДС"
                entity={contractEntity}
                entities={entities}
                value={draft.contract.gross}
                types={NUMBER_TYPES}
                onChange={(id) => patchContract({ gross: id })}
              />
              <FieldRow
                label="Договор → НДС"
                entity={contractEntity}
                entities={entities}
                value={draft.contract.vat}
                types={NUMBER_TYPES}
                onChange={(id) => patchContract({ vat: id })}
              />
              <FieldRow
                label="Договор → Юрлицо"
                entity={contractEntity}
                entities={entities}
                value={draft.contract.legal}
                types={RELATION_TYPES}
                targetEntityId={draft.legalEntityId}
                onChange={(id) => patchContract({ legal: id })}
              />
              <FieldRow
                label="Договор → Контрагент"
                entity={contractEntity}
                entities={entities}
                value={draft.contract.counterparty}
                types={RELATION_TYPES}
                targetEntityId={draft.counterpartyEntityId}
                onChange={(id) => patchContract({ counterparty: id })}
              />
              <FieldRow
                label="Сделка → Юрлицо"
                entity={dealEntity}
                entities={entities}
                value={draft.deal.legal}
                types={RELATION_TYPES}
                targetEntityId={draft.legalEntityId}
                onChange={(id) => patchDeal({ legal: id })}
              />
              <FieldRow
                label="Сделка → Контрагент"
                entity={dealEntity}
                entities={entities}
                value={draft.deal.counterparty}
                types={RELATION_TYPES}
                targetEntityId={draft.counterpartyEntityId}
                onChange={(id) => patchDeal({ counterparty: id })}
              />
              <FieldRow
                label="Договор → Статья плана (опц.)"
                entity={contractEntity}
                entities={entities}
                value={draft.contract.planArticle ?? ""}
                types={RELATION_TYPES}
                targetEntityId={draft.articleEntityId}
                onChange={(id) =>
                  patchContract({ planArticle: id || undefined })
                }
              />
              <FieldRow
                label="Сделка → Статья плана (опц.)"
                entity={dealEntity}
                entities={entities}
                value={draft.deal.planArticle ?? ""}
                types={RELATION_TYPES}
                targetEntityId={draft.articleEntityId}
                onChange={(id) => patchDeal({ planArticle: id || undefined })}
              />
            </Section>
          ) : null}

          {section === "dds" ? (
            <Section
              title="Источник ДДС и статьи плана"
              description="Общие поля операций и статей ДДС можно подтянуть из вкладки «ДДС» кнопкой сверху; дополнительно укажите связи со сделкой, договором и этапом."
            >
              <Row label="Сущность ДДС">
                <EntitySelect
                  entities={entities}
                  value={draft.ddsEntityId}
                  onChange={(id) => setDraft({ ...draft, ddsEntityId: id })}
                />
              </Row>
              <Row label="Сущность статей ДДС">
                <EntitySelect
                  entities={entities}
                  value={draft.articleEntityId}
                  onChange={(id) => setDraft({ ...draft, articleEntityId: id })}
                />
              </Row>
              <FieldRow
                label="Дата операции"
                entity={ddsEntity}
                entities={entities}
                value={draft.dds.date}
                types={DATE_TYPES}
                onChange={(id) => patchDds({ date: id })}
              />
              <FieldRow
                label="Сумма с НДС"
                entity={ddsEntity}
                entities={entities}
                value={draft.dds.gross}
                types={NUMBER_TYPES}
                onChange={(id) => patchDds({ gross: id })}
              />
              <FieldRow
                label="Сумма без НДС"
                entity={ddsEntity}
                entities={entities}
                value={draft.dds.net}
                types={NUMBER_TYPES}
                onChange={(id) => patchDds({ net: id })}
              />
              <FieldRow
                label="НДС"
                entity={ddsEntity}
                entities={entities}
                value={draft.dds.vat}
                types={NUMBER_TYPES}
                onChange={(id) => patchDds({ vat: id })}
              />
              <FieldRow
                label="Ставка НДС"
                entity={ddsEntity}
                entities={entities}
                value={draft.dds.rate}
                types={RATE_TYPES}
                onChange={(id) => patchDds({ rate: id })}
              />
              <FieldRow
                label="Сделка"
                entity={ddsEntity}
                entities={entities}
                value={draft.dds.deal}
                types={RELATION_TYPES}
                targetEntityId={draft.dealEntityId}
                onChange={(id) => patchDds({ deal: id })}
              />
              <FieldRow
                label="Договор (опционально)"
                entity={ddsEntity}
                entities={entities}
                value={draft.dds.contract ?? ""}
                types={RELATION_TYPES}
                targetEntityId={draft.contractEntityId}
                onChange={(id) => patchDds({ contract: id || undefined })}
              />
              <FieldRow
                label="Этап по договору (опционально)"
                entity={ddsEntity}
                entities={entities}
                value={draft.dds.stage ?? ""}
                types={RELATION_TYPES}
                targetEntityId={draft.stageEntityId}
                onChange={(id) => patchDds({ stage: id || undefined })}
              />
              <FieldRow
                label="Юрлицо"
                entity={ddsEntity}
                entities={entities}
                value={draft.dds.legal}
                types={RELATION_TYPES}
                targetEntityId={draft.legalEntityId}
                onChange={(id) => patchDds({ legal: id })}
              />
              <FieldRow
                label="Контрагент"
                entity={ddsEntity}
                entities={entities}
                value={draft.dds.counterparty}
                types={RELATION_TYPES}
                targetEntityId={draft.counterpartyEntityId}
                onChange={(id) => patchDds({ counterparty: id })}
              />
              <FieldRow
                label="Статья ДДС"
                entity={ddsEntity}
                entities={entities}
                value={draft.dds.article}
                types={RELATION_TYPES}
                targetEntityId={draft.articleEntityId}
                onChange={(id) => patchDds({ article: id })}
              />
              <FieldRow
                label="Движение на операции"
                entity={ddsEntity}
                entities={entities}
                value={draft.dds.direction}
                types={LIST_TYPES}
                onChange={(id) => patchDds({ direction: id })}
              />
              <FieldRow
                label="Движение на статье ДДС"
                entity={articleEntity}
                entities={entities}
                value={draft.dds.articleDirection}
                types={LIST_TYPES}
                onChange={(id) => patchDds({ articleDirection: id })}
              />
              <Row label="= Поступление">
                <OptionSelect
                  options={movementOptions}
                  value={draft.dds.income}
                  onChange={(id) => patchDds({ income: id })}
                />
              </Row>
              <Row label="= Выбытие">
                <OptionSelect
                  options={movementOptions}
                  value={draft.dds.expense}
                  onChange={(id) => patchDds({ expense: id })}
                />
              </Row>

              {articleEntityId ? (
                <div className="grid gap-1.5 sm:col-span-2 xl:col-span-3">
                  <span className="text-sm text-muted-foreground">
                    Статьи плановых поступлений по умолчанию
                  </span>
                  {articleRecords.status === "loading" ? (
                    <span className="text-sm text-muted-foreground">
                      Загрузка статей…
                    </span>
                  ) : articleRecords.status !== "ready" ||
                    articleRecords.value.length === 0 ? (
                    <span className="text-sm text-muted-foreground">
                      В сущности статей ДДС пока нет записей.
                    </span>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {articleRecords.value.map((article) => (
                        <Chip
                          key={article.id}
                          active={draft.planArticles.includes(article.id)}
                          onClick={() =>
                            setDraft({
                              ...draft,
                              planArticles: toggleIn(
                                draft.planArticles,
                                article.id,
                              ),
                            })
                          }
                        >
                          {article.label}
                        </Chip>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
            </Section>
          ) : null}

          {section === "requests" ? (
            <>
              <Section
                title="Заявки на оплату"
                description="Заявка остаётся потолком суммы. В календарь попадают оплаты, а статья, юрлицо и контрагент читаются с заявки."
              >
                <Row label="Сущность заявок на оплату">
                  <EntitySelect
                    entities={entities}
                    value={draft.requestEntityId ?? ""}
                    onChange={(id) =>
                      setDraft({
                        ...draft,
                        requestEntityId: id || undefined,
                        request: id ? requestConfig : undefined,
                      })
                    }
                  />
                </Row>
                <FieldRow
                  label="Согласованная плановая дата"
                  entity={requestEntity}
                  entities={entities}
                  value={requestConfig.date}
                  types={DATE_TYPES}
                  onChange={(id) => patchRequest({ date: id })}
                />
                <FieldRow
                  label="Статья затрат"
                  entity={requestEntity}
                  entities={entities}
                  value={requestConfig.article}
                  types={RELATION_TYPES}
                  targetEntityId={draft.articleEntityId}
                  onChange={(id) => patchRequest({ article: id })}
                />
                <FieldRow
                  label="Стадия заявки"
                  entity={requestEntity}
                  entities={entities}
                  value={requestConfig.stage}
                  types={LIST_TYPES}
                  onChange={(id) =>
                    patchRequest({ stage: id, planStages: [], paidStages: [] })
                  }
                />
                <FieldRow
                  label="Сумма без НДС"
                  entity={requestEntity}
                  entities={entities}
                  value={requestConfig.net}
                  types={NUMBER_TYPES}
                  onChange={(id) => patchRequest({ net: id })}
                />
                <FieldRow
                  label="Сумма с НДС"
                  entity={requestEntity}
                  entities={entities}
                  value={requestConfig.gross}
                  types={NUMBER_TYPES}
                  onChange={(id) => patchRequest({ gross: id })}
                />
                <FieldRow
                  label="НДС"
                  entity={requestEntity}
                  entities={entities}
                  value={requestConfig.vat}
                  types={NUMBER_TYPES}
                  onChange={(id) => patchRequest({ vat: id })}
                />
                <FieldRow
                  label="Ставка НДС"
                  entity={requestEntity}
                  entities={entities}
                  value={requestConfig.rate}
                  types={RATE_TYPES}
                  onChange={(id) => patchRequest({ rate: id })}
                />
                <FieldRow
                  label="Юрлицо"
                  entity={requestEntity}
                  entities={entities}
                  value={requestConfig.legal}
                  types={RELATION_TYPES}
                  targetEntityId={draft.legalEntityId}
                  onChange={(id) => patchRequest({ legal: id })}
                />
                <FieldRow
                  label="Контрагент"
                  entity={requestEntity}
                  entities={entities}
                  value={requestConfig.counterparty}
                  types={RELATION_TYPES}
                  targetEntityId={draft.counterpartyEntityId}
                  onChange={(id) => patchRequest({ counterparty: id })}
                />
                <FieldRow
                  label="Договор (опционально)"
                  entity={requestEntity}
                  entities={entities}
                  value={requestConfig.contract}
                  types={RELATION_TYPES}
                  targetEntityId={draft.contractEntityId}
                  onChange={(id) => patchRequest({ contract: id })}
                />
                <FieldRow
                  label="Сделка (опционально)"
                  entity={requestEntity}
                  entities={entities}
                  value={requestConfig.deal}
                  types={RELATION_TYPES}
                  targetEntityId={draft.dealEntityId}
                  onChange={(id) => patchRequest({ deal: id })}
                />
                <FieldRow
                  label="Этап по договору (опционально)"
                  entity={requestEntity}
                  entities={entities}
                  value={requestConfig.contractStage}
                  types={RELATION_TYPES}
                  targetEntityId={draft.stageEntityId}
                  onChange={(id) => patchRequest({ contractStage: id })}
                />
                {requestStageOptions.length > 0 ? (
                  <>
                    <div className="grid gap-1.5 sm:col-span-2 xl:col-span-3">
                      <span className="text-sm text-muted-foreground">
                        Стадии, попадающие в план (если не выбраны — попадут все
                        заявки с заполненной согласованной датой)
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {requestStageOptions.map((option) => (
                          <Chip
                            key={option.id}
                            active={requestConfig.planStages.includes(
                              option.id,
                            )}
                            onClick={() =>
                              patchRequest({
                                planStages: toggleIn(
                                  requestConfig.planStages,
                                  option.id,
                                ),
                              })
                            }
                          >
                            {option.name}
                          </Chip>
                        ))}
                      </div>
                    </div>
                    <div className="grid gap-1.5 sm:col-span-2 xl:col-span-3">
                      <span className="text-sm text-muted-foreground">
                        Стадии = Оплачено (остаются в графике и таблице со
                        статусом «Оплачен»)
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {requestStageOptions.map((option) => (
                          <Chip
                            key={option.id}
                            active={requestConfig.paidStages.includes(
                              option.id,
                            )}
                            onClick={() =>
                              patchRequest({
                                paidStages: toggleIn(
                                  requestConfig.paidStages,
                                  option.id,
                                ),
                              })
                            }
                          >
                            {option.name}
                          </Chip>
                        ))}
                      </div>
                    </div>
                  </>
                ) : null}
              </Section>

              <Section
                title="Оплаты заявок (плановые выбытия)"
                description="Одна строка календаря — одна оплата. Дата, стадия и сумма берутся с оплаты."
              >
                <Row label="Сущность оплат">
                  <EntitySelect
                    entities={entities}
                    value={draft.paymentEntityId ?? ""}
                    onChange={(id) =>
                      setDraft({
                        ...draft,
                        paymentEntityId: id || undefined,
                        payment: id ? paymentConfig : undefined,
                      })
                    }
                  />
                </Row>
                <FieldRow
                  label="Связь с заявкой"
                  entity={paymentEntity}
                  entities={entities}
                  value={paymentConfig.requestLink}
                  types={RELATION_TYPES}
                  targetEntityId={draft.requestEntityId}
                  onChange={(id) => patchPayment({ requestLink: id })}
                />
                <FieldRow
                  label="Плановая дата оплаты"
                  entity={paymentEntity}
                  entities={entities}
                  value={paymentConfig.date}
                  types={DATE_TYPES}
                  onChange={(id) => patchPayment({ date: id })}
                />
                <FieldRow
                  label="Стадия оплаты"
                  entity={paymentEntity}
                  entities={entities}
                  value={paymentConfig.stage}
                  types={LIST_TYPES}
                  onChange={(id) =>
                    patchPayment({ stage: id, planStages: [], paidStages: [] })
                  }
                />
                <FieldRow
                  label="Сумма без НДС"
                  entity={paymentEntity}
                  entities={entities}
                  value={paymentConfig.net}
                  types={NUMBER_TYPES}
                  onChange={(id) => patchPayment({ net: id })}
                />
                <FieldRow
                  label="Сумма с НДС"
                  entity={paymentEntity}
                  entities={entities}
                  value={paymentConfig.gross}
                  types={NUMBER_TYPES}
                  onChange={(id) => patchPayment({ gross: id })}
                />
                <FieldRow
                  label="НДС"
                  entity={paymentEntity}
                  entities={entities}
                  value={paymentConfig.vat}
                  types={NUMBER_TYPES}
                  onChange={(id) => patchPayment({ vat: id })}
                />
              </Section>
            </>
          ) : null}
        </div>
      </Tabs>
    </div>
  );
}

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card/50 p-4">
      <div>
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        {description ? (
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{children}</div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <span className="text-sm font-medium text-foreground">{label}</span>
      {children}
    </div>
  );
}

function EntitySelect({
  entities,
  value,
  onChange,
}: {
  entities: readonly Entity[];
  value: string;
  onChange: (id: string) => void;
}) {
  const selected = value
    ? (entities.find((item) => item.id === value)?.name ?? "Не выбрано")
    : "Не выбрано";
  return (
    <Select
      value={value || NONE}
      onValueChange={(next) => onChange(!next || next === NONE ? "" : next)}
    >
      <SelectTrigger className="h-9 w-full text-sm">
        <SelectValue placeholder="Не выбрано">{selected}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>Не выбрано</SelectItem>
        {entities.map((entity) => (
          <SelectItem key={entity.id} value={entity.id}>
            {entityPickerLabel(entity, entities)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function FieldRow({
  label,
  entity,
  entities,
  value,
  types,
  targetEntityId,
  onChange,
}: {
  label: string;
  entity: Entity | null;
  entities: readonly Entity[];
  value: string;
  types: EntityFieldType[];
  targetEntityId?: string;
  onChange: (id: string) => void;
}) {
  const matches = (field: EntityField) => {
    if (types.includes("number") && entity) {
      if (getEntityFieldValueKind(entity, field, entities) === "number")
        return true;
    }
    if (types.length > 0 && !types.includes(field.type)) return false;
    if (
      targetEntityId &&
      (field.type === "relation" || field.type === "belonging")
    ) {
      return getEntityRelationTargetId(field) === targetEntityId;
    }
    return true;
  };
  const sorted = entity
    ? [...entity.fields].sort(
        (a, b) => Number(!matches(a)) - Number(!matches(b)),
      )
    : [];
  const selected =
    (value ? entity?.fields.find((item) => item.id === value)?.name : null) ??
    "Не выбрано";

  return (
    <Row label={label}>
      <Select
        value={value || NONE}
        onValueChange={(next) => onChange(!next || next === NONE ? "" : next)}
        disabled={!entity}
      >
        <SelectTrigger className="h-9 w-full text-sm">
          <SelectValue placeholder="Не выбрано">{selected}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>Не выбрано</SelectItem>
          <SelectGroup>
            {sorted.map((field) => (
              <SelectItem
                key={field.id}
                value={field.id}
                className={cn(!matches(field) && "text-muted-foreground/50")}
              >
                {field.name}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Row>
  );
}

function OptionSelect({
  options,
  value,
  onChange,
}: {
  options: ReadonlyArray<{ id: string; name: string }>;
  value: string;
  onChange: (id: string) => void;
}) {
  const selected =
    (value ? options.find((item) => item.id === value)?.name : null) ??
    "Не выбрано";
  return (
    <Select
      value={value || NONE}
      onValueChange={(next) => onChange(!next || next === NONE ? "" : next)}
      disabled={options.length === 0}
    >
      <SelectTrigger className="h-9 w-full text-sm">
        <SelectValue placeholder="Не выбрано">{selected}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>Не выбрано</SelectItem>
        {options.map((option) => (
          <SelectItem key={option.id} value={option.id}>
            {option.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
