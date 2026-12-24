import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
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
  fetchEntityRecordsForEntity,
  getEntityFieldTypeLabel,
  getEntityRelationTargetId,
  resolveEntityListFieldOptions,
  SYSTEM_USERS_ENTITY_ID,
  useEntityConfig,
  type Entity,
  type EntityField,
  type EntityFieldType,
} from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { DDS_LEVELS, DDS_LEVEL_LABELS } from "@/entities/access";
import {
  blankDdsSettings,
  blankDdsSafes,
  blankDdsWalletPartOptions,
  ddsRefPath,
  ddsArticleKinds,
  ddsSafeLevels,
  ddsWalletPartOptions,
  DDS_ARTICLE_KIND_KEYS,
  findStaleDdsFieldRefs,
  makeDdsRef,
  type DdsAccessConfig,
  type DdsArticleKinds,
  type DdsFieldRef,
  type DdsSafesConfig,
  type DdsSettings,
} from "../model/dds-settings";
import {
  WALLET_PART_LABELS,
  WALLET_PARTS,
  type WalletPart,
} from "../../dds/wallet-parts";
import {
  fetchDdsSettings,
  saveDdsSettings,
  validateDdsSettings,
  type DdsSettingsIssue,
} from "../api/dds-settings-api";

const NONE = "__none__";
const RELATION_TYPES: EntityFieldType[] = ["relation", "belonging"];
const DATE_TYPES: EntityFieldType[] = ["datetime"];
const LIST_TYPES: EntityFieldType[] = ["list"];
const TEXT_TYPES: EntityFieldType[] = ["text", "textarea"];
const BOOLEAN_TYPES: EntityFieldType[] = ["boolean"];
const NUMBER_TYPES: EntityFieldType[] = [
  "number",
  "numberSum",
  "formula",
  "rollup",
  "timeHours",
  "relatedTimeHours",
];
/**
 * The operations' VAT rate is a number — or a list of named rates («без НДС»,
 * «5», «22»): the payment calendar reads the rate out of the option's name.
 */
const VAT_RATE_TYPES: EntityFieldType[] = [...NUMBER_TYPES, "list"];
/** The DDS level of a wallet is a number — or the digits in a text field. */
const DDS_LEVEL_TYPES: EntityFieldType[] = [...NUMBER_TYPES, "text"];

const KIND_LABELS: Record<keyof DdsArticleKinds, string> = {
  clients: "Клиенты",
  vat: "НДС",
  depositInterest: "Проценты по депозиту",
  returnsAndSales: "Возвраты и продажа ОС",
  internalTransfer: "Перевод между счетами",
};

/** What is broken about a reference, by the kind the validator reports. */
const ISSUE_LABELS: Record<DdsSettingsIssue["kind"], (ref: string) => string> =
  {
    entity: (ref) => `сущность «${ref}» не найдена`,
    record: (ref) => `запись «${ref}» удалена`,
    field: (ref) => `поле «${ref}» удалено`,
    type: (ref) =>
      `привязано поле типа «${getEntityFieldTypeLabel(ref as EntityFieldType)}», а нужно «Да/Нет»`,
    option: (ref) => `вариант «${ref}» удалён`,
  };

/** The list with the item added, or removed when it is already there. */
function toggleIn<T>(list: readonly T[], item: T): T[] {
  return list.includes(item)
    ? list.filter((known) => known !== item)
    : [...list, item];
}

