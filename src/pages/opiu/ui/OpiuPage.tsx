import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import {
  DdsMultiFilterSelect,
  OpiuReportTable,
  useOpiuReport,
  validateDdsSettings,
} from "@/features/hardcode";

const OPIU_STATE_STORAGE_KEY = "opiu:state:v1";

type OpiuPageState = {
  year: number;
  legalIds: string[];
};

function defaultOpiuPageState(): OpiuPageState {
  return { year: new Date().getFullYear(), legalIds: [] };
}

function parseStoredOpiuState(value: unknown): OpiuPageState | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<Record<keyof OpiuPageState, unknown>>;
  const year =
    typeof raw.year === "number" &&
    Number.isInteger(raw.year) &&
    raw.year >= 2000 &&
    raw.year <= 2100
      ? raw.year
      : new Date().getFullYear();
  const legalIds = Array.isArray(raw.legalIds)
    ? [
        ...new Set(
          raw.legalIds.filter(
            (item): item is string =>
              typeof item === "string" && item.trim() !== "",
          ),
        ),
      ]
    : [];
  return { year, legalIds };
}

export function OpiuPage() {
  const [state, setState] = useLocalStorageState<OpiuPageState>(
    OPIU_STATE_STORAGE_KEY,
    parseStoredOpiuState,
    defaultOpiuPageState(),
  );
  const { year, legalIds } = state;
  const [collapsedRows, setCollapsedRows] = useState(() => new Set<string>());
  const {
    report,
    legalEntities,
    hasActsEntity,
    hasDdsEntity,
    hasArticlesEntity,
  } = useOpiuReport(year, legalIds);

  const configIssues = useAsyncValue(() => validateDdsSettings(), []);
  const configBroken =
    configIssues.status === "ready" && configIssues.value.length > 0;

  function toggleCollapsed(key: string) {
    setCollapsedRows((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const missing: string[] = [];
  if (!hasActsEntity) missing.push("Акты");
  if (!hasDdsEntity) missing.push("ДДС");
  if (!hasArticlesEntity) missing.push("Статьи ДДС");

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-6">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">ОПиУ</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Отчёт о прибылях и убытках
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {legalEntities.length > 1 ? (
            <DdsMultiFilterSelect
              label="Юрлицо"
              values={legalIds}
              options={legalEntities}
              onChange={(next) =>
                setState((prev) => ({ ...prev, legalIds: next }))
              }
            />
          ) : null}
          <div className="flex items-center gap-1">
            <Button
              size="icon"
              variant="outline"
              className="size-8"
              onClick={() =>
                setState((prev) => ({ ...prev, year: prev.year - 1 }))
              }
              title="Предыдущий год"
            >
              <ChevronLeft className="size-4" />
            </Button>
            <div className="flex h-8 min-w-20 items-center justify-center rounded-md border border-border bg-card px-3 text-sm font-medium">
              {year}
            </div>
            <Button
              size="icon"
              variant="outline"
              className="size-8"
              onClick={() =>
                setState((prev) => ({ ...prev, year: prev.year + 1 }))
              }
              title="Следующий год"
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>
      </div>

      {configBroken ? (
        <Alert title="Отчёт недоступен">
          Настройки ДДС содержат ошибки — отчёт скрыт, чтобы не показывать
          неверные данные. Исправьте их в разделе «Настройки → ДДС».
        </Alert>
      ) : (
        <>
          {missing.length > 0 ? (
            <Alert variant="info" icon={null}>
              Не найдены сущности: {missing.join(", ")}. Соответствующие строки
              отчёта будут пустыми.
            </Alert>
          ) : null}

          <OpiuReportTable
            report={report}
            year={year}
            collapsedRows={collapsedRows}
            onToggleCollapsed={toggleCollapsed}
          />
        </>
      )}
    </div>
  );
}
