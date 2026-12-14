import { useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpDown,
  Check,
  Copy,
  Download,
  FileJson,
  Info,
  Search,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { useRoles } from "@/entities/access";
import {
  applyEntitiesImportPlan,
  exportEntitiesBundle,
  getEntityDisplayName,
  isEntityInternal,
  isSystemEntity,
  parseEntitiesBundle,
  planEntitiesImport,
  useEntityConfig,
  type EntityExportBundle,
  type EntityImportDiffKind,
  type EntityImportSyncMode,
} from "@/entities/entity";
import { todayIsoDate } from "@/shared/lib/business-days";
import { cn } from "@/shared/lib/cn";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Chip } from "@/shared/ui/chip";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { Textarea } from "@/shared/ui/textarea";

type EntityImportExportDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentEntityId: string | null;
  hasUnsavedDraft: boolean;
  onImported: (firstEntityId: string | null) => void;
};

const DIFF_BADGE_STYLE: Record<
  EntityImportDiffKind | "error",
  { label: string; className: string }
> = {
  create: {
    label: "Новая",
    className:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  update: {
    label: "Обновление",
    className:
      "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300",
  },
  unchanged: {
    label: "Без изменений",
    className: "border-border bg-muted text-muted-foreground",
  },
  error: {
    label: "Ошибка ссылок",
    className: "border-destructive/40 bg-destructive/10 text-destructive",
  },
};

function slugifyFilenamePart(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-zа-яё0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function downloadJsonFile(filename: string, content: string) {
  const blob = new Blob([content], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function EntityImportExportDialog({
  open,
  onOpenChange,
  currentEntityId,
  hasUnsavedDraft,
  onImported,
}: EntityImportExportDialogProps) {
  const { entities } = useEntityConfig();
  const roles = useRoles();

  const [prevOpen, setPrevOpen] = useState(open);
  const [tab, setTab] = useState<"export" | "import">("export");

  // --- Export state ---
  const [exportSearch, setExportSearch] = useState("");
  const [selectedExportIds, setSelectedExportIds] = useState<string[]>(() =>
    currentEntityId ? [currentEntityId] : [],
  );
  const [copiedJson, setCopiedJson] = useState(false);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setSelectedExportIds(currentEntityId ? [currentEntityId] : []);
      setCopiedJson(false);
    }
  }

  // --- Import state ---
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [rawImportText, setRawImportText] = useState("");
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsedBundle, setParsedBundle] = useState<EntityExportBundle | null>(
    null,
  );
  const [selectedImportIds, setSelectedImportIds] = useState<string[]>([]);
  const [syncMode, setSyncMode] = useState<EntityImportSyncMode>("merge");
  const [importing, setImporting] = useState(false);

  const sortedEntities = useMemo(() => {
    return entities
      .slice()
      .sort(
        (a, b) =>
          Number(b.id === currentEntityId) - Number(a.id === currentEntityId) ||
          Number(isEntityInternal(a)) - Number(isEntityInternal(b)) ||
          getEntityDisplayName(a).localeCompare(getEntityDisplayName(b), "ru"),
      );
  }, [entities, currentEntityId]);

  const filteredExportEntities = useMemo(() => {
    const q = exportSearch.trim().toLowerCase();
    if (!q) return sortedEntities;
    return sortedEntities.filter((entity) => {
      const name = getEntityDisplayName(entity).toLowerCase();
      const plural = entity.namePlural.toLowerCase();
      return name.includes(q) || plural.includes(q);
    });
  }, [sortedEntities, exportSearch]);

  const validSelectedExportIds = useMemo(() => {
    const existing = new Set(entities.map((e) => e.id));
    return selectedExportIds.filter((id) => existing.has(id));
  }, [selectedExportIds, entities]);

  const exportSummary = useMemo(() => {
    let fields = 0;
    let tabs = 0;
    const selectedSet = new Set(validSelectedExportIds);
    for (const ent of entities) {
      if (!selectedSet.has(ent.id)) continue;
      fields += ent.fields.length;
      tabs += ent.tabs.length;
    }
    return { entities: validSelectedExportIds.length, fields, tabs };
  }, [validSelectedExportIds, entities]);

  const importPlan = useMemo(() => {
    if (!parsedBundle) return null;
    return planEntitiesImport({
      bundle: parsedBundle,
      existingEntities: entities,
      roles,
      syncMode,
      includedSourceEntityIds: new Set(selectedImportIds),
    });
  }, [parsedBundle, entities, roles, syncMode, selectedImportIds]);

  function handleOpenChange(nextOpen: boolean) {
    if (importing) return;
    onOpenChange(nextOpen);
  }

  function toggleExportEntity(id: string) {
    setSelectedExportIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function buildExportJson(): { filename: string; json: string } | null {
    if (validSelectedExportIds.length === 0) return null;
    const bundle = exportEntitiesBundle({
      entities,
      entityIds: validSelectedExportIds,
      roles,
    });
    const date = todayIsoDate();
    const singleSlug =
      bundle.entities.length === 1
        ? slugifyFilenamePart(
            bundle.entities[0]!.name || bundle.entities[0]!.namePlural,
          )
        : "";
    const filename =
      bundle.entities.length === 1
        ? singleSlug
          ? `entity-${singleSlug}-${date}.json`
          : `entity-${date}.json`
        : `entities-${bundle.entities.length}-${date}.json`;
    return { filename, json: JSON.stringify(bundle, null, 2) };
  }

  function handleDownloadExport() {
    const payload = buildExportJson();
    if (!payload) return;
    downloadJsonFile(payload.filename, payload.json);
    toast.success(`Экспортировано сущностей: ${exportSummary.entities}`);
  }

  async function handleCopyExport() {
    const payload = buildExportJson();
    if (!payload) return;
    try {
      await navigator.clipboard.writeText(payload.json);
      setCopiedJson(true);
      toast.success("JSON скопирован в буфер обмена");
      window.setTimeout(() => setCopiedJson(false), 1800);
    } catch {
      toast.error("Не удалось скопировать в буфер обмена");
    }
  }

  function loadBundleFromText(text: string, fileName: string | null) {
    const parsed = parseEntitiesBundle(text);
    if (!parsed.ok) {
      setParseError(parsed.error);
      setParsedBundle(null);
      setSelectedImportIds([]);
      return;
    }
    setParseError(null);
    setImportFileName(fileName);
    setParsedBundle(parsed.bundle);
    const preview = planEntitiesImport({
      bundle: parsed.bundle,
      existingEntities: entities,
      roles,
      syncMode,
    });
    setSelectedImportIds(
      preview.entities
        .filter((item) => !item.hasErrors)
        .map((item) => item.sourceEntityId),
    );
  }

  async function handleFileSelected(file: File | null) {
    if (!file) return;
    try {
      const text = await file.text();
      setRawImportText(text);
      loadBundleFromText(text, file.name);
    } catch {
      setParseError("Не удалось прочитать выбранный файл.");
    }
  }

  function resetImportState() {
    setParsedBundle(null);
    setImportFileName(null);
    setParseError(null);
    setSelectedImportIds([]);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function toggleImportEntity(sourceEntityId: string) {
    setSelectedImportIds((prev) =>
      prev.includes(sourceEntityId)
        ? prev.filter((id) => id !== sourceEntityId)
        : [...prev, sourceEntityId],
    );
  }

  const chosenImportPlans = useMemo(() => {
    if (!importPlan) return [];
    const selected = new Set(selectedImportIds);
    return importPlan.entities.filter(
      (item) => selected.has(item.sourceEntityId) && !item.hasErrors,
    );
  }, [importPlan, selectedImportIds]);

  const totalReplaceRemovals = useMemo(() => {
    if (syncMode !== "replace") return { fields: 0, tabs: 0 };
    let fields = 0;
    let tabs = 0;
    for (const plan of chosenImportPlans) {
      fields += plan.removedFieldNames.length;
      tabs += plan.removedTabNames.length;
    }
    return { fields, tabs };
  }, [chosenImportPlans, syncMode]);

  async function handleApplyImport() {
    if (chosenImportPlans.length === 0) return;
    setImporting(true);
    try {
      const result = await applyEntitiesImportPlan({
        plans: chosenImportPlans,
        publishMessage: importFileName
          ? `Импорт схемы (${importFileName})`
          : "Импорт настроек сущности (JSON)",
      });
      const parts: string[] = [];
      if (result.createdEntities > 0) {
        parts.push(`создано: ${result.createdEntities}`);
      }
      if (result.updatedEntities > 0) {
        parts.push(`обновлено: ${result.updatedEntities}`);
      }
      if (result.unchangedEntities > 0) {
        parts.push(`без изменений: ${result.unchangedEntities}`);
      }
      toast.success(
        parts.length > 0
          ? `Импорт сущностей завершён (${parts.join(", ")})`
          : "Импорт сущностей завершён",
      );
      const firstId = chosenImportPlans[0]?.targetEntityId ?? null;
      resetImportState();
      setRawImportText("");
      onImported(firstId);
      onOpenChange(false);
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : "Не удалось импортировать сущности";
      toast.error(message);
    } finally {
      setImporting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[min(88vh,740px)] flex-col gap-4 overflow-hidden sm:max-w-2xl">
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <ArrowUpDown className="size-4 text-muted-foreground" aria-hidden />
            Импорт и экспорт сущностей
          </DialogTitle>
          <DialogDescription>
            Перенос схем и настроек сущностей (поля, формулы, списки, вкладки,
            виды, учёт времени) без записей — с сохранением ID на целевом стенде
            и публикацией новой версии схемы.
          </DialogDescription>
        </DialogHeader>

        {hasUnsavedDraft ? (
          <Alert variant="warning" icon={AlertTriangle}>
            Сейчас открыт режим редактирования схемы с несохранёнными правками —
            импорт сбросит черновик и применит состояние из базы.
          </Alert>
        ) : null}

        <Tabs
          value={tab}
          onValueChange={(next) => {
            if (next === "export" || next === "import") setTab(next);
          }}
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden"
        >
          <TabsList className="shrink-0">
            <TabsTrigger value="export" className="gap-1.5">
              <Download className="size-3.5" aria-hidden />
              Экспорт
            </TabsTrigger>
            <TabsTrigger value="import" className="gap-1.5">
              <Upload className="size-3.5" aria-hidden />
              Импорт
            </TabsTrigger>
          </TabsList>

          {/* ======================== EXPORT TAB ======================== */}
          <TabsContent
            value="export"
            className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden"
          >
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <div className="relative min-w-[12rem] flex-1">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  value={exportSearch}
                  onChange={(e) => setExportSearch(e.target.value)}
                  placeholder="Поиск сущности…"
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {currentEntityId ? (
                  <Chip
                    active={
                      validSelectedExportIds.length === 1 &&
                      validSelectedExportIds[0] === currentEntityId
                    }
                    onClick={() => setSelectedExportIds([currentEntityId])}
                  >
                    Текущая
                  </Chip>
                ) : null}
                <Chip
                  onClick={() =>
                    setSelectedExportIds(
                      entities
                        .filter((e) => !isEntityInternal(e))
                        .map((e) => e.id),
                    )
                  }
                >
                  Видимые
                </Chip>
                <Chip
                  onClick={() =>
                    setSelectedExportIds(entities.map((e) => e.id))
                  }
                >
                  Все
                </Chip>
                <Chip onClick={() => setSelectedExportIds([])}>Снять</Chip>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-card">
              {filteredExportEntities.length === 0 ? (
                <div className="px-4 py-10 text-center text-sm text-muted-foreground">
                  Подходящие сущности не найдены.
                </div>
              ) : (
                <ul className="divide-y divide-border/70">
                  {filteredExportEntities.map((entity) => {
                    const checked = validSelectedExportIds.includes(entity.id);
                    const system = isSystemEntity(entity);
                    const internal = isEntityInternal(entity);
                    return (
                      <li key={entity.id}>
                        <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5 transition-colors hover:bg-muted/40">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleExportEntity(entity.id)}
                            className="mt-0.5 size-4 rounded border-border accent-primary"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-sm font-medium text-foreground">
                                {getEntityDisplayName(entity)}
                              </span>
                              {entity.id === currentEntityId ? (
                                <span className="rounded-full border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                                  текущая
                                </span>
                              ) : null}
                              {system ? (
                                <span className="rounded-full border border-border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  система
                                </span>
                              ) : null}
                              {internal ? (
                                <span className="rounded-full border border-border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  служебная
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-0.5 truncate text-xs text-muted-foreground">
                              полей: {entity.fields.length} · вкладок:{" "}
                              {entity.tabs.length}
                              {entity.description
                                ? ` · ${entity.description}`
                                : ""}
                            </p>
                          </div>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <DialogFooter className="shrink-0 items-center justify-between gap-2 sm:justify-between">
              <span className="text-xs text-muted-foreground">
                Выбрано: {exportSummary.entities} сущн. · {exportSummary.fields}{" "}
                полей · {exportSummary.tabs} вкладок
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={exportSummary.entities === 0}
                  onClick={() => void handleCopyExport()}
                >
                  {copiedJson ? (
                    <Check className="size-3.5" aria-hidden />
                  ) : (
                    <Copy className="size-3.5" aria-hidden />
                  )}
                  {copiedJson ? "Скопировано" : "Скопировать JSON"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={exportSummary.entities === 0}
                  onClick={handleDownloadExport}
                >
                  <Download className="size-3.5" aria-hidden />
                  Скачать JSON
                </Button>
              </div>
            </DialogFooter>
          </TabsContent>

          {/* ======================== IMPORT TAB ======================== */}
          <TabsContent
            value="import"
            className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden"
          >
            {!importPlan ? (
              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={(e) =>
                    void handleFileSelected(e.target.files?.[0] ?? null)
                  }
                />
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    void handleFileSelected(e.dataTransfer.files?.[0] ?? null);
                  }}
                  className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/20 px-4 py-7 text-center transition-colors hover:border-primary/50 hover:bg-muted/40"
                >
                  <FileJson
                    className="size-7 text-muted-foreground"
                    aria-hidden
                  />
                  <div>
                    <p className="text-sm font-medium text-foreground">
                      Выберите файл JSON или перетащите его сюда
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Формат экспорта сущностей (`ipk-entity-bundle`)
                    </p>
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    Или вставьте скопированный JSON
                  </span>
                  <Textarea
                    value={rawImportText}
                    onChange={(e) => setRawImportText(e.target.value)}
                    placeholder='{"kind": "ipk-entity-bundle", ...}'
                    className="min-h-28 font-mono text-xs"
                  />
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!rawImportText.trim()}
                      onClick={() => loadBundleFromText(rawImportText, null)}
                    >
                      Проверить и показать изменения
                    </Button>
                  </div>
                </div>

                {parseError ? (
                  <Alert variant="destructive">{parseError}</Alert>
                ) : null}
              </div>
            ) : (
              <>
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <FileJson
                      className="size-4 shrink-0 text-primary"
                      aria-hidden
                    />
                    <span className="truncate font-medium text-foreground">
                      {importFileName ?? "Вставленный JSON"}
                    </span>
                    <span className="shrink-0 text-muted-foreground">
                      · сущностей: {importPlan.entities.length}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Chip
                      active={syncMode === "merge"}
                      onClick={() => setSyncMode("merge")}
                    >
                      Обновить и дополнить
                    </Chip>
                    <Chip
                      active={syncMode === "replace"}
                      onClick={() => setSyncMode("replace")}
                    >
                      Точная синхронизация
                    </Chip>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={resetImportState}
                    >
                      Другой файл
                    </Button>
                  </div>
                </div>

                {importPlan.totalErrors > 0 ? (
                  <Alert variant="destructive">
                    Найдено критических ошибок: {importPlan.totalErrors}.
                    Сущности с ошибками заблокированы.
                  </Alert>
                ) : null}

                {importPlan.totalWarnings > 0 ? (
                  <Alert variant="warning" icon={AlertTriangle}>
                    Есть предупреждения ({importPlan.totalWarnings}) — раскройте
                    детали у сущности, чтобы проверить внешние связи перед
                    импортом.
                  </Alert>
                ) : null}

                {importPlan.totalRemappedByName > 0 ? (
                  <Alert variant="info" icon={Info}>
                    Автоматически перепривязано с сохранением ID целевого
                    стенда: {importPlan.totalRemappedByName} ссылок.
                  </Alert>
                ) : null}

                {totalReplaceRemovals.fields > 0 ||
                totalReplaceRemovals.tabs > 0 ? (
                  <Alert variant="warning" icon={AlertTriangle}>
                    В режиме «Точная синхронизация» из схемы будут убраны
                    отсутствующие в файле элементы (полей:{" "}
                    {totalReplaceRemovals.fields}, вкладок:{" "}
                    {totalReplaceRemovals.tabs}). Существующие записи в базе не
                    удаляются, а предыдущая схема сохранится в «Версиях схемы».
                  </Alert>
                ) : null}

                <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-card">
                  <ul className="divide-y divide-border/70">
                    {importPlan.entities.map((plan) => {
                      const checked = selectedImportIds.includes(
                        plan.sourceEntityId,
                      );
                      const badge = plan.hasErrors
                        ? DIFF_BADGE_STYLE.error
                        : DIFF_BADGE_STYLE[plan.kind];
                      const diffText =
                        plan.kind === "unchanged"
                          ? "Отличий от стенда нет"
                          : plan.changedAreas.join(" · ");
                      const changedFields = plan.fieldDiffs.filter(
                        (f) => f.kind !== "unchanged",
                      );
                      const hasDetails =
                        plan.issues.length > 0 ||
                        changedFields.length > 0 ||
                        plan.removedTabNames.length > 0;
                      return (
                        <li key={plan.sourceEntityId} className="px-3 py-2.5">
                          <div className="flex items-start gap-3">
                            <input
                              type="checkbox"
                              checked={checked && !plan.hasErrors}
                              disabled={plan.hasErrors}
                              onChange={() =>
                                toggleImportEntity(plan.sourceEntityId)
                              }
                              className="mt-0.5 size-4 rounded border-border accent-primary disabled:opacity-40"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate text-sm font-medium text-foreground">
                                  {plan.entityName}
                                </span>
                                <span
                                  className={cn(
                                    "rounded-full border px-2 py-0.5 text-[10px] font-medium",
                                    badge.className,
                                  )}
                                >
                                  {badge.label}
                                </span>
                                {plan.remappedByNameCount > 0 ? (
                                  <span className="rounded-full border border-border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                    по имени: {plan.remappedByNameCount}
                                  </span>
                                ) : null}
                              </div>
                              <p className="mt-0.5 text-xs text-muted-foreground">
                                {diffText}
                              </p>

                              {hasDetails ? (
                                <details
                                  className="mt-1.5 text-xs"
                                  open={plan.hasErrors}
                                >
                                  <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                                    Подробности
                                    {plan.issues.length > 0
                                      ? ` (проблем: ${plan.issues.length})`
                                      : ""}
                                  </summary>
                                  <div className="mt-1.5 space-y-1.5 rounded-md bg-muted/40 p-2">
                                    {plan.issues.map((issue, idx) => (
                                      <p
                                        key={idx}
                                        className={
                                          issue.severity === "error"
                                            ? "text-destructive"
                                            : "text-amber-700 dark:text-amber-300"
                                        }
                                      >
                                        <span className="font-medium">
                                          {issue.scope}:
                                        </span>{" "}
                                        {issue.message}
                                      </p>
                                    ))}
                                    {changedFields.length > 0 ? (
                                      <ul className="space-y-0.5 pl-2 text-muted-foreground">
                                        {changedFields.map((f) => {
                                          const mark =
                                            f.kind === "create"
                                              ? "+"
                                              : f.kind === "update"
                                                ? "~"
                                                : "−";
                                          const tone =
                                            f.kind === "create"
                                              ? "text-emerald-700 dark:text-emerald-300"
                                              : f.kind === "update"
                                                ? "text-blue-700 dark:text-blue-300"
                                                : "text-destructive";
                                          return (
                                            <li key={f.id} className={tone}>
                                              {mark} поле «{f.name}»
                                            </li>
                                          );
                                        })}
                                      </ul>
                                    ) : null}
                                    {plan.removedTabNames.length > 0 ? (
                                      <ul className="space-y-0.5 pl-2 text-destructive">
                                        {plan.removedTabNames.map((name) => (
                                          <li key={name}>− вкладка «{name}»</li>
                                        ))}
                                      </ul>
                                    ) : null}
                                  </div>
                                </details>
                              ) : null}
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                <DialogFooter className="shrink-0 items-center justify-between gap-2 sm:justify-between">
                  <span className="text-xs text-muted-foreground">
                    К импорту: {chosenImportPlans.length} из{" "}
                    {importPlan.entities.length}
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={importing}
                      onClick={() => onOpenChange(false)}
                    >
                      Отмена
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={importing || chosenImportPlans.length === 0}
                      onClick={() => void handleApplyImport()}
                    >
                      <Upload className="size-3.5" aria-hidden />
                      {importing ? "Импорт…" : "Импортировать"}
                    </Button>
                  </div>
                </DialogFooter>
              </>
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