export function DdsSettings() {
  const { entities } = useEntityConfig();
  const [draft, setDraft] = useState<DdsSettings | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [section, setSection] = useState<
    "operations" | "articles" | "wallets" | "dicts" | "plan"
  >("operations");
  // Entity-level breakage comes from the server (a mapped entity was deleted);
  // dangling FIELD refs we detect client-side against the loaded config.
  const [serverIssues, setServerIssues] = useState<DdsSettingsIssue[]>([]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [stored, found] = await Promise.all([
          fetchDdsSettings(),
          validateDdsSettings().catch(() => [] as DdsSettingsIssue[]),
        ]);
        if (!active) return;
        setDraft(stored ?? blankDdsSettings());
        setServerIssues(found);
      } catch (error) {
        if (active) setLoadError(error);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const fieldIssues = useMemo(
    () => (draft ? findStaleDdsFieldRefs(draft, entities) : []),
    [draft, entities],
  );
  const issues = useMemo(
    () => [
      ...serverIssues.map((i) => ({ path: i.path, ref: i.ref, kind: i.kind })),
      ...fieldIssues.map((i) => ({
        path: i.path,
        ref: i.ref,
        kind: i.kind,
      })),
    ],
    [serverIssues, fieldIssues],
  );

  // Article kinds map to specific article RECORDS (the one place these settings
  // reference records). Load the articles dictionary (admin page only) and offer
  // the ROOT articles as toggle chips; children inherit the root's kind.
  const articleEntityId = draft?.articles.entityId ?? null;
  const articleNameLeaf = draft
    ? (ddsRefPath(draft.articles.name).slice(-1)[0] ?? null)
    : null;
  const articleParentLeaf = draft
    ? (ddsRefPath(draft.articles.parent).slice(-1)[0] ?? null)
    : null;
  const rootArticlesValue = useAsyncValue(async () => {
    if (!articleEntityId) return [] as Array<{ id: string; label: string }>;
    const records = await fetchEntityRecordsForEntity(articleEntityId);
    return records
      .filter(
        (r) =>
          !articleParentLeaf ||
          String(r.values[articleParentLeaf] ?? "").trim() === "",
      )
      .map((r) => ({
        id: r.id,
        label:
          (articleNameLeaf
            ? String(r.values[articleNameLeaf] ?? "").trim()
            : "") || r.id,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, "ru"));
  }, [articleEntityId, articleNameLeaf, articleParentLeaf]);

  // All article records (children included) for the «Поступление → в расход»
  // slot: it matches the operation's own article, no kind inheritance.
  const allArticlesValue = useAsyncValue(async () => {
    if (!articleEntityId) return [] as Array<{ id: string; label: string }>;
    const records = await fetchEntityRecordsForEntity(articleEntityId);
    return records
      .map((r) => ({
        id: r.id,
        label:
          (articleNameLeaf
            ? String(r.values[articleNameLeaf] ?? "").trim()
            : "") || r.id,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, "ru"));
  }, [articleEntityId, articleNameLeaf]);

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await saveDdsSettings(draft);
      setServerIssues(await validateDdsSettings().catch(() => []));
      toast.success("Настройки ДДС сохранены");
    } catch (error) {
      notifyError("Не удалось сохранить настройки ДДС", error);
    } finally {
      setSaving(false);
    }
  };

  if (loadError) {
    return <Alert>Не удалось загрузить настройки ДДС.</Alert>;
  }
  if (!draft) {
    return (
      <div className="text-sm text-muted-foreground">Загрузка настроек…</div>
    );
  }

  const ops = draft.operations;
  const patchOps = (patch: Partial<DdsSettings["operations"]>) =>
    setDraft({ ...draft, operations: { ...draft.operations, ...patch } });
  const patchArticles = (patch: Partial<DdsSettings["articles"]>) =>
    setDraft({ ...draft, articles: { ...draft.articles, ...patch } });
  const articleKinds = ddsArticleKinds(draft.articles);
  const toggleArticleKind = (kind: keyof DdsArticleKinds, id: string) => {
    patchArticles({
      kinds: { ...articleKinds, [kind]: toggleIn(articleKinds[kind], id) },
    });
  };
  const incomeToExpenseIds = draft.articles.incomeToExpenseArticleIds ?? [];
  const toggleIncomeToExpense = (id: string) => {
    patchArticles({
      incomeToExpenseArticleIds: toggleIn(incomeToExpenseIds, id),
    });
  };
  const patchWallets = (patch: Partial<DdsSettings["wallets"]>) =>
    setDraft({ ...draft, wallets: { ...draft.wallets, ...patch } });
  const access: DdsAccessConfig = draft.access ?? {
    deptEntityId: null,
    userDepartment: null,
  };
  const patchAccess = (patch: Partial<DdsAccessConfig>) =>
    setDraft({ ...draft, access: { ...access, ...patch } });
  const safes: DdsSafesConfig = draft.safes ?? blankDdsSafes();
  const patchSafes = (patch: Partial<DdsSafesConfig>) =>
    setDraft({ ...draft, safes: { ...safes, ...patch } });
  const safeLevels = ddsSafeLevels(safes);

  // Movement options come from the article's movement field (where this register
  // defines Поступление / Выбытие), falling back to the operation's own field.
  const movementLeaf =
    resolveLeafField(
      entities,
      draft.articles.entityId,
      ddsRefPath(draft.articles.movement),
    ) ?? resolveLeafField(entities, ops.entityId, ddsRefPath(ops.movement));
  const movementOptions = movementLeaf
    ? resolveEntityListFieldOptions(movementLeaf, entities)
    : [];

  // «Done» statuses come from the mapped status field's own options, so the
  // admin picks exactly which values mean выполнено (toggle chips, like the
  // timesheet's «завершено»). Empty → the RPC treats any non-empty status as done.
  const statusLeaf = resolveLeafField(
    entities,
    ops.entityId,
    ddsRefPath(ops.status),
  );
  const statusOptions = statusLeaf
    ? resolveEntityListFieldOptions(statusLeaf, entities)
    : [];
  const toggleDoneStatus = (optionId: string) => {
    patchOps({ doneStatusOptions: toggleIn(ops.doneStatusOptions, optionId) });
  };

  // Wallet part of an article: the «Часть кошелька» list field and which of
  // its options mean each part. An article without its own option inherits the
  // parent's; anything unmapped counts as р/с.
  const walletPartLeaf = resolveLeafField(
    entities,
    draft.articles.entityId,
    ddsRefPath(draft.articles.walletPart ?? null),
  );
  const walletPartOptions = walletPartLeaf
    ? resolveEntityListFieldOptions(walletPartLeaf, entities)
    : [];
  const partOptions = ddsWalletPartOptions(draft.articles);
  const toggleWalletPartOption = (part: WalletPart, optionId: string) => {
    patchArticles({
      walletPartOptions: {
        ...partOptions,
        [part]: toggleIn(partOptions[part], optionId),
      },
    });
  };

  // Activities that only move money between own accounts — the report leaves
  // them out. Picked among the options of the «Вид деятельности» field.
  const activityLeaf = resolveLeafField(
    entities,
    draft.articles.entityId,
    ddsRefPath(draft.articles.activity ?? null),
  );
  const activityOptions = activityLeaf
    ? resolveEntityListFieldOptions(activityLeaf, entities)
    : [];
  const technicalActivities = draft.articles.technicalActivityOptions ?? [];
  const toggleTechnicalActivity = (optionId: string) => {
    patchArticles({
      technicalActivityOptions: toggleIn(technicalActivities, optionId),
    });
  };

  const sections = [
    { id: "operations", label: "Операции" },
    { id: "articles", label: "Статьи" },
    { id: "wallets", label: "Кошельки" },
    { id: "dicts", label: "Справочники" },
    { id: "plan", label: "План и ОПиУ" },
  ] as const;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">ДДС</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Откуда отчёты берут операции, статьи, кошельки и плановые суммы.
            Если структура данных изменится, достаточно переназначить поля.
          </p>
        </div>
        <Button type="button" onClick={() => void save()} disabled={saving}>
          {saving ? "Сохранение…" : "Сохранить"}
        </Button>
      </div>

      {issues.length > 0 ? (
        <Alert
          variant="warning"
          title={`Проблемные ссылки (${issues.length})`}
          className="shrink-0"
        >
          <ul className="list-disc pl-5">
            {issues.map((issue) => (
              <li key={`${issue.kind}:${issue.path}:${issue.ref}`}>
                {issue.path}: {ISSUE_LABELS[issue.kind](issue.ref)}
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}

      <Tabs
        value={section}
        onValueChange={(value) => {
          if (
            value === "operations" ||
            value === "articles" ||
            value === "wallets" ||
            value === "dicts" ||
            value === "plan"
          ) {
            setSection(value);
          }
        }}
        className="min-h-0 flex-1 gap-4 overflow-hidden"
      >
        <TabsList
          className="w-full max-w-full shrink-0 justify-start overflow-x-auto"
          aria-label="Разделы ДДС"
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
          {section === "operations" ? (
            <>
              <Section
                title="Операции ДДС"
                description="Запись операции и её основные связи."
              >
                <Row label="Сущность">
                  <EntitySelect
                    entities={entities}
                    value={ops.entityId}
                    onChange={(id) => patchOps({ entityId: id })}
                  />
                </Row>
                <FieldRow
                  label="Дата"
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.date}
                  types={DATE_TYPES}
                  onChange={(r) => patchOps({ date: r })}
                />
                <FieldRow
                  label="Движение"
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.movement}
                  types={LIST_TYPES}
                  onChange={(r) =>
                    patchOps({
                      movement: r,
                      movementIncomeOption: null,
                      movementExpenseOption: null,
                    })
                  }
                />
                <Row label="= Поступление">
                  <OptionSelect
                    options={movementOptions}
                    value={ops.movementIncomeOption}
                    onChange={(v) => patchOps({ movementIncomeOption: v })}
                  />
                </Row>
                <Row label="= Выбытие">
                  <OptionSelect
                    options={movementOptions}
                    value={ops.movementExpenseOption}
                    onChange={(v) => patchOps({ movementExpenseOption: v })}
                  />
                </Row>
                <FieldRow
                  label="Статья"
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.article}
                  types={RELATION_TYPES}
                  onChange={(r) => patchOps({ article: r })}
                />
                <FieldRow
                  label="Кошелёк"
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.wallet}
                  types={RELATION_TYPES}
                  onChange={(r) => patchOps({ wallet: r })}
                />
                <FieldRow
                  label="Юрлицо"
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.legalEntity}
                  types={RELATION_TYPES}
                  onChange={(r) => patchOps({ legalEntity: r })}
                />
                <FieldRow
                  label="Проект"
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.project}
                  types={RELATION_TYPES}
                  onChange={(r) => patchOps({ project: r })}
                />
                <FieldRow
                  label="Отдел (скоуп)"
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.department ?? null}
                  types={RELATION_TYPES}
                  onChange={(r) => patchOps({ department: r })}
                />
              </Section>

              <Section title="Суммы" description="Суммы операции и ставка НДС.">
                <FieldRow
                  label="Сумма с НДС"
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.amountWithVat}
                  types={NUMBER_TYPES}
                  onChange={(r) => patchOps({ amountWithVat: r })}
                />
                <FieldRow
                  label="Сумма без НДС"
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.amountWithoutVat}
                  types={NUMBER_TYPES}
                  onChange={(r) => patchOps({ amountWithoutVat: r })}
                />
                <FieldRow
                  label="Ставка НДС (переводы)"
                  hint="Число или список ставок — платёжный календарь читает ставку из названия варианта («без НДС» = 0)."
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.vatRate ?? null}
                  types={VAT_RATE_TYPES}
                  onChange={(r) => patchOps({ vatRate: r })}
                />
                <FieldRow
                  label="Месяцы РБП (ОПиУ)"
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.rbpMonths}
                  types={NUMBER_TYPES}
                  onChange={(r) => patchOps({ rbpMonths: r })}
                />
              </Section>

              <Section
                title="Реестр"
                description="Поля, по которым реестр показывает статус, контрагента и архив."
              >
                <FieldRow
                  label="Статус (опц.)"
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.status}
                  types={LIST_TYPES}
                  onChange={(r) =>
                    patchOps({ status: r, doneStatusOptions: [] })
                  }
                />
                {ops.status && statusOptions.length > 0 ? (
                  <div className="grid gap-1.5 sm:col-span-2 xl:col-span-3">
                    <span className="text-sm font-medium text-foreground">
                      Статусы = Выполнено
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {statusOptions.map((option) => (
                        <Chip
                          key={option.id}
                          active={ops.doneStatusOptions.includes(option.id)}
                          onClick={() => toggleDoneStatus(option.id)}
                        >
                          {option.name}
                        </Chip>
                      ))}
                    </div>
                  </div>
                ) : null}
                <FieldRow
                  label="Контрагент (реестр)"
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.counterparty ?? null}
                  types={RELATION_TYPES}
                  onChange={(r) => patchOps({ counterparty: r })}
                />
                <FieldRow
                  label="Проверено (реестр)"
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.verified ?? null}
                  types={BOOLEAN_TYPES}
                  onChange={(r) => patchOps({ verified: r })}
                />
                <FieldRow
                  label="Архив (реестр)"
                  hint="Поле «Да/Нет». «Удалить» в реестре переводит операцию в архив; без этого поля удалить её оттуда нельзя."
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.archived ?? null}
                  types={BOOLEAN_TYPES}
                  onChange={(r) => patchOps({ archived: r })}
                />
                <FieldRow
                  label="Сейф (реестр)"
                  entities={entities}
                  baseEntityId={ops.entityId}
                  value={ops.safe ?? null}
                  types={RELATION_TYPES}
                  onChange={(r) => patchOps({ safe: r })}
                />
              </Section>
            </>
          ) : null}

          {section === "articles" ? (
            <Section
              title="Статьи ДДС"
              description="Справочник статей и правила, по которым отчёт раскладывает суммы."
            >
              <Row label="Сущность">
                <EntitySelect
                  entities={entities}
                  value={draft.articles.entityId}
                  onChange={(id) => patchArticles({ entityId: id })}
                />
              </Row>
              <FieldRow
                label="Название"
                entities={entities}
                baseEntityId={draft.articles.entityId}
                value={draft.articles.name}
                types={TEXT_TYPES}
                onChange={(r) => patchArticles({ name: r })}
              />
              <FieldRow
                label="Родитель"
                entities={entities}
                baseEntityId={draft.articles.entityId}
                value={draft.articles.parent}
                types={RELATION_TYPES}
                onChange={(r) => patchArticles({ parent: r })}
              />
              <FieldRow
                label="Движение (тип статьи)"
                entities={entities}
                baseEntityId={draft.articles.entityId}
                value={draft.articles.movement}
                types={LIST_TYPES}
                onChange={(r) => patchArticles({ movement: r })}
              />
              <FieldRow
                label="Часть кошелька"
                entities={entities}
                baseEntityId={draft.articles.entityId}
                value={draft.articles.walletPart ?? null}
                types={LIST_TYPES}
                onChange={(r) =>
                  patchArticles({
                    walletPart: r,
                    walletPartOptions: blankDdsWalletPartOptions(),
                  })
                }
              />
              {draft.articles.walletPart && walletPartOptions.length > 0 ? (
                <div className="grid gap-3 sm:col-span-2 xl:col-span-3">
                  <span className="text-sm text-muted-foreground">
                    Варианты части кошелька — непривязанные варианты считаются
                    р/с; статья без своего варианта наследует родителя
                  </span>
                  {WALLET_PARTS.map((part) => (
                    <div key={part} className="grid gap-1.5">
                      <span className="text-sm font-medium text-foreground">
                        {WALLET_PART_LABELS[part]}
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {walletPartOptions.map((option) => (
                          <Chip
                            key={option.id}
                            active={partOptions[part].includes(option.id)}
                            onClick={() =>
                              toggleWalletPartOption(part, option.id)
                            }
                          >
                            {option.name}
                          </Chip>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
              <FieldRow
                label="Вид деятельности"
                entities={entities}
                baseEntityId={draft.articles.entityId}
                value={draft.articles.activity ?? null}
                types={LIST_TYPES}
                onChange={(r) =>
                  patchArticles({ activity: r, technicalActivityOptions: [] })
                }
              />
              <FieldRow
                label="Сортировка"
                entities={entities}
                baseEntityId={draft.articles.entityId}
                value={draft.articles.sort ?? null}
                types={NUMBER_TYPES}
                onChange={(r) => patchArticles({ sort: r })}
              />
              {draft.articles.activity && activityOptions.length > 0 ? (
                <div className="grid gap-1.5 sm:col-span-2 xl:col-span-3">
                  <span className="text-sm text-muted-foreground">
                    Технические виды деятельности — отчёт ДДС их не показывает
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {activityOptions.map((option) => (
                      <Chip
                        key={option.id}
                        active={technicalActivities.includes(option.id)}
                        onClick={() => toggleTechnicalActivity(option.id)}
                      >
                        {option.name}
                      </Chip>
                    ))}
                  </div>
                </div>
              ) : null}
              <ArticleKindsEditor
                kinds={articleKinds}
                rootArticles={
                  rootArticlesValue.status === "ready"
                    ? rootArticlesValue.value
                    : []
                }
                loading={
                  !!draft.articles.entityId &&
                  rootArticlesValue.status !== "ready"
                }
                hasEntity={!!draft.articles.entityId}
                onToggle={toggleArticleKind}
              />
              <IncomeToExpenseEditor
                articles={
                  allArticlesValue.status === "ready"
                    ? allArticlesValue.value
                    : []
                }
                selected={incomeToExpenseIds}
                loading={
                  !!draft.articles.entityId &&
                  allArticlesValue.status !== "ready"
                }
                hasEntity={!!draft.articles.entityId}
                onToggle={toggleIncomeToExpense}
              />
            </Section>
          ) : null}

          {section === "wallets" ? (
            <>
              <Section
                title="Кошельки"
                description="Счета и кассы, остатки и лимиты."
              >
                <Row label="Сущность">
                  <EntitySelect
                    entities={entities}
                    value={draft.wallets.entityId}
                    onChange={(id) => patchWallets({ entityId: id })}
                  />
                </Row>
                <FieldRow
                  label="Название"
                  entities={entities}
                  baseEntityId={draft.wallets.entityId}
                  value={draft.wallets.name}
                  types={TEXT_TYPES}
                  onChange={(r) => patchWallets({ name: r })}
                />
                <FieldRow
                  label="Юрлицо"
                  entities={entities}
                  baseEntityId={draft.wallets.entityId}
                  value={draft.wallets.legalEntity}
                  types={RELATION_TYPES}
                  onChange={(r) => patchWallets({ legalEntity: r })}
                />
                <FieldRow
                  label="Отдел (скоуп)"
                  entities={entities}
                  baseEntityId={draft.wallets.entityId}
                  value={draft.wallets.department ?? null}
                  types={RELATION_TYPES}
                  onChange={(r) => patchWallets({ department: r })}
                />
                <FieldRow
                  label="Уровень ДДС"
                  hint="1, 2 или 3 в записи кошелька, пусто — без уровня. Кошелёк виден и доступен уровням не ниже его собственного."
                  entities={entities}
                  baseEntityId={draft.wallets.entityId}
                  value={draft.wallets.level ?? null}
                  types={DDS_LEVEL_TYPES}
                  onChange={(r) => patchWallets({ level: r })}
                />
                <FieldRow
                  label="Начальный остаток · Р/с"
                  entities={entities}
                  baseEntityId={draft.wallets.entityId}
                  value={draft.wallets.startingBalance}
                  types={NUMBER_TYPES}
                  onChange={(r) => patchWallets({ startingBalance: r })}
                />
                {WALLET_PARTS.filter((part) => part !== "main").map((part) => (
                  <FieldRow
                    key={part}
                    label={`Начальный остаток · ${WALLET_PART_LABELS[part]}`}
                    entities={entities}
                    baseEntityId={draft.wallets.entityId}
                    value={draft.wallets.startingBalances?.[part] ?? null}
                    types={NUMBER_TYPES}
                    onChange={(r) =>
                      patchWallets({
                        startingBalances: {
                          ...draft.wallets.startingBalances,
                          [part]: r,
                        },
                      })
                    }
                  />
                ))}
                <FieldRow
                  label="Лимит овердрафта"
                  entities={entities}
                  baseEntityId={draft.wallets.entityId}
                  value={draft.wallets.overdraftLimit}
                  types={NUMBER_TYPES}
                  onChange={(r) => patchWallets({ overdraftLimit: r })}
                />
                <FieldRow
                  label="Лимит факторинга"
                  entities={entities}
                  baseEntityId={draft.wallets.entityId}
                  value={draft.wallets.factoringLimit}
                  types={NUMBER_TYPES}
                  onChange={(r) => patchWallets({ factoringLimit: r })}
                />
              </Section>

              <Section
                title="Сейфы"
                description="Сейфы кошельков и кто их видит."
              >
                <Row label="Сущность">
                  <EntitySelect
                    entities={entities}
                    value={safes.entityId}
                    onChange={(id) => patchSafes({ entityId: id })}
                  />
                </Row>
                <FieldRow
                  label="Название"
                  entities={entities}
                  baseEntityId={safes.entityId}
                  value={safes.name}
                  types={TEXT_TYPES}
                  onChange={(r) => patchSafes({ name: r })}
                />
                <FieldRow
                  label="Кошелёк"
                  entities={entities}
                  baseEntityId={safes.entityId}
                  value={safes.wallet}
                  types={RELATION_TYPES}
                  onChange={(r) => patchSafes({ wallet: r })}
                />
                <FieldRow
                  label="Начальный остаток"
                  entities={entities}
                  baseEntityId={safes.entityId}
                  value={safes.startingBalance}
                  types={NUMBER_TYPES}
                  onChange={(r) => patchSafes({ startingBalance: r })}
                />
                <div className="grid gap-1.5 sm:col-span-2 xl:col-span-3">
                  <span className="text-sm font-medium text-foreground">
                    Сейфы видят уровни ДДС
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {DDS_LEVELS.map((level) => (
                      <Chip
                        key={level}
                        active={safeLevels.includes(level)}
                        onClick={() =>
                          patchSafes({
                            visibleLevels: toggleIn(safeLevels, level),
                          })
                        }
                      >
                        {DDS_LEVEL_LABELS[level]}
                      </Chip>
                    ))}
                  </div>
                  <span className="text-sm text-muted-foreground">
                    Колонка «Сейф», фильтр и разбивка остатков по сейфам. Пока
                    ничего не выбрано, роли с уровнем сейфов не видят; роль без
                    уровня видит как уровень 1. Уровень без сейфов всё равно
                    указывает сейф при вводе операции.
                  </span>
                </div>
              </Section>
            </>
          ) : null}

          {section === "dicts" ? (
            <>
              <Section title="Юрлица">
                <Row label="Сущность">
                  <EntitySelect
                    entities={entities}
                    value={draft.legalEntities.entityId}
                    onChange={(id) =>
                      setDraft({
                        ...draft,
                        legalEntities: { ...draft.legalEntities, entityId: id },
                      })
                    }
                  />
                </Row>
                <FieldRow
                  label="Название"
                  entities={entities}
                  baseEntityId={draft.legalEntities.entityId}
                  value={draft.legalEntities.name}
                  types={TEXT_TYPES}
                  onChange={(r) =>
                    setDraft({
                      ...draft,
                      legalEntities: { ...draft.legalEntities, name: r },
                    })
                  }
                />
              </Section>

              <Section title="Проекты">
                <Row label="Сущность">
                  <EntitySelect
                    entities={entities}
                    value={draft.projects.entityId}
                    onChange={(id) =>
                      setDraft({
                        ...draft,
                        projects: { ...draft.projects, entityId: id },
                      })
                    }
                  />
                </Row>
                <FieldRow
                  label="Название"
                  entities={entities}
                  baseEntityId={draft.projects.entityId}
                  value={draft.projects.name}
                  types={TEXT_TYPES}
                  onChange={(r) =>
                    setDraft({
                      ...draft,
                      projects: { ...draft.projects, name: r },
                    })
                  }
                />
              </Section>

              <Section
                title="Доступ · «свой отдел»"
                description="Связь пользователя с отделом для ролей со скоупом «свой отдел»."
              >
                <Row label="Справочник отделов">
                  <EntitySelect
                    entities={entities}
                    value={access.deptEntityId}
                    onChange={(id) => patchAccess({ deptEntityId: id })}
                  />
                </Row>
                <FieldRow
                  label="Отдел пользователя"
                  entities={entities}
                  baseEntityId={SYSTEM_USERS_ENTITY_ID}
                  value={access.userDepartment}
                  types={RELATION_TYPES}
                  onChange={(r) => patchAccess({ userDepartment: r })}
                />
                <div className="text-sm text-muted-foreground sm:col-span-2 xl:col-span-3">
                  Используется ролями со скоупом «свой отдел»: запись видна,
                  если её поле «Отдел» пересекается с отделом пользователя.
                  Нужно замапить «Отдел (скоуп)» в соответствующих блоках.
                </div>
              </Section>
            </>
          ) : null}

          {section === "plan" ? (
            <>
              <Section title="Акты (ОПиУ)">
                <Row label="Сущность">
                  <EntitySelect
                    entities={entities}
                    value={draft.acts.entityId}
                    onChange={(id) =>
                      setDraft({
                        ...draft,
                        acts: { ...draft.acts, entityId: id },
                      })
                    }
                  />
                </Row>
                <FieldRow
                  label="Дата акта"
                  entities={entities}
                  baseEntityId={draft.acts.entityId}
                  value={draft.acts.date}
                  types={DATE_TYPES}
                  onChange={(r) =>
                    setDraft({ ...draft, acts: { ...draft.acts, date: r } })
                  }
                />
                <FieldRow
                  label="Сумма без НДС"
                  entities={entities}
                  baseEntityId={draft.acts.entityId}
                  value={draft.acts.amountWithoutVat}
                  types={NUMBER_TYPES}
                  onChange={(r) =>
                    setDraft({
                      ...draft,
                      acts: { ...draft.acts, amountWithoutVat: r },
                    })
                  }
                />
                <FieldRow
                  label="Сумма с НДС"
                  entities={entities}
                  baseEntityId={draft.acts.entityId}
                  value={draft.acts.amountWithVat}
                  types={NUMBER_TYPES}
                  onChange={(r) =>
                    setDraft({
                      ...draft,
                      acts: { ...draft.acts, amountWithVat: r },
                    })
                  }
                />
                <FieldRow
                  label="НДС"
                  entities={entities}
                  baseEntityId={draft.acts.entityId}
                  value={draft.acts.vat}
                  types={NUMBER_TYPES}
                  onChange={(r) =>
                    setDraft({ ...draft, acts: { ...draft.acts, vat: r } })
                  }
                />
                <FieldRow
                  label="Юрлицо"
                  entities={entities}
                  baseEntityId={draft.acts.entityId}
                  value={draft.acts.legalEntity}
                  types={RELATION_TYPES}
                  onChange={(r) =>
                    setDraft({
                      ...draft,
                      acts: { ...draft.acts, legalEntity: r },
                    })
                  }
                />
                <FieldRow
                  label="Отдел (скоуп)"
                  entities={entities}
                  baseEntityId={draft.acts.entityId}
                  value={draft.acts.department ?? null}
                  types={RELATION_TYPES}
                  onChange={(r) =>
                    setDraft({
                      ...draft,
                      acts: { ...draft.acts, department: r },
                    })
                  }
                />
              </Section>

              <PlannedSection
                title="Плановые поступления"
                entities={entities}
                config={draft.plannedReceipts}
                onChange={(next) =>
                  setDraft({ ...draft, plannedReceipts: next })
                }
              />
              <PlannedSection
                title="Плановые выбытия"
                entities={entities}
                config={draft.plannedOutflows}
                onChange={(next) =>
                  setDraft({ ...draft, plannedOutflows: next })
                }
              />
            </>
          ) : null}
        </div>
      </Tabs>
    </div>
  );
}

function PlannedSection({
  title,
  entities,
  config,
  onChange,
}: {
  title: string;
  entities: readonly Entity[];
  config: DdsSettings["plannedReceipts"];
  onChange: (next: DdsSettings["plannedReceipts"]) => void;
}) {
  const base = config.entityId;
  const patch = (p: Partial<DdsSettings["plannedReceipts"]>) =>
    onChange({ ...config, ...p });
  return (
    <Section title={title}>
      <Row label="Сущность">
        <EntitySelect
          entities={entities}
          value={config.entityId}
          onChange={(id) => patch({ entityId: id })}
        />
      </Row>
      <FieldRow
        label="Дата"
        entities={entities}
        baseEntityId={base}
        value={config.date}
        types={DATE_TYPES}
        onChange={(r) => patch({ date: r })}
      />
      <FieldRow
        label="Сумма"
        entities={entities}
        baseEntityId={base}
        value={config.amount}
        types={NUMBER_TYPES}
        onChange={(r) => patch({ amount: r })}
      />
      <FieldRow
        label="Остаток"
        entities={entities}
        baseEntityId={base}
        value={config.remaining}
        types={NUMBER_TYPES}
        onChange={(r) => patch({ remaining: r })}
      />
      <FieldRow
        label="Кошелёк"
        entities={entities}
        baseEntityId={base}
        value={config.wallet}
        types={RELATION_TYPES}
        onChange={(r) => patch({ wallet: r })}
      />
      <FieldRow
        label="Юрлицо"
        entities={entities}
        baseEntityId={base}
        value={config.legalEntity}
        types={RELATION_TYPES}
        onChange={(r) => patch({ legalEntity: r })}
      />
      <FieldRow
        label="Статья"
        entities={entities}
        baseEntityId={base}
        value={config.article}
        types={RELATION_TYPES}
        onChange={(r) => patch({ article: r })}
      />
      <FieldRow
        label="Проект"
        entities={entities}
        baseEntityId={base}
        value={config.project}
        types={RELATION_TYPES}
        onChange={(r) => patch({ project: r })}
      />
      <FieldRow
        label="Отдел (скоуп)"
        entities={entities}
        baseEntityId={base}
        value={config.department ?? null}
        types={RELATION_TYPES}
        onChange={(r) => patch({ department: r })}
      />
    </Section>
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
    <section className="rounded-xl border border-border bg-card p-4">
      <h3 className="text-sm font-semibold">{title}</h3>
      {description ? (
        <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      ) : null}
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {children}
      </div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  // Plain <div>, NOT <label>: a <label> around a base-ui Select re-triggers the
  // first control when an item is clicked, cancelling the selection.
  return (
    <div className="grid min-w-0 gap-1.5">
      <span className="text-sm font-medium text-foreground">{label}</span>
      {children}
    </div>
  );
}

function FieldRow({
  label,
  hint,
  entities,
  baseEntityId,
  value,
  types,
  onChange,
}: {
  label: string;
  /** A line under the picker: what the slot is for. */
  hint?: string;
  entities: readonly Entity[];
  baseEntityId: string | null;
  value: DdsFieldRef;
  types: EntityFieldType[];
  onChange: (ref: DdsFieldRef) => void;
}) {
  return (
    <Row label={label}>
      <FieldPathPicker
        entities={entities}
        baseEntityId={baseEntityId}
        path={ddsRefPath(value)}
        types={types}
        onChange={(path) => onChange(makeDdsRef(path))}
      />
      {hint ? (
        <span className="text-xs text-muted-foreground">{hint}</span>
      ) : null}
    </Row>
  );
}

/* ------------------------------------------------------------------ pickers */

/** Group header: entity name + the entities its relations point to, so clones
 *  with the same name are told apart. */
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

/** Entities along a field path. `chain[i]` owns `path[i]`; `chain[length]` is
 *  the entity reached after the last pick (for further drilling) or null. */
function pathEntities(
  entities: readonly Entity[],
  baseEntityId: string | null,
  path: string[],
): (Entity | null)[] {
  const chain: (Entity | null)[] = [];
  let current = baseEntityId
    ? (entities.find((e) => e.id === baseEntityId) ?? null)
    : null;
  chain.push(current);
  for (const fieldId of path) {
    const field = current?.fields.find((f) => f.id === fieldId) ?? null;
    const target = field ? getEntityRelationTargetId(field) : null;
    current = target ? (entities.find((e) => e.id === target) ?? null) : null;
    chain.push(current);
  }
  return chain;
}

/** The leaf field a (possibly multi-hop) path points at, if resolvable. */
function resolveLeafField(
  entities: readonly Entity[],
  baseEntityId: string | null,
  path: string[],
): EntityField | null {
  if (!baseEntityId || path.length === 0) return null;
  const chain = pathEntities(entities, baseEntityId, path);
  const owner = chain[path.length - 1];
  return owner?.fields.find((f) => f.id === path[path.length - 1]) ?? null;
}

/** Picks one field on `restrictEntityId`; fields matching `types` come first,
 *  the rest are greyed (still selectable, for non-standard setups). */
function FieldRefPicker({
  entity,
  value,
  onChange,
  types,
  placeholder = "Не выбрано",
}: {
  entity: Entity | null;
  value: string | null;
  onChange: (fieldId: string | null) => void;
  types: EntityFieldType[];
  placeholder?: string;
}) {
  const selected =
    (value ? entity?.fields.find((f) => f.id === value)?.name : null) ??
    placeholder;
  const matches = (type: EntityFieldType) =>
    types.length === 0 || types.includes(type);
  const sorted = entity
    ? [...entity.fields].sort(
        (a, b) => Number(!matches(a.type)) - Number(!matches(b.type)),
      )
    : [];
  return (
    <Select
      value={value ?? NONE}
      onValueChange={(v) => onChange(v === NONE ? null : v)}
      disabled={!entity}
    >
      <SelectTrigger className="h-9 w-full text-sm">
        <SelectValue placeholder={placeholder}>{selected}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{placeholder}</SelectItem>
        <SelectGroup>
          {sorted.map((field) => (
            <SelectItem
              key={field.id}
              value={field.id}
              className={cn(!matches(field.type) && "text-muted-foreground/50")}
            >
              {field.name}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

/**
 * Picks a field PATH one hop at a time. The first select lists the base
 * entity's fields; choosing a relation reveals a further select scoped to its
 * target entity, so a field on a nested entity can be reached («… → через
 * связь»). The leaf greys by the slot's `types`; intermediate hops grey to
 * relations.
 */
function FieldPathPicker({
  entities,
  baseEntityId,
  path,
  onChange,
  types,
}: {
  entities: readonly Entity[];
  baseEntityId: string | null;
  path: string[];
  onChange: (path: string[]) => void;
  types: EntityFieldType[];
}) {
  const chain = pathEntities(entities, baseEntityId, path);
  const trailing = chain[path.length]; // drill target, or base when path empty
  return (
    <div className="flex flex-col gap-1">
      {path.map((fieldId, index) => {
        const owner = chain[index];
        if (!owner) return null;
        const isLeaf = index === path.length - 1;
        return (
          <FieldRefPicker
            key={index}
            entity={owner}
            value={fieldId}
            types={isLeaf ? types : RELATION_TYPES}
            onChange={(id) =>
              onChange(
                id ? [...path.slice(0, index), id] : path.slice(0, index),
              )
            }
          />
        );
      })}
      {trailing || (!baseEntityId && path.length === 0) ? (
        <FieldRefPicker
          entity={trailing}
          value={null}
          types={types}
          placeholder={path.length === 0 ? "Не выбрано" : "↳ через связь…"}
          onChange={(id) => id && onChange([...path, id])}
        />
      ) : null}
    </div>
  );
}

function EntitySelect({
  entities,
  value,
  onChange,
}: {
  entities: readonly Entity[];
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const selected = value
    ? (entities.find((e) => e.id === value)?.name ?? "Не выбрано")
    : "Не выбрано";
  return (
    <Select
      value={value ?? NONE}
      onValueChange={(v) => onChange(v === NONE ? null : v)}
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

/** Toggle-chip editor for the «Поступление → в расход» slot: the article
 *  records whose «Поступление» operations the report counts as an expense
 *  correction (a negative amount in «Расходы», reducing the expense total).
 *  Any article record — the slot matches the operation's own article, no
 *  kind inheritance. */
function IncomeToExpenseEditor({
  articles,
  selected,
  loading,
  hasEntity,
  onToggle,
}: {
  articles: Array<{ id: string; label: string }>;
  selected: readonly string[];
  loading: boolean;
  hasEntity: boolean;
  onToggle: (id: string) => void;
}) {
  if (!hasEntity) return null;
  return (
    <div className="grid gap-2 sm:col-span-2 xl:col-span-3">
      <span className="text-sm text-muted-foreground">
        Поступление → в расход — статьи, чьи операции «Поступление» уменьшают
        расход вместо прихода
      </span>
      {loading ? (
        <span className="text-sm text-muted-foreground">Загрузка статей…</span>
      ) : articles.length === 0 ? (
        <span className="text-sm text-muted-foreground">
          Нет статей — проверьте поле «Название».
        </span>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {articles.map((article) => (
            <Chip
              key={article.id}
              active={selected.includes(article.id)}
              onClick={() => onToggle(article.id)}
            >
              {article.label}
            </Chip>
          ))}
        </div>
      )}
    </div>
  );
}

/** Toggle-chip editor mapping root article records to the built-in kinds.
 *  Children inherit their root's kind on the client; the RPC only stores the
 *  direct (root) membership. One chip grid per kind. */
function ArticleKindsEditor({
  kinds,
  rootArticles,
  loading,
  hasEntity,
  onToggle,
}: {
  kinds: DdsArticleKinds;
  rootArticles: Array<{ id: string; label: string }>;
  loading: boolean;
  hasEntity: boolean;
  onToggle: (kind: keyof DdsArticleKinds, id: string) => void;
}) {
  if (!hasEntity) return null;
  return (
    <div className="grid gap-3 sm:col-span-2 xl:col-span-3">
      <span className="text-sm text-muted-foreground">
        Виды статей — выберите корневые статьи (потомки наследуют вид)
      </span>
      {loading ? (
        <span className="text-sm text-muted-foreground">Загрузка статей…</span>
      ) : rootArticles.length === 0 ? (
        <span className="text-sm text-muted-foreground">
          Нет корневых статей — проверьте поля «Название» и «Родитель».
        </span>
      ) : (
        DDS_ARTICLE_KIND_KEYS.map((key) => (
          <div key={key} className="grid gap-1.5">
            <span className="text-sm font-medium text-foreground">
              {KIND_LABELS[key]}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {rootArticles.map((article) => (
                <Chip
                  key={article.id}
                  active={kinds[key].includes(article.id)}
                  onClick={() => onToggle(key, article.id)}
                >
                  {article.label}
                </Chip>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

function OptionSelect({
  options,
  value,
  onChange,
}: {
  options: ReadonlyArray<{ id: string; name: string }>;
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const selected =
    (value ? options.find((o) => o.id === value)?.name : null) ?? "Не выбрано";
  return (
    <Select
      value={value ?? NONE}
      onValueChange={(v) => onChange(v === NONE ? null : v)}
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
