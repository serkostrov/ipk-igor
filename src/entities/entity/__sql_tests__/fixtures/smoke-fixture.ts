export type SqlTestSmokeFixture = {
  authUid: string;
  entityId: string;
  recordId: string;
  fieldValues: Record<string, string>;
};

const smokeFixture: SqlTestSmokeFixture = {
  authUid: "11111111-1111-4111-8111-111111111111",
  entityId: "entity-smoke",
  recordId: "rec-smoke-1",
  fieldValues: { name: "Smoke record" },
};

export default smokeFixture;
