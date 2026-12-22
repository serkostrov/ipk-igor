import { useCallback, useState } from "react";
import { toast } from "sonner";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { Loader } from "@/shared/ui/loader";
import type { ProjectGanttComparison } from "../../project-gantt/model/contracts";
import { ProjectGanttView } from "../../project-gantt/ui/ProjectGanttView";
import { fetchProjectScheduleSlice } from "../api/schedule-api";
import { DependencyMatrix } from "./DependencyMatrix";
import { ScheduleImportWizard } from "./ScheduleImportWizard";
import {
  ScheduleToolbar,
  type ScheduleViewMode,
} from "./ScheduleToolbar";

export function ProjectSchedulePanel({
  projectEntityId,
  projectRecordId,
  canEdit,
  scopeDepartmentId = null,
}: {
  projectEntityId: string;
  projectRecordId: string;
  canEdit: boolean;
  scopeDepartmentId?: string | null;
}) {
  const [mode, setMode] = useState<ScheduleViewMode>("gantt");
  /** Explicit import wizard; null = follow empty-schedule default. */
  const [importOverride, setImportOverride] = useState<boolean | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const reload = useCallback(() => {
    setReloadToken((value) => value + 1);
  }, []);

  const sliceValue = useAsyncValue(async () => {
    void reloadToken;
    try {
      return await fetchProjectScheduleSlice({
        projectEntityId,
        projectRecordId,
        scopeDepartmentId,
        canEditSchedule: canEdit,
      });
    } catch (error) {
      console.error(error);
      toast.error(
        error instanceof Error
          ? error.message
          : "Не удалось загрузить график",
      );
      return null;
    }
  }, [
    projectEntityId,
    projectRecordId,
    scopeDepartmentId,
    canEdit,
    reloadToken,
  ]);

  const comparison: ProjectGanttComparison | null =
    sliceValue.status === "ready" ? sliceValue.value : null;
  const workItems = comparison?.fact.workItems ?? [];
  const hasWorkItems = workItems.length > 0;
  const hasAutoLinks = (comparison?.fact.dependencies ?? []).some(
    (dep) => dep.source === "auto_rule",
  );
  const showImport =
    importOverride ?? (!hasWorkItems && canEdit && sliceValue.status === "ready");

  if (sliceValue.status === "loading" && !comparison) {
    return <Loader block label="Загрузка графика…" />;
  }

  if (showImport) {
    return (
      <ScheduleImportWizard
        projectEntityId={projectEntityId}
        projectRecordId={projectRecordId}
        onCancel={
          hasWorkItems ? () => setImportOverride(false) : undefined
        }
        onImported={() => {
          setImportOverride(false);
          setMode("gantt");
          reload();
        }}
      />
    );
  }

  if (!comparison) {
    return (
      <div className="rounded-xl border border-dashed border-border px-5 py-10 text-sm text-muted-foreground">
        Не удалось загрузить график проекта.
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <ScheduleToolbar
        projectEntityId={projectEntityId}
        projectRecordId={projectRecordId}
        canEdit={canEdit}
        mode={mode}
        onModeChange={setMode}
        hasWorkItems={hasWorkItems}
        hasAutoLinks={hasAutoLinks}
        onImportClick={() => setImportOverride(true)}
        onChanged={reload}
      />

      {mode === "matrix" ? (
        <DependencyMatrix
          projectEntityId={projectEntityId}
          projectRecordId={projectRecordId}
          snapshot={comparison.fact}
          canEdit={canEdit}
          onChanged={reload}
        />
      ) : (
        <ProjectGanttView
          comparison={comparison}
          canEdit={false}
          onChanged={reload}
        />
      )}
    </div>
  );
}
