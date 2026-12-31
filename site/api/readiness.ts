import { typeIdentityField } from "../../src/api/Indexing/typeIdentity";
import type { TypeInfoORMServiceConfig } from "../../src/api/ORM/TypeInfoORMService";

/** Direct Lambda invocation only. The resulting report contains counts, never record IDs. */
export const readDemoListReadiness = async (
  config: TypeInfoORMServiceConfig,
) => {
  const terms = config.indexing?.backend.values.terms;
  if (!terms?.has)
    throw new Error("Identity membership inspection unavailable");

  return Promise.all(
    ["Person", "Car"].map(async (type) => {
      const primary = config.typeInfoMap[type].primaryField!;
      const driver = config.getDriver(type);
      if (!driver) throw new Error(`Canonical driver unavailable for ${type}`);
      const { items, cursor } = await driver.listItems({ itemsPerPage: 8 }, [
        primary,
      ]);
      if (!items.length && cursor)
        throw new Error(`Inconclusive canonical sample for ${type}`);
      let memberships = 0;
      for (const row of items) {
        const id = row[primary];
        if (typeof id !== "string" && typeof id !== "number") {
          throw new Error(`Malformed sampled canonical identity for ${type}`);
        }
        memberships += Number(
          await terms.has!(typeIdentityField(type), "eq", true, id),
        );
      }
      return {
        type,
        primary,
        sampled: items.length,
        memberships,
        moreCanonical: !!cursor,
      };
    }),
  );
};
