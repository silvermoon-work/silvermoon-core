import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { test } from "node:test";
import * as api from "@silvermoon-ai/core";
import type {
  Action,
  Apply,
  Batch,
  Query,
  Squad,
  WorkbenchClient,
} from "@silvermoon-ai/core";

const squad = "/squads/example";
const generation = "11111111-1111-4111-8111-111111111111";
const initial = { generation, name: "test", description: "", rev: 0 };
const auth = {
  actor: { kind: "assistant" },
  expectedGeneration: generation,
} as const;
const worker = { ...auth, actor: { kind: "worker", role: "dev" } } as const;
const create = { type: "task.create", taskId: "a" } as const;
const get = { type: "squad.get" } as const;
const write = (action: Action) => ({ kind: "apply", action }) as const;
const read = (query: Query) => ({ kind: "query", query }) as const;
const digest = "bafybeiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const stage = { taskId: "a", stageId: "s" };
const insert = {
  type: "task.stage.insert",
  ...stage,
  proposer: "dev",
  contractPath: "assets/contract",
  contractDigest: digest,
} as const;
const failure = (code: string) =>
  Object.assign(new Error(code), {
    code,
    httpStatus: code === "content.notFound" ? 404 : 409,
  });
type Target = { root: string | null; path: string };
function fixture(meta: Squad = initial) {
  const files = new Map<string, Uint8Array>();
  const heads = new Map<string, Map<string, string>>();
  let head = "ba";
  const tree = new Map<string, string>();
  heads.set(head, tree);
  function seed(path: string, data: unknown) {
    const cid = "bf" + "a".repeat(files.size);
    files.set(
      cid,
      Buffer.from(typeof data === "string" ? data : JSON.stringify(data)),
    );
    tree.set(`${squad}/${path}`, cid);
  }
  seed("squad.json", meta);
  seed("assets/raw", "ab");
  tree.set(`${squad}/assets/contract`, digest);
  tree.set(squad, "broot");
  const calls = {
    commits: 0,
    downloads: [] as Target[],
    snapshots: 0,
    conflict: false,
    unknown: false,
    rollback: false,
  };
  function resolve(target: Target) {
    assert(target.root);
    const cid = heads.get(target.root)?.get(target.path);
    if (!cid) throw failure("content.notFound");
    return {
      cid,
      rootCid: target.root,
      node: { kind: files.has(cid) ? "file" : "directory" } as const,
    };
  }
  const host: WorkbenchClient = {
    content: {
      snapshot() {
        calls.snapshots++;
        return Promise.resolve({ headCid: head, cursor: "1" });
      },
      inspect({ target }) {
        return Promise.resolve(resolve(target));
      },
      list({ target, after, limit }) {
        const { rootCid, cid } = resolve(target);
        const all = ["assets", "squad.json"]
          .map((name) => ({
            name,
            ...resolve({ ...target, path: `${squad}/${name}` }),
          }))
          .map(({ name, cid, node }) => ({ name, cid, kind: node.kind }));
        const start = after ? 1 : 0;
        return Promise.resolve({
          rootCid,
          cid,
          entries: all.slice(start, start + limit),
          next: start + limit < all.length ? "assets" : null,
        });
      },
      commit({ expectedHead, changes }) {
        calls.commits++;
        if (calls.conflict) {
          calls.conflict = false;
          seed("squad.json", {
            ...initial,
            rev: 10,
            generation: calls.rollback
              ? "22222222-2222-4222-8222-222222222222"
              : generation,
          });
          head = "bchanged";
          heads.set(head, new Map(tree));
        }
        if (expectedHead !== head) throw failure("content.headConflict");
        const next = new Map(heads.get(head));
        for (const c of changes) {
          assert(c.path.startsWith(squad + "/"));
          assert(files.has(c.cid));
          next.set(c.path, c.cid);
        }
        const previousHead = head;
        head += "a";
        heads.set(head, next);
        if (calls.unknown) throw new Error("connection lost");
        return Promise.resolve({ headCid: head, cursor: "2", previousHead });
      },
    },
    uploadFile(source) {
      const cid = "bf" + "a".repeat(files.size);
      files.set(cid, source);
      return Promise.resolve({ cid, protectedUntil: "1" });
    },
    downloadFile({ target }) {
      calls.downloads.push(target);
      const { rootCid, cid } = resolve(target);
      const bytes = files.get(cid)!;
      return Promise.resolve({
        rootCid,
        nodeCid: cid,
        status: 200,
        contentLength: bytes.length,
        stream: Readable.from([bytes]),
      });
    },
  };
  tree.set(`${squad}/assets`, "bassets");
  const core = new api.SilvermoonCore({ host, squad });
  return { core, calls, tree, seed, host };
}
type Vector = {
  name: string;
  initial: Squad;
  final: Squad;
  method: "query" | "apply" | "batch";
  params: unknown;
  result?: unknown;
  error?: { code: string; index?: number };
};
const vectors = JSON.parse(
  readFileSync(
    new URL("../../core-protocol/vectors.json", import.meta.url),
    "utf8",
  ),
) as Vector[];
for (const v of vectors)
  test(v.name, async () => {
    const { core, calls } = fixture(v.initial);
    const result = core[v.method](v.params as never);
    if (v.error) {
      const { code, index } = v.error;
      await assert.rejects(
        result,
        index === undefined ? { code } : { code, index },
      );
    } else assert.deepEqual(await result, v.result);
    assert.deepEqual(await core.query(get), v.final);
    assert.equal(calls.commits, v.error || v.method === "query" ? 0 : 1);
    for (const type of ["task.list", "tag.list", "bulletin.list"] as const)
      assert.deepEqual(await core.query({ type }), []);
  });
