import { rmSync } from "node:fs";
import { run } from "../../core/scripts/lib/run.mjs";
rmSync(new URL("../dist/", import.meta.url), { recursive: true, force: true });
run("typescript", "-p", "tsconfig.build.json");
