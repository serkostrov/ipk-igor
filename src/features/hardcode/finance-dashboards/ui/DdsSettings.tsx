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
import {
  fetchEntityRecordsForEntity,
  getEntityRelationTargetId,
  resolveEntityListFieldOptions,
  SYSTEM_USERS_ENTITY_ID,
  useEntityConfig,
  type Entity,
  type EntityField,
  type EntityFieldType,
} from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  blankDdsSettings,
  ddsRefPath,
  ddsArticleKinds,
  DDS_ARTICLE_KIND_KEYS,
  findStaleDdsFieldRefs,
  makeDdsRef,
  type DdsAccessConfig,
  type DdsArticleKinds,
  type DdsFieldRef,
  type DdsSettings,
} from "../model/dds-settings";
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
const NUMBER_TYPES: EntityFieldType[] = [
  "number",
  "numberSum",
  "formula",
  "rollup",
  "timeHours",
  "relatedTimeHours",
  "automationTimeHours",
];

const KIND_LABELS: Record<keyof DdsArticleKinds, string> = {
  clients: "Клиенты",
  vat: "НДС",
  depositInterest: "Проценты по депозиту",
  returnsAndSales: "Возвраты и продажа ОС",
  internalTransfer: "Перевод между счетами",
};

export function DdsSettings({ leading }: { leading?: ReactNode }) {
  const { entities } = useEntityConfig();
  const [draft, setDraft] = useState<DdsSettings | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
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
        kind: "field" as const,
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
    return <div className="text-sm text-muted-foreground">Загрузка…</div>;
  }

  const ops = draft.operations;
  const patchOps = (patch: Partial<DdsSettings["operations"]>) =>
    setDraft({ ...draft, operations: { ...draft.operations, ...patch } });
  const patchArticles = (patch: Partial<DdsSettings["articles"]>) =>
    setDraft({ ...draft, articles: { ...draft.articles, ...patch } });
  const articleKinds = ddsArticleKinds(draft.articles);
  const toggleArticleKind = (kind: keyof DdsArticleKinds, id: string) => {
    const current = articleKinds[kind];
    const next = current.includes(id)
      ? current.filter((x) => x !== id)
      : [...current, id];
    patchArticles({ kinds: { ...articleKinds, [kind]: next } });
  };
  const patchWallets = (patch: Partial<DdsSettings["wallets"]>) =>
    setDraft({ ...draft, wallets: { ...draft.wallets, ...patch } });
  const access: DdsAccessConfig = draft.access ?? {
    deptEntityId: null,
    userDepartment: null,
  };
  const patchAccess = (patch: Partial<DdsAccessConfig>) =>
    setDraft({ ...draft, access: { ...access, ...patch } });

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
    const current = ops.doneStatusOptions;
    patchOps({
      doneStatusOptions: current.includes(optionId)
        ? current.filter((id) => id !== optionId)
        : [...current, optionId],
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5">
      <div className="sticky top-0 z-20 -mx-1 flex min-h-9 items-center bg-background px-1 pb-3">
        <div className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {leading}
        </div>
        <div className="flex shrink-0 items-center gap-2 pl-2">
          <Button type="button" onClick={() => void save()} disabled={saving}>
            Сохранить
          </Button>
        </div>
      </div>

      {issues.length > 0 ? (
        <Alert variant="warning" title={`Устаревшие ссылки (${issues.length})`}>
          <ul className="list-disc pl-5">
            {issues.map((issue) => (
              <li key={`${issue.kind}:${issue.path}`}>
                {issue.path}:{" "}
                {issue.kind === "entity"
                  ? `сущность «${issue.ref}» не найдена`
                  : issue.kind === "record"
                    ? `запись «${issue.ref}» удалена`
                    : `поле «${issue.ref}» удалено`}
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}

      <Section title="Операции ДДС">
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
          label="Статус (опц.)"
          entities={entities}
          baseEntityId={ops.entityId}
          value={ops.status}
          types={LIST_TYPES}
          onChange={(r) => patchOps({ status: r, doneStatusOptions: [] })}
        />
        {ops.status && statusOptions.length > 0 ? (
          <div className="grid gap-1 sm:col-span-2 xl:col-span-3">
            <span className="text-[11px] text-muted-foreground">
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
          label="Месяцы РБП (ОПиУ)"
          entities={entities}
          baseEntityId={ops.entityId}
          value={ops.rbpMonths}
          types={NUMBER_TYPES}
          onChange={(r) => patchOps({ rbpMonths: r })}
        />
      </Section>

      <Section title="Статьи ДДС">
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
        <ArticleKindsEditor
          kinds={articleKinds}
          rootArticles={
            rootArticlesValue.status === "ready" ? rootArticlesValue.value : []
          }
          loading={
            !!draft.articles.entityId && rootArticlesValue.status !== "ready"
          }
          hasEntity={!!draft.articles.entityId}
          onToggle={toggleArticleKind}
        />
      </Section>

      <Section title="Кошельки">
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
          label="Начальный остаток"
          entities={entities}
          baseEntityId={draft.wallets.entityId}
          value={draft.wallets.startingBalance}
          types={NUMBER_TYPES}
          onChange={(r) => patchWallets({ startingBalance: r })}
        />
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
            setDraft({ ...draft, projects: { ...draft.projects, name: r } })
          }
        />
      </Section>

      <Section title="Доступ · «свой отдел»">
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
        <div className="text-[11px] text-muted-foreground sm:col-span-2 xl:col-span-3">
          Используется ролями со скоупом «свой отдел»: запись видна, если её
          поле «Отдел» пересекается с отделом пользователя. Нужно замапить
          «Отдел (скоуп)» в соответствующих блоках выше.
        </div>
      </Section>

      <Section title="Акты (ОПиУ)">
        <Row label="Сущность">
          <EntitySelect
            entities={entities}
            value={draft.acts.entityId}
            onChange={(id) =>
              setDraft({ ...draft, acts: { ...draft.acts, entityId: id } })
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
            setDraft({ ...draft, acts: { ...draft.acts, amountWithoutVat: r } })
          }
        />
        <FieldRow
          label="Сумма с НДС"
          entities={entities}
          baseEntityId={draft.acts.entityId}
          value={draft.acts.amountWithVat}
          types={NUMBER_TYPES}
          onChange={(r) =>
            setDraft({ ...draft, acts: { ...draft.acts, amountWithVat: r } })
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
            setDraft({ ...draft, acts: { ...draft.acts, legalEntity: r } })
          }
        />
        <FieldRow
          label="Отдел (скоуп)"
          entities={entities}
          baseEntityId={draft.acts.entityId}
          value={draft.acts.department ?? null}
          types={RELATION_TYPES}
          onChange={(r) =>
            setDraft({ ...draft, acts: { ...draft.acts, department: r } })
          }
        />
      </Section>

      <PlannedSection
        title="Плановые поступления"
        entities={entities}
        config={draft.plannedReceipts}
        onChange={(next) => setDraft({ ...draft, plannedReceipts: next })}
      />
      <PlannedSection
        title="Плановые выбытия"
        entities={entities}
        config={draft.plannedOutflows}
        onChange={(next) => setDraft({ ...draft, plannedOutflows: next })}
      />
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

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-border p-4">
      <h3 className="mb-3 text-sm font-semibold">{title}</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {children}
      </div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  // Plain <div>, NOT <label>: a <label> around a base-ui Select re-triggers the
  // first control when an item is clicked, cancelling the selection.
  return (
    <div className="grid gap-1">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function FieldRow({
  label,
  entities,
  baseEntityId,
  value,
  types,
  onChange,
}: {
  label: string;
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
      <SelectTrigger className="h-8 text-xs">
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
      {trailing && (
        <FieldRefPicker
          entity={trailing}
          value={null}
          types={types}
          placeholder={path.length === 0 ? "Не выбрано" : "↳ через связь…"}
          onChange={(id) => id && onChange([...path, id])}
        />
      )}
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
      <SelectTrigger className="h-8 text-xs">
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
    <div className="grid gap-2 sm:col-span-2 xl:col-span-3">
      <span className="text-[11px] text-muted-foreground">
        Виды статей — выберите корневые статьи (потомки наследуют вид)
      </span>
      {loading ? (
        <span className="text-[11px] text-muted-foreground">
          Загрузка статей…
        </span>
      ) : rootArticles.length === 0 ? (
        <span className="text-[11px] text-muted-foreground">
          Нет корневых статей — проверьте поля «Название» и «Родитель».
        </span>
      ) : (
        DDS_ARTICLE_KIND_KEYS.map((key) => (
          <div key={key} className="grid gap-1">
            <span className="text-[11px] font-medium">{KIND_LABELS[key]}</span>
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
      <SelectTrigger className="h-8 text-xs">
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
