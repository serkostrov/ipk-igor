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
import {
  applyRolesImportPlan,
  exportRolesBundle,
  parseRolesBundle,
  planRolesImport,
  useRoles,
  type RolesExportBundle,
  type RolesImportDiffKind,
  type RolesImportSyncMode,
} from "@/entities/access";
import { useEntityConfig } from "@/entities/entity";
import { useMenuConfig } from "@/entities/menu";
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

type RoleImportExportDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

const DIFF_BADGE_STYLE: Record<
  RolesImportDiffKind | "error",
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

export function RoleImportExportDialog({
  open,
  onOpenChange,
}: RoleImportExportDialogProps) {
  const roles = useRoles();
  const { entities } = useEntityConfig();
  const { entries: menuEntries } = useMenuConfig();

  const [prevOpen, setPrevOpen] = useState(open);
  const [tab, setTab] = useState<"export" | "import">("export");

  // --- Export state ---
  const [exportSearch, setExportSearch] = useState("");
  const [selectedExportIds, setSelectedExportIds] = useState<string[]>(() =>
    roles.map((r) => r.id),
  );
  const [copiedJson, setCopiedJson] = useState(false);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setSelectedExportIds(roles.map((r) => r.id));
      setCopiedJson(false);
    }
  }

  // --- Import state ---
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [rawImportText, setRawImportText] = useState("");
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsedBundle, setParsedBundle] = useState<RolesExportBundle | null>(
    null,
  );
  const [selectedImportIds, setSelectedImportIds] = useState<string[]>([]);
  const [syncMode, setSyncMode] = useState<RolesImportSyncMode>("merge");
  const [importing, setImporting] = useState(false);

  const filteredExportRoles = useMemo(() => {
    const q = exportSearch.trim().toLowerCase();
    if (!q) return roles;
    return roles.filter(
      (role) =>
        role.name.toLowerCase().includes(q) ||
        role.description.toLowerCase().includes(q),
    );
  }, [roles, exportSearch]);

  const validSelectedExportIds = useMemo(() => {
    const existing = new Set(roles.map((r) => r.id));
    return selectedExportIds.filter((id) => existing.has(id));
  }, [selectedExportIds, roles]);

  const importPlan = useMemo(() => {
    if (!parsedBundle) return null;
    return planRolesImport({
      bundle: parsedBundle,
      existingRoles: roles,
      entities,
      menuEntries,
      includedSourceRoleIds: new Set(selectedImportIds),
    });
  }, [parsedBundle, roles, entities, menuEntries, selectedImportIds]);

  function handleOpenChange(nextOpen: boolean) {
    if (importing) return;
    onOpenChange(nextOpen);
  }

  function toggleExportRole(id: string) {
    setSelectedExportIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function buildExportJson(): { filename: string; json: string } | null {
    if (validSelectedExportIds.length === 0) return null;
    const bundle = exportRolesBundle({
      roles,
      roleIds: validSelectedExportIds,
      entities,
      menuEntries,
    });
    const date = todayIsoDate();
    const singleSlug =
      bundle.roles.length === 1
        ? slugifyFilenamePart(bundle.roles[0]!.name)
        : "";
    const filename =
      bundle.roles.length === 1
        ? singleSlug
          ? `role-${singleSlug}-${date}.json`
          : `role-${date}.json`
        : `roles-${bundle.roles.length}-${date}.json`;
    return { filename, json: JSON.stringify(bundle, null, 2) };
  }

  function handleDownloadExport() {
    const payload = buildExportJson();
    if (!payload) return;
    downloadJsonFile(payload.filename, payload.json);
    toast.success(`Экспортировано ролей: ${validSelectedExportIds.length}`);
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
    const parsed = parseRolesBundle(text);
    if (!parsed.ok) {
      setParseError(parsed.error);
      setParsedBundle(null);
      setSelectedImportIds([]);
      return;
    }
    setParseError(null);
    setImportFileName(fileName);
    setParsedBundle(parsed.bundle);
    const preview = planRolesImport({
      bundle: parsed.bundle,
      existingRoles: roles,
      entities,
      menuEntries,
    });
    setSelectedImportIds(
      preview.roles
        .filter((item) => !item.hasErrors)
        .map((item) => item.sourceRoleId),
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

  function toggleImportRole(sourceRoleId: string) {
    setSelectedImportIds((prev) =>
      prev.includes(sourceRoleId)
        ? prev.filter((id) => id !== sourceRoleId)
        : [...prev, sourceRoleId],
    );
  }

  const chosenImportPlans = useMemo(() => {
    if (!importPlan) return [];
    const selected = new Set(selectedImportIds);
    return importPlan.roles.filter(
      (item) => selected.has(item.sourceRoleId) && !item.hasErrors,
    );
  }, [importPlan, selectedImportIds]);

  const removedRolesCount =
    syncMode === "replace" ? (importPlan?.removedRoles.length ?? 0) : 0;

  async function handleApplyImport() {
    if (chosenImportPlans.length === 0 && removedRolesCount === 0) return;
    setImporting(true);
    try {
      const result = await applyRolesImportPlan({
        plans: chosenImportPlans,
        syncMode,
        removedRoleIds: importPlan?.removedRoles.map((r) => r.id) ?? [],
      });
      const removedNote =
        result.deletedRoles > 0
          ? `, удалено ролей: ${result.deletedRoles}`
          : "";
      toast.success(
        `Импортировано ролей: ${result.appliedRoles}${removedNote}`,
      );
      resetImportState();
      setRawImportText("");
      onOpenChange(false);
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : "Не удалось импортировать роли";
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
            Импорт и экспорт ролей
          </DialogTitle>
          <DialogDescription>
            Перенос ролей и матрицы прав (сущности, поля, вкладки, фильтры,
            меню) между стендами с автоматической перепривязкой ссылок.
          </DialogDescription>
        </DialogHeader>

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
                  placeholder="Поиск роли…"
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Chip
                  onClick={() =>
                    setSelectedExportIds(
                      roles.filter((r) => !r.isSystem).map((r) => r.id),
                    )
                  }
                >
                  Пользовательские
                </Chip>
                <Chip
                  onClick={() => setSelectedExportIds(roles.map((r) => r.id))}
                >
                  Все
                </Chip>
                <Chip onClick={() => setSelectedExportIds([])}>Снять</Chip>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-card">
              {filteredExportRoles.length === 0 ? (
                <div className="px-4 py-10 text-center text-sm text-muted-foreground">
                  Подходящие роли не найдены.
                </div>
              ) : (
                <ul className="divide-y divide-border/70">
                  {filteredExportRoles.map((role) => {
                    const checked = validSelectedExportIds.includes(role.id);
                    const entitiesSummary =
                      role.permissions.entities === "*"
                        ? "все сущности"
                        : `сущностей: ${role.permissions.entities.length}`;
                    return (
                      <li key={role.id}>
                        <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5 transition-colors hover:bg-muted/40">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleExportRole(role.id)}
                            className="mt-0.5 size-4 rounded border-border accent-primary"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-sm font-medium text-foreground">
                                {role.name}
                              </span>
                              {role.isSystem ? (
                                <span className="rounded-full border border-border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  системная
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-0.5 truncate text-xs text-muted-foreground">
                              {role.description || "Без описания"} ·{" "}
                              {entitiesSummary}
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
                Выбрано ролей: {validSelectedExportIds.length} из {roles.length}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={validSelectedExportIds.length === 0}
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
                  disabled={validSelectedExportIds.length === 0}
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
                      Формат экспорта ролей (`ipk-roles-bundle`)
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
                    placeholder='{"kind": "ipk-roles-bundle", ...}'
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
                      · ролей: {importPlan.roles.length}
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
                    Найдено критических ошибок: {importPlan.totalErrors}. Роли с
                    ошибками заблокированы.
                  </Alert>
                ) : null}

                {importPlan.totalWarnings > 0 ? (
                  <Alert variant="warning" icon={AlertTriangle}>
                    Есть предупреждения ({importPlan.totalWarnings}) — раскройте
                    детали у роли, чтобы проверить ссылки перед импортом.
                  </Alert>
                ) : null}

                {importPlan.totalRemappedByName > 0 ? (
                  <Alert variant="info" icon={Info}>
                    Автоматически перепривязано по имени между стендами:{" "}
                    {importPlan.totalRemappedByName} ссылок.
                  </Alert>
                ) : null}

                {removedRolesCount > 0 ? (
                  <Alert variant="warning" icon={AlertTriangle}>
                    В режиме «Точная синхронизация» будут удалены роли,
                    отсутствующие в файле ({removedRolesCount}):{" "}
                    {importPlan.removedRoles
                      .map((r) => `«${r.name}»`)
                      .join(", ")}
                    . Системная роль «Администратор» защищена от удаления.
                  </Alert>
                ) : null}

                <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-card">
                  <ul className="divide-y divide-border/70">
                    {importPlan.roles.map((plan) => {
                      const checked = selectedImportIds.includes(
                        plan.sourceRoleId,
                      );
                      const badge = plan.hasErrors
                        ? DIFF_BADGE_STYLE.error
                        : DIFF_BADGE_STYLE[plan.kind];
                      const diffText =
                        plan.kind === "unchanged"
                          ? "Отличий от стенда нет"
                          : plan.changedAreas.join(" · ");
                      const hasDetails = plan.issues.length > 0;
                      return (
                        <li key={plan.sourceRoleId} className="px-3 py-2.5">
                          <div className="flex items-start gap-3">
                            <input
                              type="checkbox"
                              checked={checked && !plan.hasErrors}
                              disabled={plan.hasErrors}
                              onChange={() =>
                                toggleImportRole(plan.sourceRoleId)
                              }
                              className="mt-0.5 size-4 rounded border-border accent-primary disabled:opacity-40"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate text-sm font-medium text-foreground">
                                  {plan.roleName}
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
                                    Подробности (проблем: {plan.issues.length})
                                  </summary>
                                  <div className="mt-1.5 space-y-1 rounded-md bg-muted/40 p-2">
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
                    {importPlan.roles.length}
                    {removedRolesCount > 0
                      ? ` · удалится: ${removedRolesCount}`
                      : ""}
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
                      disabled={
                        importing ||
                        (chosenImportPlans.length === 0 &&
                          removedRolesCount === 0)
                      }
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
