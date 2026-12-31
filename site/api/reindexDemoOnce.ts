import { TypeInfoORMService } from "../../src/api";
import { DEMO_ORM_CONFIG } from "./routeMap";

/** One-time demo maintenance. Run only against the verified deployed demo. */
const main = async () => {
  const orm = new TypeInfoORMService(DEMO_ORM_CONFIG);
  const canaryId = "8089678f-9d00-4297-a4c5-56f215d8bb22";

  // Repair a verified canonical record first and exercise normal list behavior.
  await orm.reindexStoredItem("Person", canaryId);
  const canaryPage = await orm.list("Person", { itemsPerPage: 20 });
  if (!canaryPage.items.some((person) => person.id === canaryId)) {
    throw new Error("Reindexed Person not visible in first live-index canary page");
  }
  console.log("Person identity-index canary passed.");

  for (const typeName of ["Person", "Car"]) {
    const result = await orm.reindexStoredType(typeName, {
      itemsPerPage: 50,
    });
    console.log(JSON.stringify({ typeName, ...result }));
    const page = await orm.list(typeName, { itemsPerPage: 5 });
    if (!page.items.length) {
      throw new Error(`${typeName} still returns an empty list after reindex`);
    }
    console.log(`${typeName} list verified: ${page.items.length} results.`);
  }
};

await main();
