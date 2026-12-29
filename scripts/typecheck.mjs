import { run } from "../packages/core/scripts/lib/run.mjs";
run("typescript", "--noEmit", "--project", "tsconfig.json");
run(
  "typescript",
  "--noEmit",
  "--project",
  "packages/core-protocol/tsconfig.json",
);
