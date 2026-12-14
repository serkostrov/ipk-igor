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
  applyAutomationImportPlan,
  effectiveProcessImportKind,
  effectiveScenarioImportKind,
  exportAutomationBundle,
  parseAutomationBundle,
  planAutomationImport,
  useAutomationConfig,
  type AutomationExportBundle,
  type AutomationImportDiffKind,
  type AutomationImportProcessPlan,
  type AutomationImportSyncMode,
  type AutomationProcess,
} from "@/entities/automation";
import {
  getEntityDisplayName,
  getEntityFieldDisplayName,
  useEntityConfig,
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

type AutomationImportExportDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentProcessId: string | null;
  hasUnsavedDraft: boolean;
  onImported: (importedProcess: AutomationProcess | null) => void;
};

const DIFF_BADGE_STYLE: Record<
  AutomationImportDiffKind | "error",
  { label: string; className: string }
> = {
  create: {
    label: "Новый",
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

function slugifyFilenamePart(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-zа-яё0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function summarizeProcessDiff(
  plan: AutomationImportProcessPlan,
  syncMode: AutomationImportSyncMode,
) {
  let scenCreate = 0;
  let scenUpdate = 0;
  let tplCreate = 0;
  let tplUpdate = 0;
  let tplDelete = 0;
  let rulesCreate = 0;
  let rulesUpdate = 0;
  let rulesDelete = 0;

  for (const sc of plan.scenarioDiffs) {
    const scKind = effectiveScenarioImportKind(sc, syncMode);
    if (scKind === "create") scenCreate += 1;
    else if (scKind === "update") scenUpdate += 1;
    for (const tpl of sc.templates) {
      if (tpl.kind === "create") tplCreate += 1;
      else if (tpl.kind === "update") tplUpdate += 1;
      else if (tpl.kind === "delete") tplDelete += 1;
    }
    rulesCreate += sc.ruleChanges.created;
    rulesUpdate += sc.ruleChanges.updated;
    rulesDelete += sc.ruleChanges.deleted;
  }

  const parts: string[] = [];
  if (scenCreate > 0) parts.push(`сценариев +${scenCreate}`);
  if (scenUpdate > 0) parts.push(`сценариев ~${scenUpdate}`);
  if (tplCreate > 0) parts.push(`задач +${tplCreate}`);
  if (tplUpdate > 0) parts.push(`задач ~${tplUpdate}`);
  if (syncMode === "replace" && tplDelete > 0) {
    parts.push(`уберётся задач: ${tplDelete}`);
  }
  if (rulesCreate > 0) parts.push(`увед. +${rulesCreate}`);
  if (rulesUpdate > 0) parts.push(`увед. ~${rulesUpdate}`);
  if (syncMode === "replace" && rulesDelete > 0) {
    parts.push(`удалится увед.: ${rulesDelete}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "Отличий от стенда нет";
}

export function AutomationImportExportDialog({
  open,
  onOpenChange,
  currentProcessId,
  hasUnsavedDraft,
  onImported,
}: AutomationImportExportDialogProps) {
  const config = useAutomationConfig();
  const { entities } = useEntityConfig();
  const roles = useRoles();

  const [prevOpen, setPrevOpen] = useState(open);
  const [tab, setTab] = useState<"export" | "import">("export");

  // --- Export state ---
  const [exportSearch, setExportSearch] = useState("");
  const [selectedExportIds, setSelectedExportIds] = useState<string[]>(() =>
    currentProcessId ? [currentProcessId] : [],
  );
  const [copiedJson, setCopiedJson] = useState(false);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setSelectedExportIds(currentProcessId ? [currentProcessId] : []);
      setCopiedJson(false);
    }
  }

  // --- Import state ---
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [rawImportText, setRawImportText] = useState("");
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsedBundle, setParsedBundle] =
    useState<AutomationExportBundle | null>(null);
  const [selectedImportIds, setSelectedImportIds] = useState<string[]>([]);
  const [syncMode, setSyncMode] = useState<AutomationImportSyncMode>("merge");
  const [importing, setImporting] = useState(false);

  const entityById = useMemo(
    () => new Map(entities.map((e) => [e.id, e])),
    [entities],
  );

  const processStats = useMemo(() => {
    const scenariosByProc = new Map<string, number>();
    const templatesByProc = new Map<string, number>();
    const rulesByProc = new Map<string, number>();

    const procByScenario = new Map<string, string>();
    for (const sc of config.scenarios) {
      procByScenario.set(sc.id, sc.processId);
      scenariosByProc.set(
        sc.processId,
        (scenariosByProc.get(sc.processId) ?? 0) + 1,
      );
    }

    const procByTemplate = new Map<string, string>();
    for (const tpl of config.templates) {
      const pid = procByScenario.get(tpl.scenarioId);
      if (!pid) continue;
      procByTemplate.set(tpl.id, pid);
      templatesByProc.set(pid, (templatesByProc.get(pid) ?? 0) + 1);
    }

    for (const rule of config.notificationRules) {
      const pid = procByTemplate.get(rule.templateId);
      if (!pid) continue;
      rulesByProc.set(pid, (rulesByProc.get(pid) ?? 0) + 1);
    }

    return { scenariosByProc, templatesByProc, rulesByProc };
  }, [config]);

  const sortedProcesses = useMemo(() => {
    return config.processes
      .slice()
      .sort(
        (a, b) =>
          Number(b.id === currentProcessId) -
            Number(a.id === currentProcessId) ||
          (processStats.templatesByProc.get(b.id) ?? 0) -
            (processStats.templatesByProc.get(a.id) ?? 0) ||
          a.name.localeCompare(b.name, "ru"),
      );
  }, [config.processes, currentProcessId, processStats.templatesByProc]);

  const filteredExportProcesses = useMemo(() => {
    const q = exportSearch.trim().toLowerCase();
    if (!q) return sortedProcesses;
    return sortedProcesses.filter((proc) => {
      const ent = entityById.get(proc.entityId);
      const entName = ent ? getEntityDisplayName(ent).toLowerCase() : "";
      return proc.name.toLowerCase().includes(q) || entName.includes(q);
    });
  }, [sortedProcesses, exportSearch, entityById]);

  const validSelectedExportIds = useMemo(() => {
    const existing = new Set(config.processes.map((p) => p.id));
    return selectedExportIds.filter((id) => existing.has(id));
  }, [selectedExportIds, config.processes]);

  const exportSummary = useMemo(() => {
    let scenarios = 0;
    let templates = 0;
    let rules = 0;
    for (const id of validSelectedExportIds) {
      scenarios += processStats.scenariosByProc.get(id) ?? 0;
      templates += processStats.templatesByProc.get(id) ?? 0;
      rules += processStats.rulesByProc.get(id) ?? 0;
    }
    return {
      processes: validSelectedExportIds.length,
      scenarios,
      templates,
      rules,
    };
  }, [validSelectedExportIds, processStats]);

  const importPlan = useMemo(() => {
    if (!parsedBundle) return null;
    return planAutomationImport({
      bundle: parsedBundle,
      existingConfig: config,
      entities,
      roles,
      includedSourceProcessIds: new Set(selectedImportIds),
    });
  }, [parsedBundle, config, entities, roles, selectedImportIds]);

  function handleOpenChange(nextOpen: boolean) {
    if (importing) return;
    if (nextOpen) {
      setSelectedExportIds(currentProcessId ? [currentProcessId] : []);
      setCopiedJson(false);
    }
    onOpenChange(nextOpen);
  }

  function toggleExportProcess(id: string) {
    setSelectedExportIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function buildExportJson(): { filename: string; json: string } | null {
    if (validSelectedExportIds.length === 0) return null;
    const bundle = exportAutomationBundle({
      config,
      processIds: validSelectedExportIds,
      entities,
      roles,
    });
    const date = todayIsoDate();
    const singleSlug =
      bundle.processes.length === 1
        ? slugifyFilenamePart(bundle.processes[0]!.name)
        : "";
    const filename =
      bundle.processes.length === 1
        ? singleSlug
          ? `automation-${singleSlug}-${date}.json`
          : `automation-${date}.json`
        : `automations-${bundle.processes.length}-${date}.json`;
    return { filename, json: JSON.stringify(bundle, null, 2) };
  }

  function handleDownloadExport() {
    const payload = buildExportJson();
    if (!payload) return;
    downloadJsonFile(payload.filename, payload.json);
    toast.success(`Экспортировано процессов: ${exportSummary.processes}`);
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
    const parsed = parseAutomationBundle(text);
    if (!parsed.ok) {
      setParseError(parsed.error);
      setParsedBundle(null);
      setSelectedImportIds([]);
      return;
    }
    setParseError(null);
    setImportFileName(fileName);
    setParsedBundle(parsed.bundle);
    const preview = planAutomationImport({
      bundle: parsed.bundle,
      existingConfig: config,
      entities,
      roles,
    });
    setSelectedImportIds(
      preview.processes
        .filter((item) => !item.hasErrors)
        .map((item) => item.sourceProcessId),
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

  function toggleImportProcess(sourceProcessId: string) {
    setSelectedImportIds((prev) =>
      prev.includes(sourceProcessId)
        ? prev.filter((id) => id !== sourceProcessId)
        : [...prev, sourceProcessId],
    );
  }

  const chosenImportPlans = useMemo(() => {
    if (!importPlan) return [];
    const selected = new Set(selectedImportIds);
    return importPlan.processes.filter(
      (item) => selected.has(item.sourceProcessId) && !item.hasErrors,
    );
  }, [importPlan, selectedImportIds]);

  const totalReplaceTemplateRemovals = useMemo(() => {
    if (syncMode !== "replace") return 0;
    return chosenImportPlans.reduce(
      (sum, plan) => sum + plan.removedTemplateIds.length,
      0,
    );
  }, [chosenImportPlans, syncMode]);

  async function handleApplyImport() {
    if (chosenImportPlans.length === 0) return;
    setImporting(true);
    try {
      const result = await applyAutomationImportPlan({
        plans: chosenImportPlans,
        syncMode,
      });
      const extraParts: string[] = [];
      if (result.deletedTemplates > 0) {
        extraParts.push(`удалено задач: ${result.deletedTemplates}`);
      }
      if (result.disabledTemplates > 0) {
        extraParts.push(
          `отключено старых задач с историей: ${result.disabledTemplates}`,
        );
      }
      if (result.deletedRules > 0) {
        extraParts.push(`удалено увед.: ${result.deletedRules}`);
      }
      const extraNote =
        extraParts.length > 0 ? ` (${extraParts.join(", ")})` : "";
      toast.success(
        `Импортировано: процессов ${result.appliedProcesses}, сценариев ${result.appliedScenarios}, задач ${result.appliedTemplates}${extraNote}`,
      );
      const firstProcess = chosenImportPlans[0]?.process ?? null;
      resetImportState();
      setRawImportText("");
      onImported(firstProcess);
      onOpenChange(false);
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : "Не удалось импортировать автоматизации";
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
            Импорт и экспорт автоматизаций
          </DialogTitle>
          <DialogDescription>
            Перенос процессов, сценариев, задач и правил уведомлений между
            стендами с автоматической привязкой сущностей, полей, стадий и
            ролей.
          </DialogDescription>
        </DialogHeader>

        {hasUnsavedDraft ? (
          <Alert variant="warning" icon={AlertTriangle}>
            В текущем сценарии есть несохранённые изменения — экспорт берёт
            сохранённую версию из базы, а импорт сбросит черновик.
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
                  placeholder="Поиск процесса или сущности…"
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {currentProcessId ? (
                  <Chip
                    active={
                      validSelectedExportIds.length === 1 &&
                      validSelectedExportIds[0] === currentProcessId
                    }
                    onClick={() => setSelectedExportIds([currentProcessId])}
                  >
                    Текущий
                  </Chip>
                ) : null}
                <Chip
                  onClick={() =>
                    setSelectedExportIds(
                      config.processes
                        .filter(
                          (p) =>
                            (processStats.templatesByProc.get(p.id) ?? 0) > 0,
                        )
                        .map((p) => p.id),
                    )
                  }
                >
                  С задачами
                </Chip>
                <Chip
                  onClick={() =>
                    setSelectedExportIds(config.processes.map((p) => p.id))
                  }
                >
                  Все
                </Chip>
                <Chip onClick={() => setSelectedExportIds([])}>Снять</Chip>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-card">
              {filteredExportProcesses.length === 0 ? (
                <div className="px-4 py-10 text-center text-sm text-muted-foreground">
                  Подходящие процессы не найдены.
                </div>
              ) : (
                <ul className="divide-y divide-border/70">
                  {filteredExportProcesses.map((proc) => {
                    const checked = validSelectedExportIds.includes(proc.id);
                    const ent = entityById.get(proc.entityId);
                    const trigField = ent?.fields.find(
                      (f) => f.id === proc.triggerFieldId,
                    );
                    const scCount =
                      processStats.scenariosByProc.get(proc.id) ?? 0;
                    const tplCount =
                      processStats.templatesByProc.get(proc.id) ?? 0;
                    const ruleCount =
                      processStats.rulesByProc.get(proc.id) ?? 0;
                    return (
                      <li key={proc.id}>
                        <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5 transition-colors hover:bg-muted/40">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleExportProcess(proc.id)}
                            className="mt-0.5 size-4 rounded border-border accent-primary"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-sm font-medium text-foreground">
                                {proc.name}
                              </span>
                              {proc.id === currentProcessId ? (
                                <span className="rounded-full border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                                  текущий
                                </span>
                              ) : null}
                              {!proc.enabled ? (
                                <span className="rounded-full border border-border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  выкл
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-0.5 truncate text-xs text-muted-foreground">
                              {ent ? getEntityDisplayName(ent) : proc.entityId}
                              {trigField
                                ? ` · ${getEntityFieldDisplayName(trigField)}`
                                : ""}
                              {" · "}
                              {scCount} сцен. · {tplCount} задач
                              {ruleCount > 0 ? ` · ${ruleCount} увед.` : ""}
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
                Выбрано: {exportSummary.processes} проц. ·{" "}
                {exportSummary.scenarios} сцен. · {exportSummary.templates}{" "}
                задач
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={exportSummary.processes === 0}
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
                  disabled={exportSummary.processes === 0}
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
                      Формат экспорта автоматизаций ({`ipk-automation-bundle`})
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
                    placeholder='{"kind": "ipk-automation-bundle", ...}'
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
                      · процессов: {importPlan.processes.length}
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
                    Процессы с ошибками заблокированы — проверьте наличие нужных
                    сущностей и полей на этом стенде.
                  </Alert>
                ) : null}

                {importPlan.totalWarnings > 0 ? (
                  <Alert variant="warning" icon={AlertTriangle}>
                    Есть предупреждения ({importPlan.totalWarnings}) — раскройте
                    детали у процесса, чтобы проверить ссылки перед импортом.
                  </Alert>
                ) : null}

                {importPlan.totalRemappedByName > 0 ? (
                  <Alert variant="info" icon={Info}>
                    Автоматически перепривязано по имени между стендами:{" "}
                    {importPlan.totalRemappedByName} ссылок.
                  </Alert>
                ) : null}

                {totalReplaceTemplateRemovals > 0 ? (
                  <Alert variant="warning" icon={AlertTriangle}>
                    Точная синхронизация затронет лишние шаблоны (
                    {totalReplaceTemplateRemovals}): шаблоны без созданных задач
                    будут удалены, а шаблоны с историей задач — безопасно
                    отключены (без потери задач и учёта времени).
                  </Alert>
                ) : null}

                <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-card">
                  <ul className="divide-y divide-border/70">
                    {importPlan.processes.map((plan) => {
                      const checked = selectedImportIds.includes(
                        plan.sourceProcessId,
                      );
                      const effectiveProcKind = effectiveProcessImportKind(
                        plan,
                        syncMode,
                      );
                      const badge = plan.hasErrors
                        ? DIFF_BADGE_STYLE.error
                        : DIFF_BADGE_STYLE[effectiveProcKind];
                      const diffText = summarizeProcessDiff(plan, syncMode);
                      const hasDetails =
                        plan.issues.length > 0 ||
                        plan.scenarioDiffs.some(
                          (s) =>
                            s.templates.length > 0 ||
                            s.ruleChanges.created > 0 ||
                            s.ruleChanges.updated > 0 ||
                            (syncMode === "replace" &&
                              s.ruleChanges.deleted > 0),
                        );
                      return (
                        <li key={plan.sourceProcessId} className="px-3 py-2.5">
                          <div className="flex items-start gap-3">
                            <input
                              type="checkbox"
                              checked={checked && !plan.hasErrors}
                              disabled={plan.hasErrors}
                              onChange={() =>
                                toggleImportProcess(plan.sourceProcessId)
                              }
                              className="mt-0.5 size-4 rounded border-border accent-primary disabled:opacity-40"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate text-sm font-medium text-foreground">
                                  {plan.processName}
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
                                {plan.targetEntityName ?? "Сущность не найдена"}
                                {plan.targetTriggerFieldName
                                  ? ` · ${plan.targetTriggerFieldName}`
                                  : ""}
                                {" · "}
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
                                    {plan.scenarioDiffs.map((sc) => {
                                      const scKind =
                                        effectiveScenarioImportKind(
                                          sc,
                                          syncMode,
                                        );
                                      const ruleSummary: string[] = [];
                                      if (sc.ruleChanges.created > 0) {
                                        ruleSummary.push(
                                          `+${sc.ruleChanges.created}`,
                                        );
                                      }
                                      if (sc.ruleChanges.updated > 0) {
                                        ruleSummary.push(
                                          `~${sc.ruleChanges.updated}`,
                                        );
                                      }
                                      if (
                                        syncMode === "replace" &&
                                        sc.ruleChanges.deleted > 0
                                      ) {
                                        ruleSummary.push(
                                          `−${sc.ruleChanges.deleted}`,
                                        );
                                      }
                                      return (
                                        <div
                                          key={sc.id}
                                          className="space-y-0.5"
                                        >
                                          <p className="font-medium text-foreground">
                                            Сценарий «{sc.name}» (
                                            {DIFF_BADGE_STYLE[
                                              scKind
                                            ].label.toLowerCase()}
                                            )
                                            {ruleSummary.length > 0
                                              ? ` · уведомления: ${ruleSummary.join(" / ")}`
                                              : ""}
                                          </p>
                                          <ul className="space-y-0.5 pl-3 text-muted-foreground">
                                            {sc.templates.map((tpl) => {
                                              if (
                                                tpl.kind === "delete" &&
                                                syncMode !== "replace"
                                              ) {
                                                return null;
                                              }
                                              const mark =
                                                tpl.kind === "create"
                                                  ? "+"
                                                  : tpl.kind === "update"
                                                    ? "~"
                                                    : tpl.kind === "delete"
                                                      ? "−"
                                                      : "=";
                                              const tone =
                                                tpl.kind === "create"
                                                  ? "text-emerald-700 dark:text-emerald-300"
                                                  : tpl.kind === "update"
                                                    ? "text-blue-700 dark:text-blue-300"
                                                    : tpl.kind === "delete"
                                                      ? "text-destructive"
                                                      : "text-muted-foreground";
                                              return (
                                                <li
                                                  key={tpl.id}
                                                  className={tone}
                                                >
                                                  {mark} {tpl.name}
                                                </li>
                                              );
                                            })}
                                          </ul>
                                        </div>
                                      );
                                    })}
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
                    {importPlan.processes.length}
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
