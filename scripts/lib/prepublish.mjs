import assert from "node:assert/strict";
import { checkPublishContext } from "@silvermoon-work/devtool.publish-gate";
import { releaseTarget } from "./release-target.mjs";

const target = releaseTarget(process.env);
const { name, version, channel, dryRun } = target;
assert.equal(process.env.PNPM_CONFIG_DRY_RUN, String(dryRun));
// Default mode checks main-push, every matrix job and the aggregate step.
const evidence = await checkPublishContext();
assert.deepEqual(evidence, {
  name,
  version,
  channel,
  dryRun,
  sha: process.env.GITHUB_SHA,
});
console.log(
  `Publish gate passed: ${name}@${version} (${channel}, dryRun=${dryRun})`,
);
