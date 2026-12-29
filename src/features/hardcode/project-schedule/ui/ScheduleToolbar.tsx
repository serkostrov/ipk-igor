import { Pencil } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";

export type ScheduleViewMode = "gantt" | "matrix";

export function ScheduleToolbar({
  canEdit,
  mode,
  onModeChange,
  hasWorkItems,
  onEditClick,
}: {
  canEdit: boolean;
  mode: ScheduleViewMode;
  onModeChange: (mode: ScheduleViewMode) => void;
  hasWorkItems: boolean;
  onEditClick: () => void;
}) {
  return (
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
        <Button type="button" size="sm" onClick={onEditClick}>
          <Pencil className="mr-1.5 h-4 w-4" />
          Редактировать график
        </Button>
      ) : null}
    </div>
  );
}
