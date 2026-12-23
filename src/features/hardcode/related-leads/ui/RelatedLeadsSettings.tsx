import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  fetchEntityRecordsForEntity,
  findDepartmentsEntity,
  findLegalEntitiesEntity,
  getEntityRecordTitle,
  getEntityValueContext,
  getSystemUsersEntity,
  useEntityConfig,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { notifyError } from "@/shared/lib/notify";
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import {
  fetchRelatedLeadsSettingsForEdit,
  saveRelatedLeadsSettings,
  type RelatedLeadsSettings,
} from "../model/settings";

const NONE = "__none__";

function entityByNames(
  entities: readonly Entity[],
  names: readonly string[],
): Entity | null {
  const wanted = names.map((name) => name.trim().toLocaleLowerCase("ru"));
  return (
    entities.find((entity) => {
      const labels = [entity.name, entity.namePlural].map((item) =>
        item.trim().toLocaleLowerCase("ru"),
      );
      return labels.some((label) => wanted.includes(label));
    }) ?? null
  );
}

function RecordSelect({
  records,
  entity,
  value,
  onChange,
}: {
  records: readonly EntityRecord[];
  entity: Entity | null;
  value: string;
  onChange: (id: string) => void;
}) {
  const titleOf = (record: EntityRecord) => {
    if (!entity) return record.id;
    return (
      getEntityRecordTitle(
        getEntityValueContext([entity], null),
        entity,
        record,
        "",
      ).trim() || record.id
    );
  };
  const selected = records.find((record) => record.id === value);
  return (
    <Select
      value={value || NONE}
      onValueChange={(next) => onChange(!next || next === NONE ? "" : next)}
    >
      <SelectTrigger className="h-8 min-w-40 text-xs">
        <SelectValue placeholder="Не выбрано">
          {selected ? titleOf(selected) : "Не выбрано"}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>Не выбрано</SelectItem>
        {records.map((record) => (
          <SelectItem key={record.id} value={record.id}>
            {titleOf(record)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function RelatedLeadsSettings({ leading }: { leading?: ReactNode }) {
  const { entities } = useEntityConfig();
  const departmentsEntity = findDepartmentsEntity(entities);
  const legalEntity = findLegalEntitiesEntity(entities);
  const funnelEntity = entityByNames(entities, ["Воронка", "Воронки"]);
  const counterpartyEntity = entityByNames(entities, [
    "Контрагент",
    "Контрагенты",
  ]);
  const usersEntity = getSystemUsersEntity(entities);
  const leadEntity = entityByNames(entities, ["Лид", "Лиды"]);

  const [settings, setSettings] = useState<RelatedLeadsSettings | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [departments, setDepartments] = useState<EntityRecord[]>([]);
  const [legals, setLegals] = useState<EntityRecord[]>([]);
  const [funnels, setFunnels] = useState<EntityRecord[]>([]);
  const [counterparties, setCounterparties] = useState<EntityRecord[]>([]);
  const [users, setUsers] = useState<EntityRecord[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await fetchRelatedLeadsSettingsForEdit();
        if (cancelled) return;
        setSettings(loaded.settings);
        setUpdatedAt(loaded.updatedAt);
      } catch (error) {
        notifyError("Не удалось загрузить настройки связанных лидов", error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [deptRows, legalRows, funnelRows, cpRows, userRows] =
          await Promise.all([
            departmentsEntity
              ? fetchEntityRecordsForEntity(departmentsEntity.id)
              : Promise.resolve([]),
            legalEntity
              ? fetchEntityRecordsForEntity(legalEntity.id)
              : Promise.resolve([]),
            funnelEntity
              ? fetchEntityRecordsForEntity(funnelEntity.id)
              : Promise.resolve([]),
            counterpartyEntity
              ? fetchEntityRecordsForEntity(counterpartyEntity.id)
              : Promise.resolve([]),
            usersEntity
              ? fetchEntityRecordsForEntity(usersEntity.id)
              : Promise.resolve([]),
          ]);
        if (cancelled) return;
        setDepartments(deptRows);
        setLegals(legalRows);
        setFunnels(funnelRows);
        setCounterparties(cpRows);
        setUsers(userRows);
      } catch (error) {
        notifyError("Не удалось загрузить справочники", error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    counterpartyEntity,
    departmentsEntity,
    funnelEntity,
    legalEntity,
    usersEntity,
  ]);

  const departmentTitle = useMemo(() => {
    const map = new Map<string, string>();
    if (!departmentsEntity) return map;
    const ctx = getEntityValueContext([departmentsEntity], null);
    for (const record of departments) {
      map.set(
        record.id,
        getEntityRecordTitle(ctx, departmentsEntity, record, "").trim() ||
          record.id,
      );
    }
    return map;
  }, [departments, departmentsEntity]);

  if (!settings) {
    return (
      <div className="flex flex-col gap-3">
        {leading}
        <p className="text-sm text-muted-foreground">Загрузка настроек…</p>
      </div>
    );
  }

  const toggleField = (fieldId: string, bucket: "sync" | "owned") => {
    setSettings((prev) => {
      if (!prev) return prev;
      const key = bucket === "sync" ? "syncFieldIds" : "ownedFieldIds";
      const other = bucket === "sync" ? "ownedFieldIds" : "syncFieldIds";
      const has = prev[key].includes(fieldId);
      return {
        ...prev,
        [key]: has
          ? prev[key].filter((id) => id !== fieldId)
          : [...prev[key], fieldId],
        [other]: prev[other].filter((id) => id !== fieldId),
      };
    });
  };

  return (
    <div className="flex flex-col gap-4 pb-8">
      {leading}
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Связанные лиды</h2>
          <p className="text-sm text-muted-foreground">
            Матрица отделов, юрлиц и воронок. Связанный лид создаётся, когда
            юрлицо отдела отличается от юрлица основного лида.
          </p>
        </div>
        <Button
          disabled={saving}
          onClick={() => {
            void (async () => {
              setSaving(true);
              try {
                const next = await saveRelatedLeadsSettings(settings, updatedAt);
                setUpdatedAt(next);
                toast.success("Настройки сохранены");
              } catch (error) {
                notifyError("Не удалось сохранить настройки", error);
              } finally {
                setSaving(false);
              }
            })();
          }}
        >
          Сохранить
        </Button>
      </div>

      <section className="grid gap-3 md:grid-cols-2">
        <label className="grid gap-1 text-sm">
          Юрлицо ИПК
          <RecordSelect
            records={legals}
            entity={legalEntity}
            value={settings.ipkLegalEntityId}
            onChange={(id) =>
              setSettings((prev) =>
                prev ? { ...prev, ipkLegalEntityId: id } : prev,
              )
            }
          />
        </label>
        <label className="grid gap-1 text-sm">
          Воронка ИПК для чужого основного лида
          <RecordSelect
            records={funnels}
            entity={funnelEntity}
            value={settings.ipkForeignFunnelId}
            onChange={(id) =>
              setSettings((prev) =>
                prev ? { ...prev, ipkForeignFunnelId: id } : prev,
              )
            }
          />
        </label>
      </section>

      <section className="grid gap-2">
        <h3 className="text-sm font-medium">Отделы</h3>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Отдел</TableHead>
              <TableHead>Юрлицо</TableHead>
              <TableHead>Воронка</TableHead>
              <TableHead>Главный инженер</TableHead>
              <TableHead>Краткое имя</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {settings.departments.map((row, index) => (
              <TableRow key={row.departmentId}>
                <TableCell>
                  {departmentTitle.get(row.departmentId) ?? row.shortName}
                </TableCell>
                <TableCell>
                  <RecordSelect
                    records={legals}
                    entity={legalEntity}
                    value={row.legalEntityId}
                    onChange={(id) =>
                      setSettings((prev) => {
                        if (!prev) return prev;
                        const departmentsNext = prev.departments.slice();
                        departmentsNext[index] = {
                          ...row,
                          legalEntityId: id,
                        };
                        return { ...prev, departments: departmentsNext };
                      })
                    }
                  />
                </TableCell>
                <TableCell>
                  <RecordSelect
                    records={funnels}
                    entity={funnelEntity}
                    value={row.funnelId}
                    onChange={(id) =>
                      setSettings((prev) => {
                        if (!prev) return prev;
                        const departmentsNext = prev.departments.slice();
                        departmentsNext[index] = { ...row, funnelId: id };
                        return { ...prev, departments: departmentsNext };
                      })
                    }
                  />
                </TableCell>
                <TableCell>
                  <RecordSelect
                    records={users}
                    entity={usersEntity}
                    value={row.chiefEngineerUserId}
                    onChange={(id) =>
                      setSettings((prev) => {
                        if (!prev) return prev;
                        const departmentsNext = prev.departments.slice();
                        departmentsNext[index] = {
                          ...row,
                          chiefEngineerUserId: id,
                        };
                        return { ...prev, departments: departmentsNext };
                      })
                    }
                  />
                </TableCell>
                <TableCell>
                  <Input
                    className="h-8"
                    value={row.shortName}
                    onChange={(event) =>
                      setSettings((prev) => {
                        if (!prev) return prev;
                        const departmentsNext = prev.departments.slice();
                        departmentsNext[index] = {
                          ...row,
                          shortName: event.target.value,
                        };
                        return { ...prev, departments: departmentsNext };
                      })
                    }
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>

      <section className="grid gap-2">
        <h3 className="text-sm font-medium">Юрлица</h3>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Юрлицо</TableHead>
              <TableHead>Контрагент внутреннего заказчика</TableHead>
              <TableHead>Воронка по умолчанию</TableHead>
              <TableHead>Краткое имя</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {settings.legalEntities.map((row, index) => (
              <TableRow key={row.legalEntityId}>
                <TableCell>{row.shortName || row.legalEntityId}</TableCell>
                <TableCell>
                  <RecordSelect
                    records={counterparties}
                    entity={counterpartyEntity}
                    value={row.counterpartyId}
                    onChange={(id) =>
                      setSettings((prev) => {
                        if (!prev) return prev;
                        const next = prev.legalEntities.slice();
                        next[index] = { ...row, counterpartyId: id };
                        return { ...prev, legalEntities: next };
                      })
                    }
                  />
                </TableCell>
                <TableCell>
                  <RecordSelect
                    records={funnels}
                    entity={funnelEntity}
                    value={row.defaultFunnelId}
                    onChange={(id) =>
                      setSettings((prev) => {
                        if (!prev) return prev;
                        const next = prev.legalEntities.slice();
                        next[index] = { ...row, defaultFunnelId: id };
                        return { ...prev, legalEntities: next };
                      })
                    }
                  />
                </TableCell>
                <TableCell>
                  <Input
                    className="h-8"
                    value={row.shortName}
                    onChange={(event) =>
                      setSettings((prev) => {
                        if (!prev) return prev;
                        const next = prev.legalEntities.slice();
                        next[index] = {
                          ...row,
                          shortName: event.target.value,
                        };
                        return { ...prev, legalEntities: next };
                      })
                    }
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>

      {leadEntity ? (
        <section className="grid gap-2">
          <h3 className="text-sm font-medium">Поля лида</h3>
          <p className="text-sm text-muted-foreground">
            Синхронизируемые поля обновляются из основного лида, пока связанный
            лид не изменил их сам. Остальные поля связанный лид ведёт отдельно.
          </p>
          <div className="grid gap-1">
            {leadEntity.fields.map((field) => {
              const sync = settings.syncFieldIds.includes(field.id);
              const owned = settings.ownedFieldIds.includes(field.id);
              return (
                <div
                  key={field.id}
                  className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-sm"
                >
                  <span>{field.name}</span>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant={sync ? "default" : "outline"}
                      onClick={() => toggleField(field.id, "sync")}
                    >
                      Синхронизировать
                    </Button>
                    <Button
                      size="sm"
                      variant={owned ? "default" : "outline"}
                      onClick={() => toggleField(field.id, "owned")}
                    >
                      Своё
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}
