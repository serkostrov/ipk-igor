import type { MenuIconName } from "@/entities/menu";

/** Action kinds reserved for later process launch. Only create is live now. */
export type CrmActionKind = "createEntity" | "startProcess";

export type CrmCreateEntityAction = {
  kind: "createEntity";
  id: string;
  entityId: string;
  title: string;
  entityName: string;
  listLabel: string;
  groupId: string;
  groupTitle: string;
  icon: MenuIconName;
};

/** Placeholder for the next stage of the «Действие» tab. */
export type CrmStartProcessAction = {
  kind: "startProcess";
  id: string;
  processId: string;
  title: string;
  groupId: string;
  groupTitle: string;
};

export type CrmAction = CrmCreateEntityAction | CrmStartProcessAction;

export type CrmActionGroup = {
  id: string;
  title: string;
  actions: CrmCreateEntityAction[];
};

export type CrmActionStagePlan = {
  fieldId: string;
  startOptionId: string;
  startOptionName: string;
  nextOptionId: string | null;
  nextOptionName: string | null;
};

export type CrmActionCreateResult = {
  entityId: string;
  entityName: string;
  records: Array<{
    id: string;
    title: string;
  }>;
  advanced: boolean;
  advanceBlocked: boolean;
};
