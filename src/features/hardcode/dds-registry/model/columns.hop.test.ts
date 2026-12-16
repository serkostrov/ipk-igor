/**
 * The layout of the register table: which columns the mapping shows and how
 * wide each one is — whatever the rows hold.
 * Run: npx --yes vite-node src/features/hardcode/dds-registry/model/columns.hop.test.ts
 */
import { createAdminRole } from "@/entities/access";
import { createEntityNameField, type EntityField } from "@/entities/entity";
import { blankDdsOperations } from "../../finance-dashboards/model/dds-settings";
import {
  DATE_COLUMN_WIDTH,
  DATE_LEAD,
  ddsRegisterColumnOptions,
  ddsRegisterLayout,
  visibleDdsRegisterColumnKeys,
} from "./columns";
import { NO_DDS_REGISTRY_COLUMNS, type DdsRegistryColumns } from "./types";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** Every optional column mapped. */
const ALL_COLUMNS: DdsRegistryColumns = {
  ...NO_DDS_REGISTRY_COLUMNS,
  number: true,
  safe: true,
  counterparty: true,
  project: true,
  rbpMonths: true,
  activity: true,
  verified: true,
  status: true,
};

const keysOf = (columns: DdsRegistryColumns) =>
  ddsRegisterLayout(columns).columns.map((column) => column.key);

/** At the minimum width, what is left to the column that takes the rest. */
function restAtMinimum(columns: DdsRegistryColumns): number {
  const layout = ddsRegisterLayout(columns);
  const taken = layout.columns.reduce((sum, column) => {
    if (column.width == null) return sum;
    if (column.width.endsWith("px")) {
      return sum + Number.parseFloat(column.width);
    }
    return sum + (Number.parseFloat(column.width) / 100) * layout.minWidth;
  }, 0);
  return layout.minWidth - taken;
}

async function main() {
  // --- the columns of the mapping, in the order of the table
  assert(
    keysOf(NO_DDS_REGISTRY_COLUMNS).join(",") ===
      "date,amountWithVat,vat,amountWithoutVat,legalEntity,wallet,name,article,movement,actions",
    "without the optional slots: the fixed columns and the title",
  );
  assert(
    keysOf(ALL_COLUMNS).join(",") ===
      "date,number,amountWithVat,vat,amountWithoutVat,legalEntity,wallet,safe,counterparty,name,article,project,rbpMonths,movement,activity,verified,status,actions",
    "every mapped slot adds its column in its place",
  );

  // --- the widths
  const bare = ddsRegisterLayout(NO_DDS_REGISTRY_COLUMNS);
  const full = ddsRegisterLayout(ALL_COLUMNS);
  const widthOf = (key: string) =>
    full.columns.find((column) => column.key === key)?.width ?? null;
  assert(
    widthOf("date") === `${DATE_COLUMN_WIDTH}px` &&
      bare.columns.find((column) => column.key === "date")?.width ===
        widthOf("date"),
    "the date column is fixed and the same in every mapping",
  );
  assert(
    DATE_COLUMN_WIDTH >=
      16 + DATE_LEAD.expander + DATE_LEAD.gap + 60 + 2 * DATE_LEAD.indentStep,
    "it holds a date, its expander and the indent of two levels of details",
  );
  assert(widthOf("name") === null, "the title takes what the others leave");
  assert(widthOf("wallet")?.endsWith("%"), "a text column keeps its share");
  assert(
    restAtMinimum(NO_DDS_REGISTRY_COLUMNS) > 0 &&
      restAtMinimum(ALL_COLUMNS) > 0,
    "at the minimum width the columns fit and the title keeps its room",
  );
  assert(
    bare.minWidth < full.minWidth,
    "fewer columns never ask for a wider table",
  );

  const field = (id: string, name: string, type: EntityField["type"]) => ({
    ...createEntityNameField(id),
    name,
    type,
    locked: false,
  });
  const options = ddsRegisterColumnOptions(
    {
      id: "dds",
      fields: [
        createEntityNameField("title"),
        field("legacy-check", "Проверено", "boolean"),
        field("check", "Проверено", "boolean"),
        field("months", "РБП (мес.)", "number"),
        field("sequence", "Номер", "text"),
      ],
    },
    createAdminRole(),
    {
      ...blankDdsOperations(),
      verified: { path: ["check"] },
      rbpMonths: { path: ["months"] },
    },
    { ...ALL_COLUMNS, numberFieldId: "sequence" },
  );
  assert(
    options
      .filter(({ label }) => label === "Проверено")
      .map(({ id }) => id)
      .join() === "check",
    "only the bound field can control the verified column",
  );
  const visible = visibleDdsRegisterColumnKeys(
    options,
    new Set(["months", "check", "title"]),
  );
  const keys = ddsRegisterLayout(ALL_COLUMNS, visible).columns.map(
    ({ key }) => key,
  );
  assert(
    !keys.includes("rbpMonths") &&
      !keys.includes("verified") &&
      keys.includes("number") &&
      keys.includes("name") &&
      keys.includes("actions"),
    "hidden fields leave the layout while the enabled number and required columns stay",
  );
  assert(
    !visibleDdsRegisterColumnKeys(options, new Set(["sequence"])).has("number"),
    "the numbering field preference controls the register number column",
  );

  console.log("columns.hop: ok");
}

void main();
