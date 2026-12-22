import { useMemo, useState } from "react";
import { FileUp, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { todayIsoDate } from "@/shared/lib/business-days";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import {
  SCHEDULE_TASK_TYPE_LABELS,
  SCHEDULE_TASK_TYPES,
} from "../model/catalog";
import {
  classificationRate,
  parseDepartmentTasksCsv,
  parseDepartmentTasksXlsx,
} from "../model/parse-department-tasks";
import { blankScheduleSettings } from "../model/settings";
import type { ScheduleImportRow } from "../model/types";
import { commitProjectScheduleImport } from "../api/schedule-api";
import { fetchScheduleSettings } from "../api/schedule-settings-api";
import { useAsyncValue } from "@/shared/hooks/use-async-value";

export function ScheduleImportWizard({
  projectEntityId,
  projectRecordId,
  onImported,
  onCancel,
}: {
  projectEntityId: string;
  projectRecordId: string;
  onImported: () => void;
  onCancel?: () => void;
}) {
  const [rows, setRows] = useState<ScheduleImportRow[]>([]);
  const [startDate, setStartDate] = useState(todayIsoDate());
  const [busy, setBusy] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const settingsLoad = useAsyncValue(() => fetchScheduleSettings(), []);
  const settings =
    settingsLoad.status === "ready"
      ? settingsLoad.value
      : blankScheduleSettings();

  const rate = useMemo(() => classificationRate(rows), [rows]);
  const unknownDepartments = useMemo(
    () =>
      [
        ...new Set(
          rows
            .filter(
              (row) =>
                !settings.departments.some(
                  (dept) => dept.code === row.departmentCode,
                ),
            )
            .map((row) => row.departmentName || row.departmentCode),
        ),
      ],
    [rows, settings.departments],
  );

  const onFile = async (file: File | null) => {
    if (!file) return;
    setBusy(true);
    try {
      const lower = file.name.toLowerCase();
      let next: ScheduleImportRow[] = [];
      if (lower.endsWith(".csv") || lower.endsWith(".txt")) {
        next = parseDepartmentTasksCsv(await file.text(), settings);
      } else if (lower.endsWith(".xlsx") || lower.endsWith(".xls")) {
        next = parseDepartmentTasksXlsx(await file.arrayBuffer(), settings);
      } else {
        toast.error("Поддерживаются XLSX и CSV. PDF — в следующем релизе.");
        return;
      }
      if (next.length === 0) {
        toast.error("В файле не найдено задач отделов");
        return;
      }
      setRows(next);
      setFileName(file.name);
      toast.success(`Распознано задач: ${next.length}`);
    } catch (error) {
      console.error(error);
      toast.error("Не удалось разобрать файл");
    } finally {
      setBusy(false);
    }
  };

  const updateRow = (index: number, patch: Partial<ScheduleImportRow>) => {
    setRows((prev) =>
      prev.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );
  };

  const commit = async () => {
    if (rows.length === 0) return;
    setBusy(true);
    try {
      const result = await commitProjectScheduleImport({
        projectEntityId,
        projectRecordId,
        rows,
        startDate,
        replace: true,
      });
      toast.success(`Импортировано задач: ${result.created}`);
      onImported();
    } catch (error) {
      console.error(error);
      toast.error(
        error instanceof Error ? error.message : "Ошибка импорта графика",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 rounded-xl border border-border bg-card p-4">
      <div>
        <h3 className="text-base font-medium text-foreground">
          Импорт перечня задач отделов
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          Загрузите XLSX/CSV («Задачи отделов»), проверьте разбор и подтвердите
          импорт. Связи строятся на шаге «Сгенерировать график».
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-sm hover:bg-muted/40">
          <FileUp className="h-4 w-4 text-muted-foreground" />
          <span>{fileName ?? "Выбрать файл"}</span>
          <input
            type="file"
            accept=".xlsx,.xls,.csv,.txt"
            className="hidden"
            disabled={busy}
            onChange={(event) => {
              void onFile(event.target.files?.[0] ?? null);
              event.target.value = "";
            }}
          />
        </label>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">Старт проекта</span>
          <Input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="w-40"
          />
        </div>
        {rows.length > 0 ? (
          <p className="text-sm text-muted-foreground">
            Строк: {rows.length} · классификация:{" "}
            {Math.round(rate * 100)}%
          </p>
        ) : null}
      </div>

      {unknownDepartments.length > 0 ? (
        <p className="text-sm text-amber-700 dark:text-amber-400">
          Неизвестные отделы: {unknownDepartments.join(", ")}. Укажите отдел из
          справочника или добавьте его в настройках графика.
        </p>
      ) : null}

      {rows.length > 0 ? (
        <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border">
          <table className="w-full min-w-[900px] border-collapse text-left text-sm">
            <thead className="sticky top-0 bg-muted/80 backdrop-blur">
              <tr className="border-b border-border text-xs text-muted-foreground">
                <th className="px-2 py-2 font-medium">Отдел</th>
                <th className="px-2 py-2 font-medium">Задача</th>
                <th className="px-2 py-2 font-medium">Тип</th>
                <th className="px-2 py-2 font-medium">Документ</th>
                <th className="px-2 py-2 font-medium">Комплект</th>
                <th className="px-2 py-2 font-medium">Уверенность</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr
                  key={`${row.departmentCode}:${row.name}:${index}`}
                  className="border-b border-border/70"
                >
                  <td className="px-2 py-1.5 align-top">
                    <Select
                      value={
                        settings.departments.some(
                          (d) => d.code === row.departmentCode,
                        )
                          ? row.departmentCode
                          : ""
                      }
                      onValueChange={(value) => {
                        if (!value) return;
                        const dept = settings.departments.find(
                          (d) => d.code === value,
                        );
                        updateRow(index, {
                          departmentCode: value,
                          departmentName: dept?.name ?? value,
                        });
                      }}
                    >
                      <SelectTrigger className="h-8 w-28">
                        <SelectValue>
                          {row.departmentName || row.departmentCode}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {settings.departments.map((dept) => (
                          <SelectItem
                            key={dept.code}
                            value={dept.code}
                            label={dept.name}
                          >
                            {dept.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </td>
                  <td className="px-2 py-1.5 align-top">
                    <Input
                      value={row.name}
                      onChange={(e) =>
                        updateRow(index, { name: e.target.value })
                      }
                      className="h-8 min-w-[220px]"
                    />
                  </td>
                  <td className="px-2 py-1.5 align-top">
                    <Select
                      value={row.taskType}
                      onValueChange={(value) => {
                        if (!value) return;
                        updateRow(index, {
                          taskType: value as ScheduleImportRow["taskType"],
                          confidence: 1,
                        });
                      }}
                    >
                      <SelectTrigger className="h-8 min-w-[11rem] w-auto">
                        <SelectValue>
                          {SCHEDULE_TASK_TYPE_LABELS[row.taskType]}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {SCHEDULE_TASK_TYPES.map((type) => (
                          <SelectItem
                            key={type}
                            value={type}
                            label={SCHEDULE_TASK_TYPE_LABELS[type]}
                          >
                            {SCHEDULE_TASK_TYPE_LABELS[type]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </td>
                  <td className="px-2 py-1.5 align-top">
                    <Select
                      value={row.documentType}
                      onValueChange={(value) => {
                        if (!value) return;
                        updateRow(index, {
                          documentType:
                            value as ScheduleImportRow["documentType"],
                        });
                      }}
                    >
                      <SelectTrigger className="h-8 w-36">
                        <SelectValue>{row.documentType}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {settings.documentTypes.map((type) => (
                          <SelectItem
                            key={type.code}
                            value={type.code}
                            label={type.name}
                          >
                            {type.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </td>
                  <td className="px-2 py-1.5 align-top">
                    <Input
                      value={row.kitCode ?? ""}
                      onChange={(e) =>
                        updateRow(index, {
                          kitCode: e.target.value || null,
                        })
                      }
                      className="h-8 w-24"
                    />
                  </td>
                  <td className="px-2 py-1.5 align-top text-muted-foreground">
                    {Math.round(row.confidence * 100)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
          Загрузите эталонный файл задач отделов, чтобы увидеть предпросмотр.
        </div>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        {onCancel ? (
          <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
            Отмена
          </Button>
        ) : null}
        <Button
          type="button"
          onClick={() => void commit()}
          disabled={busy || rows.length === 0}
        >
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          Импортировать в график
        </Button>
      </div>
    </div>
  );
}
