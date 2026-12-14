import { useState } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  canEntity,
  readVisibleEntityRecords,
  useCurrentRole,
  useRoles,
} from "@/entities/access";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { DatePicker } from "@/shared/ui/date-picker";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { addCalendarDays, todayIsoDate } from "@/shared/lib/business-days";
import type { HistoryPathTab } from "@/shared/lib/navigation";
import {
  getRelationRecordOptions,
  getEntityDisplayName,
  getSystemUsersEntity,
  RelationSelect,
  serializeEntityRelationIds,
  parseEntityRelationIds,
  useEntityConfig,
  useEntityValueContext,
  usePageRecordScope,
} from "@/entities/entity";
import { RecordHistoryTable } from "./RecordHistoryTable";
import { EntityHistoryTable } from "./EntityHistoryTable";
import { RoleHistoryTable } from "./RoleHistoryTable";

const ALL = "__all__";

function FilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ id: string; label: string }>;
  onChange: (value: string) => void;
}) {
  const selected = options.find((option) => option.id === value);
  return (
    <Select
      value={value || ALL}
      onValueChange={(next) => {
        if (next == null) return;
        onChange(String(next) === ALL ? "" : String(next));
      }}
    >
      <SelectTrigger className="h-9 w-48" aria-label={label}>
        <SelectValue>
          <span className="truncate">
            <span className="text-muted-foreground">{label}:</span>{" "}
            {selected?.label ?? "все"}
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>Все</SelectItem>
        {options.map((option) => (
          <SelectItem key={option.id} value={option.id}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

type HistoryPageProps = {
  tab?: HistoryPathTab;
  onSelectTab?: (tab: HistoryPathTab) => void;
  onOpenRecord?: (entityId: string, recordId: string) => void;
};

export function HistoryPage({
  tab,
  onSelectTab,
  onOpenRecord,
}: HistoryPageProps) {
  const { entities } = useEntityConfig();
  const valueContext = useEntityValueContext();
  const role = useCurrentRole();
  const roles = useRoles();
  const today = todayIsoDate();
  const [from, setFrom] = useState(() => addCalendarDays(today, -30));
  const [to, setTo] = useState(today);
  const [userRecordId, setUserRecordId] = useState("");
  const [entityId, setEntityId] = useState("");
  const [roleId, setRoleId] = useState("");
  const kind: HistoryPathTab = tab ?? "record";
  const [recordId, setRecordId] = useState("");

  const users = getSystemUsersEntity(entities);
  const actorId =
    (users
      ? valueContext
          .getRecords(users.id)
          .find((record) => record.id === userRecordId)
      : undefined
    )?.authUserId ?? undefined;
  const entity = entities.find((item) => item.id === entityId);
  const readableEntities = entities.filter((item) =>
    canEntity(role, item.id, "read"),
  );
  const userOptions = useAsyncValue(async () => {
    if (!users || !canEntity(role, users.id, "read")) return [];
    const visible = await readVisibleEntityRecords(users);
    const ids = new Set(visible.map((record) => record.id));
    return getRelationRecordOptions(users).filter((option) =>
      ids.has(option.id),
    );
  }, [role, users]);
  const recordOptions = useAsyncValue(async () => {
    if (!entity || !canEntity(role, entity.id, "read")) return [];
    const visible = await readVisibleEntityRecords(entity);
    const ids = new Set(visible.map((record) => record.id));
    return getRelationRecordOptions(entity).filter((option) =>
      ids.has(option.id),
    );
  }, [entity, role]);
  // Load records for the filtered entity (+ Users for actor names). Events
  // referencing other entities fall back to id-priming via the value context.
  usePageRecordScope([entityId, users?.id ?? ""]);
  if (userOptions.status === "error") throw userOptions.error;
  if (recordOptions.status === "error") throw recordOptions.error;
  const query = { from, to, actorId, entityId: entityId || undefined };
  const roleQuery = { from, to, actorId, roleId: roleId || undefined };
  const hasFilters = Boolean(
    userRecordId || (kind === "role" ? roleId : entityId || recordId),
  );

  return (
    <Tabs
      value={kind}
      onValueChange={(next) => {
        if (next === "entity" || next === "record" || next === "role") {
          onSelectTab?.(next);
          setRecordId("");
        }
      }}
      className="min-h-0 flex-1 gap-3 overflow-hidden p-8"
    >
      <div className="flex shrink-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          История изменений
        </h1>
        <p className="text-sm text-muted-foreground">
          Кто, когда и что поменял в записях, сущностях и ролях.
        </p>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <TabsList aria-label="История изменений">
          <TabsTrigger value="record">Записи</TabsTrigger>
          <TabsTrigger value="entity">Сущности</TabsTrigger>
          <TabsTrigger value="role">Роли</TabsTrigger>
        </TabsList>
        <div className="flex items-center gap-1.5">
          <DatePicker
            value={from}
            placeholder="С"
            aria-label="С даты"
            className="h-9 w-[8.5rem]"
            onChange={setFrom}
          />
          <span className="text-xs text-muted-foreground" aria-hidden>
            —
          </span>
          <DatePicker
            value={to}
            placeholder="По"
            aria-label="По дату"
            className="h-9 w-[8.5rem]"
            onChange={setTo}
          />
        </div>
        <FilterSelect
          label="Пользователь"
          value={userRecordId}
          options={userOptions.status === "ready" ? userOptions.value : []}
          onChange={setUserRecordId}
        />
        {kind === "role" ? (
          <FilterSelect
            label="Роль"
            value={roleId}
            options={roles
              .map((item) => ({ id: item.id, label: item.name }))
              .sort((a, b) => a.label.localeCompare(b.label, "ru"))}
            onChange={setRoleId}
          />
        ) : (
          <FilterSelect
            label="Сущность"
            value={entityId}
            options={readableEntities
              .map((item) => ({
                id: item.id,
                label: getEntityDisplayName(item),
              }))
              .sort((a, b) => a.label.localeCompare(b.label, "ru"))}
            onChange={(next) => {
              setEntityId(next);
              setRecordId("");
            }}
          />
        )}
        {entity && kind === "record" ? (
          <RelationSelect
            options={
              recordOptions.status === "ready" ? recordOptions.value : []
            }
            value={recordId ? serializeEntityRelationIds([recordId]) : ""}
            placeholder="Любая запись"
            aria-label="Запись"
            className="h-9 w-56"
            onChange={(next) =>
              setRecordId(parseEntityRelationIds(next)[0] ?? "")
            }
          />
        ) : null}
        {hasFilters ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            onClick={() => {
              setUserRecordId("");
              setEntityId("");
              setRecordId("");
              setRoleId("");
            }}
          >
            <X />
            Сбросить
          </Button>
        ) : null}
      </div>

      <TabsContent key={kind} value={kind} className="flex min-h-0 flex-col">
        {kind === "record" ? (
          <RecordHistoryTable
            query={{ ...query, recordId: recordId || undefined }}
            onOpenRecord={onOpenRecord}
          />
        ) : kind === "entity" ? (
          <EntityHistoryTable query={query} />
        ) : (
          <RoleHistoryTable query={roleQuery} />
        )}
      </TabsContent>
    </Tabs>
  );
}
