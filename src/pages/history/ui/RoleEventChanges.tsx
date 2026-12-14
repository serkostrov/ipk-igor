import { useState } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  describeRoleChanges,
  parseRoleSnapshot,
  useRoles,
} from "@/entities/access";
import { SchemaChangeList, useEntityConfig } from "@/entities/entity";
import { useMenuConfig } from "@/entities/menu";
import { fetchRoleEventSnapshots, type RoleEvent } from "@/entities/history";

function RoleDetails({ event }: { event: RoleEvent }) {
  const { id } = event;
  const { entities } = useEntityConfig();
  const { entries: menuEntries } = useMenuConfig();
  const roles = useRoles();

  const result = useAsyncValue(async () => {
    const { before, after } = await fetchRoleEventSnapshots(id);
    const previous = parseRoleSnapshot(before);
    const current = parseRoleSnapshot(after);
    if (!previous || !current) {
      throw new Error("Не удалось прочитать снимок роли");
    }
    return describeRoleChanges(previous, current, {
      entities,
      menuEntries,
      roles,
    });
  }, [id, entities, menuEntries, roles]);

  if (result.status === "loading") {
    return <p className="text-muted-foreground">Загрузка…</p>;
  }
  if (result.status === "error") {
    return (
      <p className="text-destructive">Не удалось загрузить историю изменений</p>
    );
  }
  return result.value.length ? (
    <SchemaChangeList items={result.value} />
  ) : (
    <p className="text-muted-foreground">Нет подробностей</p>
  );
}

export function RoleEventChanges({ event }: { event: RoleEvent }) {
  const [expanded, setExpanded] = useState(false);
  const labels = {
    insert: "Создание роли",
    update: "Изменение настроек",
    delete: "Удаление роли",
  };

  return (
    <div className="space-y-1">
      {event.hasDetails ? (
        <details onToggle={(e) => setExpanded(e.currentTarget.open)}>
          <summary className="cursor-pointer text-primary">
            {labels[event.action]}
          </summary>
          {expanded && (
            <div className="mt-2">
              <RoleDetails event={event} />
            </div>
          )}
        </details>
      ) : (
        <span>{labels[event.action]}</span>
      )}
    </div>
  );
}