test("pinned L1 reads, pagination, isolation and missing paths", async () => {
  const { core, calls } = fixture();
  const [stat, first, last, raw] = await core.batch({
    operations: [
      read({ type: "stat", path: "" }),
      read({ type: "list", path: "", limit: 1 }),
      read({ type: "list", path: "", after: "assets" }),
      read({ type: "read", path: "assets/raw" }),
    ],
  });
  assert.deepEqual(stat, { kind: "directory", cid: "broot" });
  assert.deepEqual(first, {
    entries: [{ name: "assets", kind: "directory", cid: "bassets" }],
    next: "assets",
  });
  assert.deepEqual(last, {
    entries: [{ name: "squad.json", kind: "file", cid: "bf" }],
    next: null,
  });
  assert.deepEqual(raw, { base64: "YWI=" });
  assert.equal(calls.snapshots, 1);
  assert.equal(calls.commits, 0);
  assert.deepEqual(calls.downloads, [
    { root: "ba", path: `${squad}/assets/raw` },
  ]);
  await assert.rejects(core.query({ type: "read", path: "missing" }), {
    code: "NOT_FOUND",
  });
  for (const path of [
    "",
    "../outside",
    "a/./x",
    "/etc",
    "a//b",
    "C:x",
    "a\\b",
    "a\0b",
  ])
    await assert.rejects(core.query({ type: "read", path }), {
      code: "INVALID_ARGUMENT",
    });
});
test("whole batch retries discard earlier answers, never cross generations or replay unknown commits", async () => {
  const { core, calls } = fixture();
  calls.conflict = true;
  assert.deepEqual(
    await core.batch({
      ...auth,
      operations: [read(get), write(create), read(get)],
    }),
    [
      { ...initial, rev: 10 },
      { ...initial, rev: 11 },
    ],
  );
  assert.equal(calls.commits, 2);
  const other = fixture();
  other.calls.conflict = other.calls.rollback = true;
  await assert.rejects(other.core.apply({ ...auth, action: create }), {
    code: "STALE",
  });
  assert.equal(other.calls.commits, 1);
  calls.unknown = true;
  await assert.rejects(
    core.apply({ ...auth, action: { type: "bulletin.post", text: "ok" } }),
    { code: "COMMIT_UNKNOWN" },
  );
  assert.equal(calls.commits, 3);
  assert.deepEqual(await core.query({ type: "bulletin.list" }), [
    { id: "bul-12", text: "ok", atRev: 12 },
  ]);
});
test("independent concurrent overlays cannot lose a write", async () => {
  const { core } = fixture();
  await Promise.all(
    ["z", "a"].map((tagId) =>
      core.apply({ ...auth, action: { type: "tag.create", tagId } }),
    ),
  );
  assert.deepEqual(
    (await core.query({ type: "tag.list" })).map((t) => t.id),
    ["a", "z"],
  );
  assert.equal((await core.query(get)).rev, 2);
});
test("read own writes and freeze nested answers; sparse task access", async () => {
  const { core, calls } = fixture();
  const [before, after, raw] = await core.batch({
    ...auth,
    operations: [
      write(create),
      read({ type: "task.get", taskId: "a" }),
      write({ type: "task.directive.post", taskId: "a", text: "now" }),
      read({ type: "task.directive.list", taskId: "a" }),
      read({ type: "read", path: "squad.json" }),
      write({ type: "task.create", taskId: "b" }),
    ],
  });
  assert.deepEqual(before, {
    id: "a",
    title: "",
    description: "",
    priority: "normal",
    status: "backlog",
    workspace: { mode: "none" },
    directives: [],
    stages: [],
    andon: null,
    lastInvalidation: null,
    rev: 1,
    updatedAtRev: 1,
  });
  assert.deepEqual(after, [{ id: "dir-2", text: "now", atRev: 2 }]);
  assert(raw && "base64" in raw);
  assert.equal(
    (JSON.parse(Buffer.from(raw.base64, "base64").toString()) as Squad).rev,
    2,
  );
  calls.downloads = [];
  assert.deepEqual(
    await core.query({
      type: "task.directive.get",
      taskId: "a",
      directiveId: "dir-2",
    }),
    { id: "dir-2", text: "now", atRev: 2 },
  );
  assert(!calls.downloads.some((t) => t.path.includes("/b/")));
  await assert.rejects(
    core.query({ type: "task.stage.list", taskId: "missing" }),
    { code: "NOT_FOUND" },
  );
});
test("exact input, trusted identity, damaged storage and overflow", async () => {
  const { core, host, calls, seed } = fixture();
  for (const operations of [
    [],
    [read(get)],
    [{ kind: "batch", operations: [read(get)] }],
  ])
    await assert.rejects(core.batch({ ...auth, operations } as Batch), {
      code: "INVALID_ARGUMENT",
    });
  for (const action of [
    { ...create, extra: true },
    { type: "task.submission.propose" },
    { type: "squad.setName", name: "\ud800" },
    {
      type: "task.stage.gate.add",
      ...stage,
      gate: {
        kind: "check",
        id: "ci",
        bundlePath: "x",
        bundleDigest: digest,
        params: Infinity,
      },
    },
  ])
    await assert.rejects(core.apply({ ...auth, action } as Apply), {
      code: "INVALID_ARGUMENT",
    });
  await assert.rejects(
    core.apply({ ...worker, action: { type: "tag.create", tagId: "x" } }),
    { code: "FORBIDDEN" },
  );
  await assert.rejects(
    new api.SilvermoonCore({ host, squad, authorize: () => false }).apply({
      ...auth,
      action: create,
    }),
    { code: "FORBIDDEN" },
  );
  seed("squad.json", '{"rev":1,"rev":2}');
  await assert.rejects(core.query(get), { code: "CORRUPT_STATE" });
  seed("squad.json", { ...initial, rev: Number.MAX_SAFE_INTEGER });
  await assert.rejects(core.apply({ ...auth, action: create }), {
    code: "REV_OVERFLOW",
  });
  assert.equal(calls.commits, 0);
});
test("verify frozen content and role, project attestations, propagate ledger consensus", async () => {
  const { core, tree } = fixture();
  const review = { kind: "review", id: "qa", reviewer: "dev" } as const;
  tree.set(`${squad}/tasks/a/stages/s/sub-9`, digest);
  const gate = { type: "task.stage.gate.add", ...stage, gate: review } as const;
  await core.batch({
    ...auth,
    operations: [
      write(create),
      write({ ...create, taskId: "b" }),
      write({ type: "task.setTitle", taskId: "a", title: "A" }),
      write(insert),
      write({ ...insert, taskId: "b" }),
      write(gate),
      write({
        ...gate,
        gate: {
          kind: "ledger",
          id: "wait",
          op: "task-terminal",
          taskId: "b",
          acceptedStatuses: ["closed"],
        },
      }),
      write({ type: "task.activate", taskId: "a" }),
    ],
  });
  await assert.rejects(
    core.apply({
      ...auth,
      action: {
        ...gate,
        taskId: "b",
        gate: {
          kind: "ledger",
          id: "cycle",
          op: "task-terminal",
          taskId: "a",
          acceptedStatuses: ["completed"],
        },
      },
    }),
    { code: "CYCLE" },
  );
  assert.deepEqual(
    await core.query({ type: "task.stage.gate.get", ...stage, gateId: "qa" }),
    review,
  );
  assert.equal(
    (await core.query({ type: "task.stage.gate.list", ...stage })).length,
    2,
  );
  const action = {
    type: "task.stage.submission.propose",
    ...stage,
    summary: "ok",
    expectedTaskRev: 7,
    artifactPath: "tasks/a/stages/s/sub-9",
    artifactDigest: digest,
  } as const;
  await assert.rejects(
    core.apply({
      ...worker,
      action: { ...action, artifactDigest: digest.replace("bei", "kei") },
    }),
    { code: "INVALID_ARGUMENT" },
  );
  await assert.rejects(
    core.apply({ ...worker, actor: { kind: "worker", role: "other" }, action }),
    { code: "FORBIDDEN" },
  );
  await core.apply({ ...worker, action });
  await core.apply({
    ...worker,
    action: {
      type: "task.stage.submission.review",
      ...stage,
      submissionId: 9,
      gateId: "qa",
      via: "role",
      decision: "approve",
    },
  });
  const sub = await core.query({
    type: "task.stage.submission.get",
    ...stage,
    submissionId: 9,
  });
  assert.deepEqual(sub.attestations, {
    qa: { via: "role", decision: "approve" },
  });
  assert.deepEqual(
    await core.query({ type: "task.stage.submission.list", ...stage }),
    [sub],
  );
  await core.apply({
    ...auth,
    action: {
      type: "task.close",
      taskId: "b",
      reason: "done",
      resolution: { kind: "obsolete" },
    },
  });
  assert.equal(
    (await core.query({ type: "task.stage.get", ...stage })).consensusRev,
    11,
  );
  assert.deepEqual(
    (await core.query({ type: "task.list" })).map((t) => t.status),
    ["completed", "closed"],
  );
});
