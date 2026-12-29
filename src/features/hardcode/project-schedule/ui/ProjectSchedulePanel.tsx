import { useCallback, useState } from "react";
import { toast } from "sonner";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Loader } from "@/shared/ui/loader";
import type { ProjectGanttComparison } from "../../project-gantt/model/contracts";
import { ProjectGanttView } from "../../project-gantt/ui/ProjectGanttView";
import {
  fetchProjectScheduleSlice,
  reorderProjectScheduleWorkItem,
} from "../api/schedule-api";
import { DependencyMatrix } from "./DependencyMatrix";
import { ScheduleBuildWizard } from "./ScheduleBuildWizard";
import { ScheduleTaskEditDialog } from "./ScheduleTaskEditDialog";
import { ScheduleToolbar, type ScheduleViewMode } from "./ScheduleToolbar";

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
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardKey, setWizardKey] = useState(0);
  const [reloadToken, setReloadToken] = useState(0);
  const [editingWorkItemId, setEditingWorkItemId] = useState<string | null>(
    null,
  );

  const reload = useCallback(() => {
    setReloadToken((value) => value + 1);
  }, []);

  const openWizard = () => {
    setWizardKey((value) => value + 1);
    setWizardOpen(true);
  };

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
        error instanceof Error ? error.message : "Не удалось загрузить график",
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
  const editingWorkItem =
    editingWorkItemId == null
      ? null
      : (workItems.find((item) => item.id === editingWorkItemId) ?? null);

  if (sliceValue.status === "loading" && !comparison) {
    return <Loader block label="Загрузка графика…" />;
  }

  if (!comparison) {
    return (
      <div className="px-6 py-12 text-center text-sm text-muted-foreground">
        Не удалось загрузить график проекта.
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {hasWorkItems ? (
        <div className="flex flex-col gap-3 p-3">
          <ScheduleToolbar
            canEdit={canEdit}
            mode={mode}
            onModeChange={setMode}
            hasWorkItems={hasWorkItems}
            onEditClick={openWizard}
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
              onWorkItemActivate={
                canEdit
                  ? (workItemId) => setEditingWorkItemId(workItemId)
                  : undefined
              }
              onWorkItemReorder={
                canEdit
                  ? async (workItemId, direction) => {
                      try {
                        await reorderProjectScheduleWorkItem({
                          projectEntityId,
                          projectRecordId,
                          workItemId,
                          direction,
                        });
                        reload();
                      } catch (error) {
                        toast.error(
                          error instanceof Error
                            ? error.message
                            : "Не удалось изменить порядок",
                        );
                      }
                    }
                  : undefined
              }
              onChanged={reload}
            />
          )}
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
          <div className="flex flex-col gap-1.5">
            <p className="text-sm font-medium text-foreground">
              График ещё не создан
            </p>
            <p className="max-w-sm text-sm text-muted-foreground">
              Соберите график по шагам: этапы проекта, отделы, задачи,
              длительности и связи. Затем укажите дату начала проекта.
            </p>
          </div>
          {canEdit ? (
            <Button type="button" size="sm" onClick={openWizard}>
              Создать график
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">
              Недостаточно прав, чтобы создать график.
            </p>
          )}
        </div>
      )}

      <Dialog open={wizardOpen} onOpenChange={setWizardOpen}>
        <DialogContent
          showCloseButton
          className="flex h-[min(92dvh,56rem)] w-[min(96vw,76rem)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
        >
          <DialogHeader className="border-b border-border px-5 py-4">
            <DialogTitle>
              {hasWorkItems ? "Редактировать график" : "Создать график"}
            </DialogTitle>
            <DialogDescription>
              {hasWorkItems
                ? "Данные текущего графика уже подставлены. Можно изменить этапы, задачи, длительности и связи, затем сохранить."
                : "Этапы проекта, затем отделы и задачи. Длительности и связи берутся из шаблона и их можно поправить."}
            </DialogDescription>
          </DialogHeader>
          <ScheduleBuildWizard
            key={wizardKey}
            projectEntityId={projectEntityId}
            projectRecordId={projectRecordId}
            mode={hasWorkItems ? "edit" : "create"}
            onCancel={() => setWizardOpen(false)}
            onGenerated={() => {
              setWizardOpen(false);
              setMode("gantt");
              reload();
            }}
          />
        </DialogContent>
      </Dialog>

      {editingWorkItem ? (
        <ScheduleTaskEditDialog
          open
          projectEntityId={projectEntityId}
          projectRecordId={projectRecordId}
          snapshot={comparison.fact}
          workItem={editingWorkItem}
          onOpenChange={(open) => {
            if (!open) setEditingWorkItemId(null);
          }}
          onSaved={reload}
        />
      ) : null}
    </div>
  );
}
