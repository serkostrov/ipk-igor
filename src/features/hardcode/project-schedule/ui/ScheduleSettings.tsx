import { useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/shared/lib/cn";
import { notifyError } from "@/shared/lib/notify";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Loader } from "@/shared/ui/loader";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import {
  SCHEDULE_TASK_TYPE_LABELS,
  SCHEDULE_TASK_TYPES,
  type ScheduleStageTemplate,
  type ScheduleTaskType,
} from "../model/catalog";
import {
  blankScheduleSettings,
  validateScheduleSettingsDraft,
  type ScheduleSettingsConfig,
} from "../model/settings";
import {
  fetchScheduleSettings,
  saveScheduleSettings,
  validateScheduleSettings,
  type ScheduleSettingsIssue,
} from "../api/schedule-settings-api";

function aliasesText(aliases: readonly string[]): string {
  return aliases.join(", ");
}

function parseAliases(value: string, fallback: string): string[] {
  const items = value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : fallback ? [fallback] : [];
}

function moveItem<T>(items: T[], index: number, delta: number): T[] {
  const next = index + delta;
  if (next < 0 || next >= items.length) return items;
  const copy = [...items];
  const [row] = copy.splice(index, 1);
  if (!row) return items;
  copy.splice(next, 0, row);
  return copy;
}

