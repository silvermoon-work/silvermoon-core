import assert from "node:assert/strict";
import test from "node:test";
import { releaseTarget } from "../scripts/lib/release-target.mjs";
import core from "../packages/core/package.json" with { type: "json" };
import protocol from "../packages/core-protocol/package.json" with { type: "json" };

const sha = "a".repeat(40);
const context = {
  ...process.env,
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "silvermoon-work/silvermoon-core",
  GITHUB_SHA: sha,
};

test("新标签必须选中唯一包及其清单版本", () => {
  for (const [manifest, directory] of [
    [core, "packages/core"],
    [protocol, "packages/core-protocol"],
  ]) {
    const tag = {
      ...context,
      GITHUB_EVENT_NAME: "push",
      GITHUB_REF_TYPE: "tag",
      GITHUB_REF: `refs/tags/${manifest.name}@${manifest.version}`,
    };
    assert.equal(releaseTarget(tag).directory, directory);
    assert.throws(() =>
      releaseTarget({ ...tag, GITHUB_REF: `${tag.GITHUB_REF}-bad` }),
    );
  }
});

test("手动校验只接受主线当前 SHA、已声明包和精确版本，且只能演练", () => {
  const manual = {
    ...context,
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    PACKAGE_INPUT: protocol.name,
    TARGET_VERSION: protocol.version,
    TARGET_SHA: sha,
  };
  assert.equal(releaseTarget(manual).dryRun, true);
  for (const mismatch of [
    { GITHUB_REF: "refs/heads/other" },
    { PACKAGE_INPUT: "silvermoon-core-workspace" },
    { TARGET_VERSION: "latest" },
    { TARGET_SHA: sha.slice(0, 7) },
  ])
    assert.throws(() => releaseTarget({ ...manual, ...mismatch }));
});
