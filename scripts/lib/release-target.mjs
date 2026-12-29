import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { selectPublishTarget } from "@silvermoon-work/devtool.publish-gate";

const packages = new Map([
  ["@silvermoon-ai/core", "packages/core"],
  ["@silvermoon-ai/core-protocol", "packages/core-protocol"],
]);

export function releaseTarget(env) {
  assert.equal(env.GITHUB_REPOSITORY, "silvermoon-work/silvermoon-core");
  assert.match(env.GITHUB_SHA, /^[0-9a-f]{40}$/);
  const target = selectPublishTarget(process.cwd(), env);
  assert.equal(packages.get(target.name), target.directory);
  const manual = env.GITHUB_EVENT_NAME === "workflow_dispatch";
  if (manual) {
    assert.equal(env.GITHUB_REF, "refs/heads/main");
    assert.equal(env.TARGET_SHA, env.GITHUB_SHA);
    assert.equal(env.TARGET_VERSION, target.version);
  }
  return { ...target, dryRun: manual };
}

if (import.meta.main) {
  const target = releaseTarget(process.env);
  const manifest = JSON.parse(
    readFileSync(`${target.directory}/package.json`, "utf8"),
  );
  assert.equal(
    manifest.scripts.prepublishOnly,
    "node scripts/prepublishOnly.mjs",
  );
  for (const [key, value] of Object.entries(target))
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}
