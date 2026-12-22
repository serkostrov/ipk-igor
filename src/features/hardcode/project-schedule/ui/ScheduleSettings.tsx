import { useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { notifyError } from "@/shared/lib/notify";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Chip } from "@/shared/ui/chip";
import { Input } from "@/shared/ui/input";
import { Loader } from "@/shared/ui/loader";
import {
  SCHEDULE_TASK_TYPE_LABELS,
  SCHEDULE_TASK_TYPES,
  type ScheduleTaskType,
} from "../model/catalog";
import {
  blankScheduleSettings,
  type ScheduleSettingsConfig,
} from "../model/settings";
import {
  fetchScheduleSettings,
  saveScheduleSettings,
  validateScheduleSettings,
  type ScheduleSettingsIssue,
} from "../api/schedule-settings-api";

export function ScheduleSettings({ leading }: { leading?: ReactNode }) {
  const [draft, setDraft] = useState<ScheduleSettingsConfig | null>(null);
  const [baseline, setBaseline] = useState<ScheduleSettingsConfig | null>(null);
  const [issues, setIssues] = useState<ScheduleSettingsIssue[]>([]);
  const [saving, setSaving] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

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

  const dirty = useMemo(() => {
    if (!draft || !baseline) return false;
    return JSON.stringify(draft) !== JSON.stringify(baseline);
  }, [draft, baseline]);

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
    setSaving(true);
    try {
      await saveScheduleSettings(draft);
      toast.success("Настройки графика сохранены");
      setReloadToken((value) => value + 1);
    } catch (error) {
      notifyError("Не удалось сохранить настройки графика", error);
    } finally {
      setSaving(false);
    }
  };

  const tabs = leading ? (
    <div className="sticky top-0 z-20 -mx-1 flex min-h-9 min-w-0 shrink-0 items-center bg-background px-1 pb-3">
      <div className="min-w-0 flex-1">{leading}</div>
    </div>
  ) : null;

  if (load.status === "loading" && !draft) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {tabs}
        <Loader block label="Загрузка настроек графика…" />
      </div>
    );
  }

  if (load.status === "error" && !draft) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {tabs}
        <Alert variant="destructive">
          Не удалось загрузить настройки графика. Проверьте, что миграция
          `schedule_settings` применена.
        </Alert>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-6">
      {tabs}

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-foreground">График</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Справочники и типовые длительности для импорта перечня задач отделов
            и генерации связей. Без хардкода ID сущностей — конфиг в{" "}
            <code className="text-xs">schedule_settings</code>.
          </p>
        </div>
        <Button type="button" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? "Сохранение…" : "Сохранить"}
        </Button>
      </div>

      {issues.length > 0 ? (
        <Alert variant="destructive">
          Проблемы конфигурации:{" "}
          {issues.map((issue) => issue.path).join(", ")}
        </Alert>
      ) : (
        <Alert variant="info">Конфигурация валидна.</Alert>
      )}

      <section className="rounded-xl border border-border bg-card p-4">
        <h3 className="text-sm font-medium text-foreground">Параметры генерации</h3>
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
                setDraft({
                  ...current,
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
                setDraft({
                  ...current,
                  rdToPdLagBusinessDays: Math.trunc(Number(e.target.value) || 0),
                })
              }
            />
          </label>
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card p-4">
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

      <section className="rounded-xl border border-border bg-card p-4">
        <h3 className="text-sm font-medium text-foreground">Отделы</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Сопоставление при импорте файла задач (включая aliases).
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {current.departments.map((dept) => (
            <Chip key={dept.code} className="cursor-default hover:bg-transparent">
              {dept.code}
              {dept.aliases.length > 1
                ? ` (${dept.aliases.filter((a) => a !== dept.code).join(", ")})`
                : ""}
            </Chip>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card p-4">
        <h3 className="text-sm font-medium text-foreground">Этапы шаблона</h3>
        <ol className="mt-3 space-y-1.5 text-sm text-foreground">
          {current.stages.map((stage) => (
            <li key={stage.code} className="flex gap-2">
              <span className="w-6 text-muted-foreground">{stage.order}.</span>
              <span>{stage.name}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
