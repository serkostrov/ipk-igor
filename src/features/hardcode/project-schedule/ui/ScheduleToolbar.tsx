import { useState } from "react";
import { GitBranch } from "lucide-react";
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

export type ScheduleViewMode = "gantt" | "matrix";

export function ScheduleToolbar({
  canEdit,
  mode,
  onModeChange,
  hasWorkItems,
  onRebuildClick,
}: {
  canEdit: boolean;
  mode: ScheduleViewMode;
  onModeChange: (mode: ScheduleViewMode) => void;
  hasWorkItems: boolean;
  onRebuildClick: () => void;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);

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

        {canEdit && hasWorkItems ? (
          <Button
            type="button"
            size="sm"
            onClick={() => setConfirmOpen(true)}
          >
            <GitBranch className="mr-1.5 h-4 w-4" />
            Создать график
          </Button>
        ) : null}
      </div>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Создать график заново?</DialogTitle>
            <DialogDescription>
              Текущие задачи и связи будут заменены новым графиком по шаблону.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setConfirmOpen(false)}
            >
              Отмена
            </Button>
            <Button
              type="button"
              onClick={() => {
                setConfirmOpen(false);
                onRebuildClick();
              }}
            >
              Создать график
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
