import { execFileSync } from "node:child_process";
import { prepareCloudConfirmation } from "./confirmationWindow";

/** Gate manual runs from the workflow checkout before running the selected revision's harness. */
const confirmLive = async (): Promise<void> => {
  const { api } = await prepareCloudConfirmation(
    process.env.VOLTRA_REVISION ?? "",
  );
  execFileSync("yarn", ["test:live"], {
    env: { ...process.env, VOLTRA_API_FUNCTION: api },
    stdio: "inherit",
  });
};

await confirmLive();
