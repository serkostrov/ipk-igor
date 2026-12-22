import { useMemo } from "react";
import { useCurrentRole } from "@/entities/access";
import type { Entity, EntityRecord } from "@/entities/entity";
import { ProjectSchedulePanel } from "../../project-schedule";
import { resolveProjectGanttVisibility } from "../model/visibility";

/**
 * Project «График» tab: schedule module (import → generate → Gantt/matrix)
 * backed by project_work_items + RPC (ТЗ R1).
 */
export function ProjectGanttHardcodeSlot({
  entity,
  record,
  readOnly = false,
}: {
  entity: Entity;
  record: EntityRecord;
  readOnly?: boolean;
  onOpenRelation?: (entityId: string, recordId: string) => void;
}) {
  const role = useCurrentRole();
  const visibility = useMemo(
    () => resolveProjectGanttVisibility(role, entity.id),
    [entity.id, role],
  );

  const canEditSchedule = visibility.canEditSchedule && !readOnly;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ProjectSchedulePanel
        projectEntityId={entity.id}
        projectRecordId={record.id}
        canEdit={canEditSchedule}
        scopeDepartmentId={visibility.scopeDepartmentId}
      />
    </div>
  );
}
