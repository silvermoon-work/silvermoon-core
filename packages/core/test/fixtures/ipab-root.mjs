// @ts-check
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { test } from "node:test";
import { L1Host } from "@ipab/host";
import { createL1WorkbenchClient, L1IpcClient } from "@ipab/host-client";
import { CarReader } from "@ipld/car";
import { decode } from "@ipld/dag-pb";
import { UnixFS } from "ipfs-unixfs";
import { SilvermoonCore } from "@silvermoon-ai/core";

/** @typedef {import("@ipab/host-client").RootClient} HostRoot */
/** @typedef {import("@ipab/host-client").Change} Change */
/** @typedef {import("@silvermoon-ai/core").RootClient} CoreRoot */
const generation = "11111111-1111-4111-8111-111111111111";
const identity = /** @type {const} */ ({
  actor: { kind: "assistant" },
  expectedGeneration: generation,
});
const P = "/published";
const artifact = "/tasks/b/stages/archive/sub-1";
const preserved = ["/tags", "/ext", "/tasks/b", artifact];
const wide = Array.from(
  { length: 950 },
  (_, i) => `${String(i).padStart(4, "0")}-${"x".repeat(240)}`,
);

/** @param {string} path @param {string} cid @param {string} [prior] @returns {Change} */
function bind(path, cid, prior) {
  return {
    kind: "bind",
    path,
    cid,
    expect: prior ? { kind: "equal", cid: prior } : { kind: "absent" },
  };
}

/** @param {HostRoot} client @param {string} path @param {string} root */
async function cidAt(client, path, root) {
  return (await client.content.inspect({ target: { root, path } })).cid;
}

/** @param {HostRoot} client @param {string} path @param {string} root */
async function list(client, path, root) {
  return client.content.list({ target: { root, path }, after: null, limit: 6 });
}

/** @param {HostRoot} client @param {string} root */
async function requireNestedHamt(client, root) {
  const { stream } = await client.downloadCar({ target: { root, path: P } });
  const car = await CarReader.fromBytes(await buffer(stream));
  const [cid] = await car.getRoots();
  assert(cid);
  const first = await car.get(cid);
  assert(first);
  const directory = decode(first.bytes);
  assert(directory.Data);
  assert.equal(UnixFS.unmarshal(directory.Data).type, "hamt-sharded-directory");
  for (const { Name, Hash } of directory.Links) {
    if (Name?.length !== 2) continue;
    const shard = await car.get(Hash);
    assert(shard);
    if (decode(shard.bytes).Links.some((link) => link.Name?.length === 2))
      return;
  }
  assert.fail("Fixture must have nested HAMT shards");
}