export function ScheduleSettings() {
  const [draft, setDraft] = useState<ScheduleSettingsConfig | null>(null);
  const [baseline, setBaseline] = useState<ScheduleSettingsConfig | null>(null);
  const [issues, setIssues] = useState<ScheduleSettingsIssue[]>([]);
  const [saving, setSaving] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [kitQuery, setKitQuery] = useState("");
  const [section, setSection] = useState<
    "template" | "durations" | "dicts" | "links"
  >("template");
  const [selectedDeptCode, setSelectedDeptCode] = useState<string | null>(null);

  const load = useAsyncValue(async () => {
    void reloadToken;
    const [config, nextIssues] = await Promise.all([
      fetchScheduleSettings(),
      validateScheduleSettings().catch(() => [] as ScheduleSettingsIssue[]),
    ]);
    setDraft(config);
    setBaseline(config);
    setIssues(nextIssues);
    return config;
  }, [reloadToken]);

  const current = draft ?? blankScheduleSettings();
  const draftIssues = useMemo(
    () => (draft ? validateScheduleSettingsDraft(draft) : []),
    [draft],
  );

  const dirty = useMemo(() => {
    if (!draft || !baseline) return false;
    return JSON.stringify(draft) !== JSON.stringify(baseline);
  }, [draft, baseline]);

  const patch = (next: Partial<ScheduleSettingsConfig>) => {
    setDraft((prev) => ({ ...(prev ?? blankScheduleSettings()), ...next }));
  };

  const setDuration = (type: ScheduleTaskType, raw: string) => {
    const days = Math.max(1, Math.floor(Number(raw) || 1));
    setDraft((prev) => {
      const next = prev ?? blankScheduleSettings();
      return {
        ...next,
        defaultDurations: { ...next.defaultDurations, [type]: days },
      };
    });
  };

  const save = async () => {
    if (!draft) return;
    const localIssues = validateScheduleSettingsDraft(draft);
    if (localIssues.length > 0) {
      toast.error(localIssues[0]);
      return;
    }
    setSaving(true);
    try {
      await saveScheduleSettings({
        ...draft,
        templateSheets: draft.templateSheets
          .map((sheet) => ({
            ...sheet,
            tasks: sheet.tasks.map((task) => task.trim()).filter(Boolean),
          }))
          .filter((sheet) => sheet.tasks.length > 0),
      });
      toast.success("Настройки графика сохранены");
      setReloadToken((value) => value + 1);
    } catch (error) {
      notifyError("Не удалось сохранить настройки графика", error);
    } finally {
      setSaving(false);
    }
  };

  if (load.status === "loading" && !draft) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <Loader block label="Загрузка настроек графика…" />
      </div>
    );
  }

  if (load.status === "error" && !draft) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <Alert variant="destructive">
          Не удалось загрузить настройки графика. Проверьте, что миграция
          справочников применена.
        </Alert>
      </div>
    );
  }

  const visibleKits = current.kits.filter((kit) => {
    const query = kitQuery.trim().toLocaleLowerCase("ru");
    if (!query) return true;
    return (
      kit.code.toLocaleLowerCase("ru").includes(query) ||
      kit.name.toLocaleLowerCase("ru").includes(query)
    );
  });

  const sections = [
    { id: "template", label: "Шаблон задач" },
    { id: "durations", label: "Длительности" },
    { id: "dicts", label: "Справочники" },
    { id: "links", label: "Связи" },
  ] as const;
  const activeDept =
    current.departments.find((dept) => dept.code === selectedDeptCode) ??
    current.departments[0] ??
    null;
  const activeSheetIndex = activeDept
    ? current.templateSheets.findIndex(
        (sheet) => sheet.departmentCode === activeDept.code,
      )
    : -1;
  const activeSheet = activeDept
    ? activeSheetIndex >= 0
      ? current.templateSheets[activeSheetIndex]
      : {
          sheet: activeDept.name,
          departmentCode: activeDept.code,
          tasks: [] as string[],
          kits: [] as string[],
          sections: [] as string[],
        }
    : null;
  const updateActiveSheet = (next: NonNullable<typeof activeSheet>) => {
    if (!activeDept) return;
    if (activeSheetIndex >= 0) {
      patch({
        templateSheets: current.templateSheets.map((item, index) =>
          index === activeSheetIndex ? next : item,
        ),
      });
      return;
    }
    patch({ templateSheets: [...current.templateSheets, next] });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-foreground">
            График
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Шаблон задач, длительности и правила связей. График проекта
            собирается только по этому шаблону.
          </p>
        </div>
        <Button
          type="button"
          disabled={!dirty || saving || draftIssues.length > 0}
          onClick={() => void save()}
        >
          {saving ? "Сохранение…" : "Сохранить"}
        </Button>
      </div>

      {draftIssues.length > 0 ? (
        <Alert variant="destructive">{draftIssues.join(" · ")}</Alert>
      ) : issues.length > 0 ? (
        <Alert variant="destructive">
          Проблемы конфигурации: {issues.map((issue) => issue.path).join(", ")}
        </Alert>
      ) : null}

      <Tabs
        value={section}
        onValueChange={(value) => {
          if (
            value === "template" ||
            value === "durations" ||
            value === "dicts" ||
            value === "links"
          ) {
            setSection(value);
          }
        }}
        className="min-h-0 flex-1 gap-4 overflow-hidden"
      >
        <TabsList
          className="w-full max-w-full shrink-0 justify-start overflow-x-auto"
          aria-label="Разделы графика"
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

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto pb-6">
          <section
            hidden={section !== "template"}
            className="rounded-xl border border-border bg-card p-4"
          >
            <h3 className="text-sm font-medium text-foreground">
              Шаблон задач
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Каталог по отделам. При создании графика пользователь выбирает
              задачи из этого списка.
            </p>
            {current.departments.length === 0 || !activeDept || !activeSheet ? (
              <p className="mt-3 text-sm text-muted-foreground">
                Сначала добавьте отдел в справочниках.
              </p>
            ) : (
              <div className="mt-3 grid min-h-[24rem] gap-3 lg:grid-cols-[14rem_minmax(0,1fr)]">
                <div className="flex flex-col gap-1 overflow-y-auto rounded-lg border border-border p-1">
                  {current.departments.map((dept) => {
                    const sheet = current.templateSheets.find(
                      (item) => item.departmentCode === dept.code,
                    );
                    const active = dept.code === activeDept.code;
                    return (
                      <button
                        key={`template-dept-${dept.code || dept.name}`}
                        type="button"
                        onClick={() => setSelectedDeptCode(dept.code)}
                        className={cn(
                          "rounded-md px-2.5 py-2 text-left transition-colors",
                          active
                            ? "bg-muted font-medium text-foreground"
                            : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                        )}
                      >
                        <span className="block truncate text-sm">
                          {dept.name || dept.code || "Без названия"}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          Задач: {sheet?.tasks.length ?? 0}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="rounded-lg border border-border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-medium text-foreground">
                        {activeDept.name || activeDept.code}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Задач: {activeSheet.tasks.length}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        updateActiveSheet({
                          ...activeSheet,
                          tasks: [...activeSheet.tasks, ""],
                        })
                      }
                    >
                      <Plus className="h-4 w-4" />
                      Задача
                    </Button>
                  </div>
                  <div className="mt-2 flex flex-col gap-1.5">
                    {activeSheet.tasks.map((task, taskIndex) => (
                      <div
                        key={`${activeDept.code}-task-${taskIndex}`}
                        className="grid gap-1 sm:grid-cols-[1fr_auto]"
                      >
                        <Input
                          value={task}
                          className="h-8"
                          placeholder="Название задачи"
                          onChange={(e) =>
                            updateActiveSheet({
                              ...activeSheet,
                              tasks: activeSheet.tasks.map((item, index) =>
                                index === taskIndex ? e.target.value : item,
                              ),
                            })
                          }
                        />
                        <div className="flex gap-1">
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="outline"
                            aria-label="Выше"
                            disabled={taskIndex === 0}
                            onClick={() =>
                              updateActiveSheet({
                                ...activeSheet,
                                tasks: moveItem(
                                  activeSheet.tasks,
                                  taskIndex,
                                  -1,
                                ),
                              })
                            }
                          >
                            <ChevronUp />
                          </Button>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="outline"
                            aria-label="Ниже"
                            disabled={
                              taskIndex === activeSheet.tasks.length - 1
                            }
                            onClick={() =>
                              updateActiveSheet({
                                ...activeSheet,
                                tasks: moveItem(
                                  activeSheet.tasks,
                                  taskIndex,
                                  1,
                                ),
                              })
                            }
                          >
                            <ChevronDown />
                          </Button>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            aria-label="Удалить задачу шаблона"
                            onClick={() =>
                              updateActiveSheet({
                                ...activeSheet,
                                tasks: activeSheet.tasks.filter(
                                  (_, index) => index !== taskIndex,
                                ),
                              })
                            }
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </section>

          <section
            hidden={section !== "durations"}
            className="rounded-xl border border-border bg-card p-4"
          >
            <h3 className="text-sm font-medium text-foreground">
              Параметры генерации
            </h3>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-muted-foreground">
                  Ожидание вехи (раб. дни)
                </span>
                <Input
                  type="number"
                  min={1}
                  value={current.milestoneWaitBusinessDays}
                  onChange={(e) =>
                    patch({
                      milestoneWaitBusinessDays: Math.max(
                        1,
                        Math.floor(Number(e.target.value) || 1),
                      ),
                    })
                  }
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-muted-foreground">
                  Лаг РД → ПД (раб. дни, ФСЗ)
                </span>
                <Input
                  type="number"
                  value={current.rdToPdLagBusinessDays}
                  onChange={(e) =>
                    patch({
                      rdToPdLagBusinessDays: Math.trunc(
                        Number(e.target.value) || 0,
                      ),
                    })
                  }
                />
              </label>
            </div>
          </section>

          <section
            hidden={section !== "durations"}
            className="mt-4 rounded-xl border border-border bg-card p-4"
          >
            <h3 className="text-sm font-medium text-foreground">
              Типовые длительности (раб. дни)
            </h3>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {SCHEDULE_TASK_TYPES.map((type) => (
                <label key={type} className="flex flex-col gap-1 text-sm">
                  <span className="text-muted-foreground">
                    {SCHEDULE_TASK_TYPE_LABELS[type]}
                  </span>
                  <Input
                    type="number"
                    min={1}
                    value={current.defaultDurations[type]}
                    onChange={(e) => setDuration(type, e.target.value)}
                  />
                </label>
              ))}
            </div>
          </section>

          <section
            hidden={section !== "dicts"}
            className="rounded-xl border border-border bg-card p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-medium text-foreground">Отделы</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  Названия отделов шаблона. Можно добавить отдел.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  patch({
                    departments: [
                      ...current.departments,
                      {
                        code: "",
                        name: "",
                        aliases: [],
                        stageCode: "adjacent",
                      },
                    ],
                  })
                }
              >
                <Plus className="h-4 w-4" />
                Отдел
              </Button>
            </div>
            <div className="mt-3 flex flex-col gap-2">
              {current.departments.map((dept, index) => (
                <div
                  key={`dept-${index}`}
                  className="grid gap-2 rounded-lg border border-border p-2 sm:grid-cols-[7rem_1fr_auto]"
                >
                  <Input
                    value={dept.code}
                    className="h-8"
                    placeholder="Код"
                    aria-label="Код отдела"
                    onChange={(e) => {
                      const code = e.target.value;
                      patch({
                        departments: current.departments.map((item, i) =>
                          i === index
                            ? {
                                ...item,
                                code,
                                aliases: item.aliases.length
                                  ? item.aliases
                                  : code
                                    ? [code]
                                    : [],
                              }
                            : item,
                        ),
                      });
                    }}
                  />
                  <Input
                    value={dept.name}
                    className="h-8"
                    placeholder="Название"
                    aria-label="Название отдела"
                    onChange={(e) =>
                      patch({
                        departments: current.departments.map((item, i) =>
                          i === index
                            ? { ...item, name: e.target.value }
                            : item,
                        ),
                      })
                    }
                  />
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Удалить отдел"
                    onClick={() =>
                      patch({
                        departments: current.departments.filter(
                          (_, i) => i !== index,
                        ),
                      })
                    }
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                  <Input
                    value={aliasesText(dept.aliases)}
                    className="h-8 sm:col-span-2"
                    placeholder="Синонимы через запятую"
                    aria-label="Синонимы отдела"
                    onChange={(e) =>
                      patch({
                        departments: current.departments.map((item, i) =>
                          i === index
                            ? {
                                ...item,
                                aliases: parseAliases(
                                  e.target.value,
                                  item.code,
                                ),
                              }
                            : item,
                        ),
                      })
                    }
                  />
                  <Select
                    value={dept.stageCode ?? ""}
                    onValueChange={(value) => {
                      if (!value) return;
                      patch({
                        departments: current.departments.map((item, i) =>
                          i === index ? { ...item, stageCode: value } : item,
                        ),
                      });
                    }}
                  >
                    <SelectTrigger className="h-8 w-full">
                      <SelectValue>
                        {current.stages.find(
                          (stage) => stage.code === dept.stageCode,
                        )?.name ?? "Этап не задан"}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {current.stages.map((stage) => (
                        <SelectItem
                          key={stage.code}
                          value={stage.code}
                          label={stage.name}
                        >
                          {stage.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </div>
          </section>

          <section
            hidden={section !== "dicts"}
            className="mt-4 rounded-xl border border-border bg-card p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-medium text-foreground">
                  Типы документов
                </h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  Классификация задач шаблона по типу документа.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  patch({
                    documentTypes: [
                      ...current.documentTypes,
                      { code: "", name: "", aliases: [] },
                    ],
                  })
                }
              >
                <Plus className="h-4 w-4" />
                Тип
              </Button>
            </div>
            <Table
              className="mt-3"
              containerClassName="rounded-lg border border-border"
            >
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 pl-3 text-xs">Код</TableHead>
                  <TableHead className="h-9 text-xs">Название</TableHead>
                  <TableHead className="h-9 text-xs">Синонимы</TableHead>
                  <TableHead className="h-9 w-12 pr-2" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {current.documentTypes.map((item, index) => (
                  <TableRow key={`doc-${index}`}>
                    <TableCell className="pl-3">
                      <Input
                        value={item.code}
                        className="h-8 w-36"
                        onChange={(e) =>
                          patch({
                            documentTypes: current.documentTypes.map(
                              (row, i) =>
                                i === index
                                  ? { ...row, code: e.target.value }
                                  : row,
                            ),
                          })
                        }
                      />
                    </TableCell>
                    <TableCell>
                      <Input
                        value={item.name}
                        className="h-8 min-w-36"
                        onChange={(e) =>
                          patch({
                            documentTypes: current.documentTypes.map(
                              (row, i) =>
                                i === index
                                  ? { ...row, name: e.target.value }
                                  : row,
                            ),
                          })
                        }
                      />
                    </TableCell>
                    <TableCell>
                      <Input
                        value={aliasesText(item.aliases)}
                        className="h-8 min-w-40"
                        onChange={(e) =>
                          patch({
                            documentTypes: current.documentTypes.map(
                              (row, i) =>
                                i === index
                                  ? {
                                      ...row,
                                      aliases: parseAliases(
                                        e.target.value,
                                        row.code,
                                      ),
                                    }
                                  : row,
                            ),
                          })
                        }
                      />
                    </TableCell>
                    <TableCell className="pr-2 text-right">
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label="Удалить тип документа"
                        onClick={() =>
                          patch({
                            documentTypes: current.documentTypes.filter(
                              (_, i) => i !== index,
                            ),
                          })
                        }
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>

          <section
            hidden={section !== "dicts"}
            className="mt-4 rounded-xl border border-border bg-card p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-medium text-foreground">
                  Комплекты и разделы
                </h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  Марки из перечня задач. Используются при определении
                  комплекта.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  patch({
                    kits: [...current.kits, { code: "", name: "" }],
                  })
                }
              >
                <Plus className="h-4 w-4" />
                Комплект
              </Button>
            </div>
            <Input
              value={kitQuery}
              onChange={(e) => setKitQuery(e.target.value)}
              placeholder="Найти комплект"
              className="mt-3 h-8 max-w-xs"
            />
            <Table
              className="mt-3"
              containerClassName="rounded-lg border border-border"
            >
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 pl-3 text-xs">Код</TableHead>
                  <TableHead className="h-9 text-xs">Название</TableHead>
                  <TableHead className="h-9 w-12 pr-2" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleKits.map((kit) => {
                  const index = current.kits.indexOf(kit);
                  return (
                    <TableRow key={`kit-${index}`}>
                      <TableCell className="pl-3">
                        <Input
                          value={kit.code}
                          className="h-8 w-28"
                          onChange={(e) =>
                            patch({
                              kits: current.kits.map((row, i) =>
                                i === index
                                  ? { ...row, code: e.target.value }
                                  : row,
                              ),
                            })
                          }
                        />
                      </TableCell>
                      <TableCell>
                        <Input
                          value={kit.name}
                          className="h-8 min-w-36"
                          onChange={(e) =>
                            patch({
                              kits: current.kits.map((row, i) =>
                                i === index
                                  ? { ...row, name: e.target.value }
                                  : row,
                              ),
                            })
                          }
                        />
                      </TableCell>
                      <TableCell className="pr-2 text-right">
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          aria-label="Удалить комплект"
                          onClick={() =>
                            patch({
                              kits: current.kits.filter((_, i) => i !== index),
                            })
                          }
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </section>

          <section
            hidden={section !== "dicts"}
            className="mt-4 rounded-xl border border-border bg-card p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-medium text-foreground">
                  Этапы графика
                </h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  Этапы календарного плана, которые создаются вместе с графиком.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  patch({
                    stages: [
                      ...current.stages,
                      {
                        code: "",
                        name: "",
                        order: (current.stages.at(-1)?.order ?? 0) + 1,
                      },
                    ],
                  })
                }
              >
                <Plus className="h-4 w-4" />
                Этап
              </Button>
            </div>
            <Table
              className="mt-3"
              containerClassName="rounded-lg border border-border"
            >
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 pl-3 text-xs">Порядок</TableHead>
                  <TableHead className="h-9 text-xs">Код</TableHead>
                  <TableHead className="h-9 text-xs">Название</TableHead>
                  <TableHead className="h-9 w-28 pr-2 text-xs">Сдвиг</TableHead>
                  <TableHead className="h-9 w-12 pr-2" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {current.stages.map((stage, index) => (
                  <TableRow key={`stage-${index}`}>
                    <TableCell className="pl-3 text-muted-foreground">
                      {index + 1}
                    </TableCell>
                    <TableCell>
                      <Input
                        value={stage.code}
                        className="h-8 w-36"
                        onChange={(e) =>
                          patch({
                            stages: current.stages.map((row, i) =>
                              i === index
                                ? { ...row, code: e.target.value }
                                : row,
                            ),
                          })
                        }
                      />
                    </TableCell>
                    <TableCell>
                      <Input
                        value={stage.name}
                        className="h-8 min-w-48"
                        onChange={(e) =>
                          patch({
                            stages: current.stages.map((row, i) =>
                              i === index
                                ? { ...row, name: e.target.value }
                                : row,
                            ),
                          })
                        }
                      />
                    </TableCell>
                    <TableCell>
                      <div className="flex gap-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={index === 0}
                          onClick={() =>
                            patch({
                              stages: moveItem(current.stages, index, -1).map(
                                (row, i) => ({ ...row, order: i + 1 }),
                              ),
                            })
                          }
                        >
                          Выше
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={index === current.stages.length - 1}
                          onClick={() =>
                            patch({
                              stages: moveItem(current.stages, index, 1).map(
                                (row, i) => ({ ...row, order: i + 1 }),
                              ),
                            })
                          }
                        >
                          Ниже
                        </Button>
                      </div>
                    </TableCell>
                    <TableCell className="pr-2 text-right">
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label="Удалить этап"
                        onClick={() =>
                          patch({
                            stages: current.stages
                              .filter((_, i) => i !== index)
                              .map((row, i) => ({ ...row, order: i + 1 })),
                          })
                        }
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>

          <section
            hidden={section !== "links"}
            className="rounded-xl border border-border bg-card p-4"
          >
            <h3 className="text-sm font-medium text-foreground">
              Шаблоны стадий
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Последовательность внутри отдела и шаблон межотделового задания.
              Генерация связей берёт порядок шагов отсюда.
            </p>
            <div className="mt-3 flex flex-col gap-4">
              {current.stageTemplates.map((template, templateIndex) => (
                <StageTemplateEditor
                  key={`${template.code}-${templateIndex}`}
                  template={template}
                  onChange={(next) =>
                    patch({
                      stageTemplates: current.stageTemplates.map((item, i) =>
                        i === templateIndex ? next : item,
                      ),
                    })
                  }
                />
              ))}
            </div>
          </section>
        </div>
      </Tabs>
    </div>
  );
}

function StageTemplateEditor({
  template,
  onChange,
}: {
  template: ScheduleStageTemplate;
  onChange: (next: ScheduleStageTemplate) => void;
}) {
  return (
    <div className="rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Input
          value={template.name}
          className="h-8 max-w-xs"
          onChange={(e) => onChange({ ...template, name: e.target.value })}
        />
        {template.kind === "document" ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              onChange({
                ...template,
                steps: [
                  ...template.steps,
                  {
                    code: `step_${template.steps.length + 1}`,
                    name: "",
                    taskTypes: [],
                    documentTypes: [],
                    namePatterns: [],
                  },
                ],
              })
            }
          >
            <Plus className="h-4 w-4" />
            Шаг
          </Button>
        ) : null}
      </div>
      <ol className="mt-3 space-y-2">
        {template.steps.map((step, index) => (
          <li
            key={`${step.code}-${index}`}
            className="rounded-md bg-muted/40 p-2"
          >
            <div className="grid gap-2 sm:grid-cols-[2rem_1fr_auto]">
              <span className="pt-1.5 text-xs text-muted-foreground">
                {index + 1}.
              </span>
              <Input
                value={step.name}
                className="h-8"
                placeholder="Название шага"
                onChange={(e) =>
                  onChange({
                    ...template,
                    steps: template.steps.map((row, i) =>
                      i === index ? { ...row, name: e.target.value } : row,
                    ),
                  })
                }
              />
              {template.kind === "document" ? (
                <div className="flex gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={index === 0}
                    onClick={() =>
                      onChange({
                        ...template,
                        steps: moveItem(template.steps, index, -1),
                      })
                    }
                  >
                    Выше
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={index === template.steps.length - 1}
                    onClick={() =>
                      onChange({
                        ...template,
                        steps: moveItem(template.steps, index, 1),
                      })
                    }
                  >
                    Ниже
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Удалить шаг"
                    onClick={() =>
                      onChange({
                        ...template,
                        steps: template.steps.filter((_, i) => i !== index),
                      })
                    }
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <span className="self-center text-xs text-muted-foreground">
                  {step.code === "issue"
                    ? "Задача «Подготовка задания»"
                    : step.code === "accept"
                      ? "Приём отделом-получателем"
                      : "Старт задач смежника"}
                </span>
              )}
            </div>
            {template.kind === "document" ? (
              <div className="mt-2 grid gap-2 sm:grid-cols-3 sm:pl-8">
                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  Тип документа
                  <Input
                    value={aliasesText(step.documentTypes)}
                    className="h-8"
                    placeholder="не задан"
                    onChange={(e) =>
                      onChange({
                        ...template,
                        steps: template.steps.map((row, i) =>
                          i === index
                            ? {
                                ...row,
                                documentTypes: parseAliases(e.target.value, ""),
                              }
                            : row,
                        ),
                      })
                    }
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  Тип задачи
                  <Input
                    value={step.taskTypes
                      .map(
                        (type) =>
                          SCHEDULE_TASK_TYPE_LABELS[type as ScheduleTaskType] ??
                          type,
                      )
                      .join(", ")}
                    className="h-8"
                    placeholder="не задан"
                    onChange={(e) => {
                      const tokens = parseAliases(e.target.value, "");
                      const taskTypes = tokens.map((token) => {
                        const byLabel = SCHEDULE_TASK_TYPES.find(
                          (type) =>
                            SCHEDULE_TASK_TYPE_LABELS[type].toLocaleLowerCase(
                              "ru",
                            ) === token.toLocaleLowerCase("ru"),
                        );
                        return byLabel ?? token;
                      });
                      onChange({
                        ...template,
                        steps: template.steps.map((row, i) =>
                          i === index ? { ...row, taskTypes } : row,
                        ),
                      });
                    }}
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  Фрагмент названия
                  <Input
                    value={aliasesText(step.namePatterns)}
                    className="h-8"
                    placeholder="не задан"
                    onChange={(e) =>
                      onChange({
                        ...template,
                        steps: template.steps.map((row, i) =>
                          i === index
                            ? {
                                ...row,
                                namePatterns: parseAliases(e.target.value, ""),
                              }
                            : row,
                        ),
                      })
                    }
                  />
                </label>
              </div>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
