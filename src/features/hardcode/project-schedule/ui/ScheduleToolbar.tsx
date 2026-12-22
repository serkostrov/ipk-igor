import { useState } from "react";
import { GitBranch, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { generateProjectScheduleLinks } from "../api/schedule-api";

export type ScheduleViewMode = "gantt" | "matrix";

export function ScheduleToolbar({
  projectEntityId,
  projectRecordId,
  canEdit,
  mode,
  onModeChange,
  hasWorkItems,
  hasAutoLinks,
  onImportClick,
  onChanged,
}: {
  projectEntityId: string;
  projectRecordId: string;
  canEdit: boolean;
  mode: ScheduleViewMode;
  onModeChange: (mode: ScheduleViewMode) => void;
  hasWorkItems: boolean;
  hasAutoLinks: boolean;
  onImportClick: () => void;
  onChanged: () => void;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const runGenerate = async (regenerate: boolean) => {
    setBusy(true);
    try {
      const result = await generateProjectScheduleLinks({
        projectEntityId,
        projectRecordId,
        regenerate,
      });
      toast.success(`Создано автосвязей: ${result.linksCreated}`);
      setConfirmOpen(false);
      onChanged();
    } catch (error) {
      console.error(error);
      toast.error(
        error instanceof Error ? error.message : "Ошибка генерации связей",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          value={mode}
          onValueChange={(value) =>
            onModeChange(value === "matrix" ? "matrix" : "gantt")
          }
        >
          <TabsList>
            <TabsTrigger value="gantt">Гант</TabsTrigger>
            <TabsTrigger value="matrix" disabled={!hasWorkItems}>
              Матрица связей
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="flex flex-wrap items-center gap-2">
          {canEdit ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onImportClick}
            >
              <Upload className="mr-1.5 h-4 w-4" />
              Импорт перечня
            </Button>
          ) : null}
          {canEdit && hasWorkItems ? (
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => {
                if (hasAutoLinks) setConfirmOpen(true);
                else void runGenerate(false);
              }}
            >
              {busy ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <GitBranch className="mr-1.5 h-4 w-4" />
              )}
              Сгенерировать график
            </Button>
          ) : null}
        </div>
      </div>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Перегенерировать связи?</DialogTitle>
            <DialogDescription>
              Автосвязи по правилам будут пересозданы. Ручные связи сохранятся.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setConfirmOpen(false)}
              disabled={busy}
            >
              Отмена
            </Button>
            <Button
              type="button"
              disabled={busy}
              onClick={() => void runGenerate(true)}
            >
              Перегенерировать
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