for (const hamt of [false, true]) {
  test(
    `isolated IPAB root, ${hamt ? "nested HAMT and unrelated CAS" : "flat and stale CAS"}`,
    { timeout: 120_000 },
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "silvermoon-core-ipab-"));
      const host = new L1Host({
        stateDir: join(dir, "host"),
        initTrust: true,
        maintenanceIntervalMs: 0,
      });
      const connect = () =>
        createL1WorkbenchClient(
          new L1IpcClient({ endpoint: host.getEndpoint() }),
        );
      try {
        const kernel = (await host.start()).kernel?.implementation.version;
        assert.equal(kernel, "0.3.1-rc.1");
        const main = connect();
        const writer = connect();
        const raw = (await main.uploadFile(Buffer.from("preserved"))).cid;
        const manifest = (
          await main.uploadFile(
            Buffer.from(
              JSON.stringify({
                generation,
                rev: 0,
                name: "test",
                description: "",
              }),
            ),
          )
        ).cid;
        const seed = await main.content.commit({
          expectedHead: null,
          changes: [
            bind(`${P}/squad.json`, manifest),
            bind(`${P}/tags/data`, raw),
            bind(`${P}/ext`, raw),
            bind(`${P}${artifact}/data`, raw),
          ],
        });
        const uninitialized = await cidAt(main, P, seed.headCid);
        const setup = await main.createTemporaryRoot({ cid: uninitialized });
        try {
          const { candidateCid } = await new SilvermoonCore({
            root: setup.client,
          }).batch({
            ...identity,
            operations: ["a", "b"].map(
              (taskId) =>
                /** @type {const} */ ({
                  kind: "apply",
                  action: { type: "task.create", taskId },
                }),
            ),
          });
          await main.content.commit({
            expectedHead: null,
            changes: [bind(P, candidateCid, uninitialized)],
          });
        } finally {
          await setup.release();
        }
        if (hamt) {
          const seeded = await main.content.commit({
            expectedHead: null,
            changes: wide.map((name) => bind(`${P}/${name}`, raw)),
          });
          await requireNestedHamt(main, seeded.headCid);
        }
        const before = await main.content.snapshot();
        const a = await cidAt(main, P, before.headCid);
        const mainEntries = await list(main, "/", before.headCid);
        const draft = await main.createTemporaryRoot({ cid: a });
        try {
          const sibling = await main.createTemporaryRoot({ cid: a });
          try {
            /** @type {CoreRoot} */
            const root = draft.client;
            const core = new SilvermoonCore({ root });
            const contract = (
              await draft.client.uploadFile(Buffer.from("contract"))
            ).cid;
            const t = (
              await draft.client.content.commit({
                expectedHead: a,
                changes: [bind("/input/contract", contract)],
              })
            ).headCid;
            assert.notEqual(t, a);
            const apply = /** @type {const} */ ({
              type: "task.stage.insert",
              taskId: "a",
              stageId: "dev",
              proposer: "dev",
              contractPath: "input/contract",
              contractDigest: contract,
            });
            const contractDigest = await cidAt(draft.client, "/tasks", t);
            await assert.rejects(
              core.batch({
                ...identity,
                operations: [
                  { kind: "query", query: { type: "stat", path: "tasks" } },
                  {
                    kind: "apply",
                    action: { ...apply, contractPath: "tasks", contractDigest },
                  },
                ],
              }),
              { code: "INVALID_ARGUMENT", index: 1 },
            );
            assert.equal((await draft.client.content.snapshot()).headCid, t);
            await assert.rejects(
              new SilvermoonCore({ root: sibling.client }).apply({
                ...identity,
                action: apply,
              }),
              { code: "NOT_FOUND" },
            );
            const reads = await core.batch({
              operations: [
                { kind: "query", query: { type: "stat", path: "" } },
              ],
            });
            assert.deepEqual(reads, [{ kind: "directory", cid: t }]);
            await assert.rejects(
              core.batch({
                ...identity,
                operations: [
                  { kind: "apply", action: apply },
                  { kind: "query", query: { type: "read", path: "absent" } },
                ],
              }),
              { code: "NOT_FOUND", index: 1 },
            );
            assert.equal((await draft.client.content.snapshot()).headCid, t);
            const { candidateCid: b, answers } = await core.batch({
              ...identity,
              operations: [
                { kind: "apply", action: apply },
                { kind: "query", query: { type: "stat", path: "" } },
                {
                  kind: "query",
                  query: {
                    type: "list",
                    path: "",
                    after: "squad.json",
                    limit: 6,
                  },
                },
                {
                  kind: "query",
                  query: {
                    type: "task.stage.get",
                    taskId: "a",
                    stageId: "dev",
                  },
                },
              ],
            });
            assert.notEqual(b, t);
            assert.equal((await draft.client.content.snapshot()).headCid, b);
            assert.deepEqual(answers, [
              { kind: "directory", cid: b },
              await core.query({
                type: "list",
                path: "",
                after: "squad.json",
                limit: 6,
              }),
              await core.query({
                type: "task.stage.get",
                taskId: "a",
                stageId: "dev",
              }),
            ]);
            assert.equal((await sibling.client.content.snapshot()).headCid, a);
            const unchanged = [];
            for (const path of preserved) {
              const old = await cidAt(sibling.client, path, a);
              assert.equal(await cidAt(draft.client, path, b), old);
              unchanged.push([path, old]);
            }
            for (const path of [
              "tags/data",
              "ext",
              `${artifact.slice(1)}/data`,
            ]) {
              assert.deepEqual(await core.query({ type: "read", path }), {
                base64: Buffer.from("preserved").toString("base64"),
              });
            }
            assert.equal(
              await cidAt(draft.client, "/input/contract", b),
              contract,
            );
            assert.deepEqual(await main.content.snapshot(), before); // includes the main event cursor
            assert.equal(await cidAt(main, P, before.headCid), a);
            assert.deepEqual(
              await list(main, "/", before.headCid),
              mainEntries,
            );
            const publish = { expectedHead: null, changes: [bind(P, b, a)] };
            const concurrent = await writer.content.commit({
              expectedHead: null,
              changes: [bind(hamt ? "/unrelated" : `${P}/concurrent`, raw)],
            });
            assert.notEqual(concurrent.cursor, before.cursor);
            const aPrime = await cidAt(main, P, concurrent.headCid);
            if (hamt) {
              assert.equal(aPrime, a);
              const published = await main.content.commit(publish);
              assert.equal(await cidAt(main, P, published.headCid), b);
              assert.equal(
                await cidAt(main, "/unrelated", published.headCid),
                raw,
              );
            } else {
              assert.notEqual(aPrime, a);
              await assert.rejects(main.content.commit(publish), {
                code: "content.pathConflict",
              });
              assert.equal(
                (await main.content.snapshot()).headCid,
                concurrent.headCid,
              );
              assert.equal(await cidAt(main, P, concurrent.headCid), aPrime);
            }
            console.log(
              JSON.stringify({
                kernel,
                hamt,
                M: before.headCid,
                P,
                A: a,
                T: t,
                B: b,
                concurrentHead: concurrent.headCid,
                afterCAS: (await main.content.snapshot()).headCid,
                aPrime,
                unchanged,
              }),
            );
          } finally {
            await sibling.release();
          }
        } finally {
          await draft.release();
        }
      } finally {
        await host.stop();
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
}
