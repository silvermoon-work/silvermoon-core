import { spawnSync } from "node:child_process";

for (const name of ["build", "lint-package"]) {
  const result = spawnSync(process.execPath, [`scripts/${name}.mjs`], {
    cwd: new URL("../packages/core-protocol/", import.meta.url),
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
