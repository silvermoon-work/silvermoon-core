import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { test } from "node:test";
import Ajv from "ajv";
import * as api from "@silvermoon-ai/core";
import type {
  Action,
  Apply,
  Batch,
  Query,
  Squad,
  Task,
  WorkbenchClient,
} from "@silvermoon-ai/core";

const squad = "/squads/example";
const schema = JSON.parse(
  readFileSync(
    new URL("../../core-protocol/schema.json", import.meta.url),
    "utf8",
  ),
) as { $id: string };
const validator = new Ajv({ inlineRefs: false });
validator.addSchema(schema);
function matchesSchema(name: string, result: unknown) {
  assert.equal(
    validator.validate(`${schema.$id}#/definitions/${name}`, result),
    true,
    validator.errorsText(),
  );
}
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
    heads.get(head)!.set(`${squad}/${path}`, cid);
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
        const start =
          after === null ? 0 : all.filter((e) => e.name <= after).length;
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
          const prior = head;
          head = "bchanged";
          heads.set(head, new Map(heads.get(prior)));
          seed("squad.json", {
            ...initial,
            rev: 10,
            generation: calls.rollback
              ? "22222222-2222-4222-8222-222222222222"
              : generation,
          });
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
    downloadCar() {
      throw new Error("No CAR available");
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
  const link = (path: string, cid: string) =>
    heads.get(head)!.set(`${squad}/${path}`, cid);
  return { core, calls, tree, seed, host, link };
}

await test("Runtime tags and extension files remain L1-only and untouched by Core commits", async () => {
  const { core, seed, calls } = fixture();
  seed("tags/release.json", "external");
  seed("other/file", "extension");
  const before = await core.query({ type: "stat", path: "tags/release.json" });
  for (const query of [
    { type: "tag.get", tagId: "x" },
    { type: "tag.list" },
    { type: "task.list", tagId: "x" },
  ])
    await assert.rejects(core.query(query as Query), {
      code: "INVALID_ARGUMENT",
    });
  for (const action of [
    { type: "tag.create", tagId: "x" },
    { type: "tag.setDescription", tagId: "x", description: "" },
    { type: "tag.attach", taskId: "a", tagId: "x" },
    { type: "tag.detach", taskId: "a", tagId: "x" },
    { type: "tag.remove", tagId: "x" },
  ])
    await assert.rejects(core.apply({ ...auth, action } as unknown as Apply), {
      code: "INVALID_ARGUMENT",
    });
  await core.apply({ ...auth, action: create });
  assert.deepEqual(
    await core.query({ type: "stat", path: "tags/release.json" }),
    before,
  );
  for (const [path, value] of [
    ["tags/release.json", "external"],
    ["other/file", "extension"],
  ] as const)
    assert.deepEqual(await core.query({ type: "read", path }), {
      base64: Buffer.from(value).toString("base64"),
    });
  const { base64 } = await core.query({ type: "read", path: "squad.json" });
  assert(
    !Object.hasOwn(
      JSON.parse(Buffer.from(base64, "base64").toString()) as object,
      "tags",
    ),
  );
  seed("squad.json", { ...initial, tags: [] });
  await assert.rejects(core.query(get), { code: "CORRUPT_STATE" });
  assert.equal(calls.commits, 1);
});
await test("opaque workspace roundtrips, remains Assistant-only and invalidates active proposals", async () => {
  const { core } = await proposed();
  const query = { type: "task.get", taskId: "a" } as const;
  assert.equal((await core.query(query)).workspace, "");
  const key = { type: "task.setWorkspace", taskId: "a" } as const;
  const workspace = "  D:\\foo/../repo?x#分支\n  ";
  const action = { ...key, workspace };
  await assert.rejects(core.apply({ ...worker, action }), {
    code: "FORBIDDEN",
  });
  for (const fields of [
    {},
    { mode: "none" },
    { mode: "dir", path: "abc" },
    { workspace: { mode: "none" } },
    { workspace, baseRef: "main" },
    { workspace: null },
  ])
    await assert.rejects(
      core.apply({ ...auth, action: { ...key, ...fields } } as Apply),
      { code: "INVALID_ARGUMENT" },
    );
  await core.apply({ ...auth, action });
  const task = await core.query(query);
  matchesSchema("Task", task);
  assert.equal(task.workspace, workspace);
  assert.equal(task.rev, 8);
  assert.equal(task.updatedAtRev, 8);
  assert.equal(task.stages[0]?.activeSubmissionId, null);
  assert.equal(task.stages[0].submissions[0]?.status, "superseded");
  await core.apply({ ...auth, action: { ...key, workspace: "" } });
  assert.equal((await core.query(query)).workspace, "");
});
await test("missing workspace or a legacy workspace record is corrupt, not migrated", async () => {
  const { core, seed } = fixture();
  await core.apply({ ...auth, action: create });
  const { base64 } = await core.query({
    type: "read",
    path: "tasks/a/task.json",
  });
  const record = JSON.parse(Buffer.from(base64, "base64").toString()) as Record<
    string,
    unknown
  >;
  for (const workspace of [undefined, { mode: "none" }]) {
    seed("tasks/a/task.json", { ...record, workspace });
    await assert.rejects(core.query({ type: "task.get", taskId: "a" }), {
      code: "CORRUPT_STATE",
    });
  }
});

await test("public collection queries and changed file CIDs reflect their own step", async () => {
  const { core, calls, host } = fixture();
  const results = await core.batch({
    ...auth,
    operations: [
      write({ type: "bulletin.post", text: "one" }),
      read({ type: "bulletin.get", bulletinId: "bul-1" }),
      write({ type: "bulletin.remove", bulletinId: "bul-1" }),
      read({ type: "bulletin.list" }),
      read({ type: "stat", path: "squad.json" }),
      read({ type: "list", path: "" }),
      write(create),
      read({ type: "task.stage.list", taskId: "a" }),
      write(insert),
      read({ type: "task.stage.list", taskId: "a" }),
    ],
  });
  assert.deepEqual(results[0], { id: "bul-1", text: "one", atRev: 1 });
  assert.deepEqual(results[1], []);
  const stat = results[2],
    page = results[3];
  assert(stat && "cid" in stat && page && "next" in page);
  assert.notEqual(stat.cid, "bf");
  assert.equal(page.entries.at(-1)?.cid, stat.cid);
  assert.deepEqual(results[4], []);
  assert.deepEqual(results[5], [
    await core.query({ type: "task.stage.get", ...stage }),
  ]);
  assert.equal(calls.commits, 1);
  const inspect = host.content.inspect.bind(host.content);
  host.content.inspect = (request) =>
    request.target.path === `${squad}/tasks`
      ? Promise.resolve({
          rootCid: request.target.root!,
          cid: digest,
          node: { kind: "directory" },
        })
      : inspect(request);
  host.downloadCar = () =>
    Promise.resolve({
      rootCid: digest,
      nodeCid: digest,
      stream: Readable.from([Buffer.of(1, 2, 110)]),
    });
  await assert.rejects(
    core.batch({
      ...auth,
      operations: [
        write({ type: "task.setTitle", taskId: "a", title: "new" }),
        read({ type: "stat", path: "tasks" }),
      ],
    }),
    { code: "STORAGE_ERROR", index: 1 },
  );
  assert.equal(calls.commits, 1);
});
await test("directory answers equal real IPAB commits; read only the directory CAR prefix", async () => {
  const { host, tree, calls, core } = fixture({ ...initial, name: "demo" });
  const root = "bafybeigudyp54s4h4sup4maocb7tk4nmyhhu6yx6eyl3gcgx2rrq4ybcj4";
  const assets = "bafybeib77abr6s56j46ozpj5ndimuzfg4tdlwoixhnu76zjcyssubpnjni";
  tree.set(squad, root);
  tree.set(squad + "/assets", assets);
  // Kernel 0.3.1-rc.1: initial squad.json and assets/bin containing 1 MiB of zeros.
  const prefix = Buffer.from(
    "3aa265726f6f747381d82a58250001701220d41e1fde4b87e4a8fe300e107f3571acc1cf4f62fe2617b308d7d4630e60224f6776657273696f6e01930101701220d41e1fde4b87e4a8fe300e107f3571acc1cf4f62fe2617b308d7d4630e60224f12320a24017012203ff8031f4bbe4f3cecbd3d68d0ca64a6e4c6bb39173b69ff6522c4a540bda96a12066173736574731885824012350a240170122085b9e78f9da6068153d147652b68db540465053640fecc67f6234310b1659fbe120a73717561642e6a736f6e1890010a020801",
    "hex",
  );
  let requests = 0;
  Object.assign(host, {
    downloadCar({ target }: { target: Target }) {
      requests++;
      assert.deepEqual(target, { root, path: "/" });
      return Promise.resolve({
        rootCid: root,
        nodeCid: root,
        stream: {
          async *[Symbol.asyncIterator]() {
            for (const b of prefix)
              yield await Promise.resolve(Uint8Array.of(b));
            assert.fail("payload requested");
          },
        },
      });
    },
  });
  const fileCids = [
    [
      "bafybeia4amlsdideawcibei766nq72v6hxfntr6mb3s3hn5xacrvj6rmze",
      "bafybeif7weavnhcq5cwdrlazjazpiud7ljjaky2ezkv5fmjth2yt5yb5le",
    ],
    [
      "bafybeigeeqbsqrlhfmvih2v64xuepsfsdie44z7rzhhcdogx4lfyia367i",
      "bafybeibnew5scfzihxc5gdp7qjsjjf2hianirilvdiyt3j7exrxhgu3wi4",
    ],
  ];
  host.uploadFile = (bytes) => {
    const file = JSON.parse(new TextDecoder().decode(bytes)) as {
      rev: number;
      updatedAtRev?: number;
    };
    const cid =
      fileCids[(file.updatedAtRev ?? file.rev) - 1]![
        file.updatedAtRev ? 1 : 0
      ]!;
    return Promise.resolve({ cid, protectedUntil: "1" });
  };
  host.content.commit = ({ changes, expectedHead }) => {
    calls.commits++;
    assert.equal(expectedHead, "ba");
    assert.deepEqual(
      changes.map((c) => c.cid),
      fileCids[1],
    );
    return Promise.resolve({
      previousHead: "ba",
      headCid: "bnext",
      cursor: "2",
    });
  };
  const [one, top, more, child, leaf, two] = await core.batch({
    ...auth,
    operations: [
      write(create),
      read({ type: "stat", path: "" }),
      read({ type: "list", path: "", limit: 2 }),
      read({ type: "list", path: "", after: "squad.json" }),
      read({ type: "list", path: "tasks" }),
      read({ type: "list", path: "tasks/a" }),
      write({ type: "task.setTitle", taskId: "a", title: "new" }),
      read({ type: "stat", path: "" }),
    ],
  });
  assert.deepEqual(one, {
    kind: "directory",
    cid: "bafybeia75ecys3yywtklkwmx3rbwsc57atauv7qi2ekg5yjmgoisezp4ym",
  });
  assert.deepEqual(top, {
    entries: [
      { name: "assets", kind: "directory", cid: assets },
      { name: "squad.json", kind: "file", cid: fileCids[0]![0] },
    ],
    next: "squad.json",
  });
  assert.deepEqual(more, {
    entries: [
      {
        name: "tasks",
        kind: "directory",
        cid: "bafybeiayoge2igqzw7jifog4x6rr7agjfj4htix7wdgta5cwub5zhh2reu",
      },
    ],
    next: null,
  });
  assert.deepEqual(child, {
    entries: [
      {
        name: "a",
        kind: "directory",
        cid: "bafybeiacvygyaygzoiymslyxdmxgsugzwilc2x2zdfky4doxo2bapjiwem",
      },
    ],
    next: null,
  });
  assert.deepEqual(leaf, {
    entries: [{ name: "task.json", kind: "file", cid: fileCids[0]![1] }],
    next: null,
  });
  assert.deepEqual(two, {
    kind: "directory",
    cid: "bafybeifef3w7dplhohjvnuxxwlwhjkrjunnvb2puf7ys6ct4zp5ujb2ddq",
  });
  assert.equal(calls.commits, 1);
  assert.equal(requests, 1);
});
await test("bad index, missing parents, unsafe identities, bounded retries and storage failures", async () => {
  const { host, core, seed, calls } = fixture();
  for (const path of ["", "/", "/a/../b", "/a//b", "a"])
    assert.throws(() => new api.SilvermoonCore({ squad: path, host }), {
      code: "INVALID_ARGUMENT",
    });
  for (const actor of [
    { kind: "user", keyId: "u" },
    { kind: "worker", role: "bad role" },
  ])
    await assert.rejects(
      core.apply({ ...auth, actor, action: create } as Apply),
      { code: "INVALID_ARGUMENT" },
    );
  await assert.rejects(
    core.batch({
      ...auth,
      operations: [
        write(create),
        read({ type: "task.stage.gate.list", ...stage }),
      ],
    }),
    { code: "NOT_FOUND", index: 1 },
  );
  await assert.rejects(
    core.batch({
      ...auth,
      operations: [
        write(create),
        write({ type: "task.activate", taskId: "a" }),
      ],
    }),
    { code: "INVALID_STATE", index: 1 },
  );
  assert.equal(calls.commits, 0);
  seed("squad.json", { ...initial, tasks: ["a"] });
  await assert.rejects(core.query({ type: "task.get", taskId: "a" }), {
    code: "CORRUPT_STATE",
  });
  seed("squad.json", initial);
  let commits = 0;
  host.content.commit = () => {
    commits++;
    throw failure("content.pathConflict");
  };
  await assert.rejects(core.apply({ ...auth, action: create }), {
    code: "CONFLICT",
  });
  assert.equal(commits, 3);
  host.content.commit = () => {
    throw failure("content.incomplete");
  };
  await assert.rejects(core.apply({ ...auth, action: create }), {
    code: "STORAGE_ERROR",
  });
  host.content.snapshot = () => {
    throw new Error("offline");
  };
  await assert.rejects(core.query(get), { code: "STORAGE_ERROR" });
});
type Vector = {
  name: string;
  initial: Squad;
  initialTasks?: Task[];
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
  await test(v.name, async () => {
    const { core, calls, seed, host } = fixture(v.initial);
    const initialTasks = v.initialTasks ?? [];
    if (initialTasks.length) {
      seed("squad.json", {
        ...v.initial,
        tasks: initialTasks.map((t) => t.id),
      });
      for (const task of initialTasks) {
        assert(task.resolution === undefined && task.lastInvalidation === null);
        assert(task.stages.every((s) => !s.submissions.length));
        seed(`tasks/${task.id}/task.json`, { ...task, closure: null });
      }
    }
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
    const last =
      v.method === "batch" ? (v.params as Batch).operations.at(-1) : undefined;
    const tasks =
      last?.kind === "query" &&
      last.query.type === "task.list" &&
      Array.isArray(v.result)
        ? (v.result.at(-1) as unknown)
        : initialTasks;
    const reloaded = new api.SilvermoonCore({ host, squad });
    assert.deepEqual(await reloaded.query({ type: "task.list" }), tasks);
    assert.deepEqual(await core.query({ type: "bulletin.list" }), []);
  });
await test("pinned L1 reads, pagination, isolation and missing paths", async () => {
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
await test("whole batch retries discard earlier answers, never cross generations or replay unknown commits", async () => {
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
await test("independent concurrent overlays cannot lose a write", async () => {
  const { core } = fixture();
  await Promise.all(
    ["z", "a"].map((taskId) =>
      core.apply({ ...auth, action: { type: "task.create", taskId } }),
    ),
  );
  assert.deepEqual(
    (await core.query({ type: "task.list" })).map((t) => t.id),
    ["a", "z"],
  );
  assert.equal((await core.query(get)).rev, 2);
});
await test("read own writes and freeze nested answers; sparse task access", async () => {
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
    workspace: "",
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
await test("exact input, trusted identity, damaged storage and overflow", async () => {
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
    core.apply({ ...worker, action: { type: "bulletin.post", text: "x" } }),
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
await test("verify frozen content and role, project attestations, propagate ledger consensus", async () => {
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
    core.apply({ ...worker, action: { ...action, expectedTaskRev: 0 } }),
    { code: "STALE" },
  );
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
  matchesSchema("task.listResult", await core.query({ type: "task.list" }));
});

async function proposed(withTail = false) {
  const env = fixture();
  const { core, tree } = env;
  const submissionId = withTail ? 8 : 7;
  const artifactPath = `tasks/a/stages/s/sub-${submissionId}`;
  tree.set(`${squad}/${artifactPath}`, digest);
  const gate = {
    type: "task.stage.gate.add",
    ...stage,
    gate: {
      id: "ci",
      kind: "check",
      bundlePath: "assets/contract",
      bundleDigest: digest,
      params: {},
    },
  } as const;
  await core.batch({
    ...auth,
    operations: [
      write(create),
      write({ type: "task.setTitle", taskId: "a", title: "ok" }),
      write(insert),
      write(gate),
      write({
        ...gate,
        gate: { id: "review", kind: "review", reviewer: "user" },
      }),
      ...(withTail ? [write({ ...insert, stageId: "tail" })] : []),
      write({ type: "task.activate", taskId: "a" }),
    ],
  });
  await core.apply({
    ...worker,
    action: {
      type: "task.stage.submission.propose",
      ...stage,
      expectedTaskRev: submissionId - 2,
      artifactPath,
      artifactDigest: digest,
      summary: "evidence",
    },
  });
  const action = {
    type: "task.stage.submission.check",
    ...stage,
    submissionId,
    gateId: "ci",
    decision: "pass",
  } as const;
  return { ...env, action, artifactPath };
}

await test("historical Andon survives deletion, batch reads and same-ID re-creation", async () => {
  const { core, host, calls, link, action: oldCheck } = await proposed(true);
  const taskQuery = { type: "task.get", taskId: "a" } as const;
  const stageQuery = { type: "task.stage.get", ...stage } as const;
  const before = await core.query(taskQuery);
  const raise = {
    type: "task.raiseAndon",
    ...stage,
    expectedTaskRev: before.rev,
    reason: "pause",
  } as const;
  const remove = { type: "task.stage.remove", ...stage } as const;
  const reopen = {
    type: "task.stage.reopen",
    ...stage,
    reason: "reopen",
  } as const;
  const change = {
    ...insert,
    proposer: "new-dev",
    position: { kind: "start" },
  } as const;
  await core.apply({ ...worker, action: raise });
  const stopped = await core.query(taskQuery);
  assert(stopped.andon);
  const resolve = {
    type: "task.resolveAndon",
    taskId: "a",
    expectedAndonRev: stopped.andon.atRev,
    reason: "resume",
  } as const;
  const commits = calls.commits;
  await assert.rejects(
    core.batch({
      ...auth,
      operations: [
        write(remove),
        read(taskQuery),
        write({ ...resolve, expectedAndonRev: resolve.expectedAndonRev - 1 }),
      ],
    }),
    { code: "STALE", index: 2 },
  );
  assert.equal(calls.commits, commits);
  assert.deepEqual(await core.query(taskQuery), stopped);
  const [removed] = await core.batch({
    ...auth,
    operations: [write(remove), read(taskQuery)],
  });
  assert(removed && "andon" in removed);
  assert.deepEqual(removed.andon, stopped.andon);
  const reloaded = new api.SilvermoonCore({ host, squad });
  assert.deepEqual(await reloaded.query(taskQuery), removed);
  await assert.rejects(reloaded.query(stageQuery), { code: "NOT_FOUND" });
  const [missingAgain, rebuilt, renewed] = await reloaded.batch({
    ...auth,
    operations: [
      write(change),
      write(remove),
      read(taskQuery),
      write(change),
      read(taskQuery),
      write(reopen),
      read(taskQuery),
    ],
  });
  assert(missingAgain && "stages" in missingAgain);
  assert.deepEqual(missingAgain.andon, stopped.andon);
  assert.deepEqual(
    missingAgain.stages.map((s) => s.id),
    ["tail"],
  );
  for (const result of [rebuilt, renewed]) {
    assert(result && "andon" in result);
    assert.deepEqual(result.andon, stopped.andon);
    const newStage = result.stages[0];
    assert(newStage);
    assert.equal(newStage.proposer, "new-dev");
    assert.deepEqual(newStage.gates, []);
    assert.deepEqual(newStage.submissions, []);
    assert.equal(newStage.activeSubmissionId, null);
    assert.equal(newStage.consensusRev, null);
  }
  assert.equal(calls.commits, commits + 2);

  const checkGate = {
    id: "ci",
    kind: "check",
    bundlePath: "assets/contract",
    bundleDigest: digest,
    params: {},
  } as const;
  await reloaded.apply({
    ...auth,
    action: { type: "task.stage.gate.add", ...stage, gate: checkGate },
  });
  const newWorker = { ...worker, actor: { ...worker.actor, role: "new-dev" } };
  const checker = { ...auth, actor: { kind: "check" } } as const;
  const proposal = async () => {
    const artifactPath = `tasks/a/stages/s/sub-${(await core.query(get)).rev + 1}`;
    link(artifactPath, digest);
    return {
      type: "task.stage.submission.propose",
      ...stage,
      expectedTaskRev: (await core.query(taskQuery)).rev,
      artifactPath,
      artifactDigest: digest,
      summary: "new",
    } as const;
  };
  await assert.rejects(core.apply({ ...newWorker, action: await proposal() }), {
    code: "INVALID_STATE",
  });
  await core.apply({ ...auth, action: resolve });
  await core.apply({ ...newWorker, action: await proposal() });
  const current = (await core.query(taskQuery)).stages[0]!;
  assert.equal(current.submissions[0]?.prevSubmissionId, null);
  assert(
    current.activeSubmissionId &&
      current.activeSubmissionId > oldCheck.submissionId,
  );
  await assert.rejects(core.apply({ ...checker, action: oldCheck }), {
    code: "STALE",
  });
  assert.deepEqual((await core.query(taskQuery)).stages[0], current);
  await core.apply({
    ...checker,
    action: { ...oldCheck, submissionId: current.activeSubmissionId },
  });
  assert((await core.query(taskQuery)).stages[0]?.consensusRev);
});
await test("check requires its actor and exact frozen inputs", async () => {
  const { core, action, seed, artifactPath } = await proposed();
  await assert.rejects(core.apply({ ...worker, action }), {
    code: "FORBIDDEN",
  });
  const check = { ...auth, actor: { kind: "check" }, action } as const;
  seed(artifactPath, "replaced");
  await assert.rejects(core.apply(check), { code: "CORRUPT_STATE" });
});
await test("removing the last pending gate preserves a successful check", async () => {
  const { core, action } = await proposed();
  await core.apply({ ...auth, actor: { kind: "check" }, action });
  await core.apply({
    ...auth,
    action: { type: "task.stage.gate.remove", ...stage, gateId: "review" },
  });
  const task = await core.query({ type: "task.get", taskId: "a" });
  matchesSchema("Task", task);
  assert.equal(task.status, "completed");
  assert.deepEqual(task.stages[0]?.submissions[0]?.attestations, {
    ci: { decision: "pass" },
  });
});

for (const type of ["task.raiseAndon", "task.resolveAndon"] as const)
  await test(`public ABI forbids User ${type} without writing`, async () => {
    const { core, host, calls } = await proposed();
    const task = { type: "task.get", taskId: stage.taskId } as const;
    const raise = {
      type: "task.raiseAndon",
      ...stage,
      expectedTaskRev: (await core.query(task)).rev,
      reason: "pause",
    } as const;
    if (type === "task.resolveAndon")
      await core.apply({ ...worker, action: raise });
    const before = await core.query(task);
    const squadBefore = await core.query(get);
    const { commits, snapshots } = calls;
    const action =
      type === "task.raiseAndon"
        ? raise
        : {
            type,
            taskId: stage.taskId,
            expectedAndonRev: before.andon!.atRev,
            reason: "resume",
          };
    let authorizations = 0;
    const authorize = () => {
      authorizations++;
      return true;
    };
    const entry = new api.SilvermoonCore({ host, squad, authorize });
    const user = { kind: "user", keyId: "alice" } as const;
    await assert.rejects(
      // @ts-expect-error User is not a public actor; exercise untyped callers.
      entry.apply({ ...auth, actor: user, action }),
      { code: "FORBIDDEN" },
    );
    await assert.rejects(
      entry.batch({
        ...auth,
        // @ts-expect-error User is not a public actor.
        actor: user,
        operations: [read(task), write(action)],
      }),
      { code: "FORBIDDEN" },
    );
    await assert.rejects(
      entry.batch({
        ...auth,
        // @ts-expect-error User is not a public actor.
        actor: user,
        operations: [write(action), write(create)],
      }),
      { code: "INVALID_ARGUMENT" },
    );
    assert.equal(authorizations, 0);
    assert.equal(calls.snapshots, snapshots);
    assert.equal(calls.commits, commits);
    assert.deepEqual(await core.query(task), before);
    assert.deepEqual(await core.query(get), squadBefore);
  });

await test("Andon actor, revision, evidence and terminal boundaries", async () => {
  const { core, action: check, calls } = await proposed();
  const query = { type: "task.get", taskId: "a" } as const;
  const initialTask = await core.query(query);
  const raise = {
    type: "task.raiseAndon",
    ...stage,
    reason: "pause",
    expectedTaskRev: initialTask.rev,
  } as const;
  const runner = { ...auth, actor: { kind: "runner" } } as const;
  const checker = { ...auth, actor: { kind: "check" } } as const;
  const resolve = (expectedAndonRev: number) =>
    ({
      type: "task.resolveAndon",
      taskId: "a",
      expectedAndonRev,
      reason: "resume",
    }) as const;
  let commits = calls.commits;
  await assert.rejects(core.apply({ ...auth, action: resolve(1) }), {
    code: "INVALID_STATE",
  });
  for (const actor of [auth, checker])
    await assert.rejects(core.apply({ ...actor, action: raise }), {
      code: "FORBIDDEN",
    });
  assert.equal(calls.commits, commits);
  assert.deepEqual(await core.query(query), initialTask);
  await core.apply({ ...runner, action: raise });
  const stopped = await core.query(query);
  assert(stopped.andon);
  const resume = resolve(stopped.andon.atRev);
  commits = calls.commits;
  for (const actor of [worker, runner, checker])
    await assert.rejects(core.apply({ ...actor, action: resume }), {
      code: "FORBIDDEN",
    });
  await assert.rejects(
    core.batch({
      ...worker,
      operations: [
        write({
          type: "task.setDescription",
          taskId: "a",
          description: "rollback",
        }),
        read(query),
        write(resume),
      ],
    }),
    { code: "FORBIDDEN", index: 2 },
  );
  await assert.rejects(core.apply({ ...checker, action: check }), {
    code: "INVALID_STATE",
  });
  await assert.rejects(
    core.apply({
      ...auth,
      action: {
        type: "task.stage.submission.review",
        ...stage,
        submissionId: check.submissionId,
        gateId: "review",
        via: "user-proxy",
        confirmation: "confirmed",
        decision: "approve",
      },
    }),
    { code: "INVALID_STATE" },
  );
  assert.equal(calls.commits, commits);
  assert.deepEqual(await core.query(query), stopped);
  await core.apply({ ...auth, action: resume });
  const resumed = await core.query(query);
  const resumedStage = resumed.stages[0];
  assert(resumedStage);
  assert.equal(resumedStage.activeSubmissionId, null);
  assert.equal(resumedStage.submissions[0]?.status, "superseded");
  await core.apply({
    ...worker,
    action: { ...raise, expectedTaskRev: resumed.rev },
  });
  const stoppedAgain = await core.query(query);
  await assert.rejects(core.apply({ ...auth, action: resume }), {
    code: "STALE",
  });
  assert.deepEqual(await core.query(query), stoppedAgain);
  const close = {
    type: "task.close",
    taskId: "a",
    resolution: { kind: "obsolete" },
    reason: "retired",
  } as const;
  await assert.rejects(core.apply({ ...worker, action: close }), {
    code: "FORBIDDEN",
  });
  await core.apply({ ...auth, action: close });
  const closed = await core.query(query);
  assert.equal(closed.status, "closed");
  assert.equal(closed.andon, null);
  assert.deepEqual(closed.resolution, close.resolution);
  assert.equal(closed.reason, close.reason);
  assert.equal(closed.stages[0]?.consensusRev, null);
  commits = calls.commits;
  for (const action of [
    resume,
    insert,
    { type: "task.activate", taskId: "a" },
  ] as const)
    await assert.rejects(core.apply({ ...auth, action }), { code: "TERMINAL" });
  assert.equal(calls.commits, commits);
  assert.deepEqual(await core.query(query), closed);
});

await test("deleting the final pending stage cannot complete a stopped task", async () => {
  const { core, action: check, calls } = await proposed(true);
  const query = { type: "task.get", taskId: "a" } as const;
  const tail = { ...stage, stageId: "tail" };
  await core.apply({ ...auth, actor: { kind: "check" }, action: check });
  await core.apply({
    ...auth,
    action: { type: "task.stage.gate.remove", ...stage, gateId: "review" },
  });
  const ready = await core.query(query);
  await core.apply({
    ...worker,
    action: {
      type: "task.raiseAndon",
      ...tail,
      expectedTaskRev: ready.rev,
      reason: "pause",
    },
  });
  const stopped = await core.query(query);
  assert(stopped.andon);
  const remove = { type: "task.stage.remove", ...tail } as const;
  const resolve = {
    type: "task.resolveAndon",
    taskId: "a",
    expectedAndonRev: stopped.andon.atRev,
    reason: "resume",
  } as const;
  const commits = calls.commits;
  const [trimmed] = await core.batch({
    ...auth,
    operations: [write(remove), read(query)],
  });
  assert(trimmed && "stages" in trimmed);
  assert.equal(trimmed.status, "active");
  assert.deepEqual(trimmed.andon, stopped.andon);
  assert.deepEqual(trimmed.stages, ready.stages.slice(0, 1));
  await assert.rejects(
    core.batch({
      ...auth,
      operations: [write(resolve), read(query), write(insert)],
    }),
    { code: "TERMINAL", index: 2 },
  );
  assert.equal(calls.commits, commits + 1);
  assert.deepEqual(await core.query(query), trimmed);
  const [paused, edited, reactivated, completed] = await core.batch({
    ...auth,
    operations: [
      write({ type: "task.deactivate", taskId: "a", reason: "pause" }),
      read(query),
      write({
        type: "task.setDescription",
        taskId: "a",
        description: "edited",
      }),
      read(query),
      write({ type: "task.activate", taskId: "a" }),
      read(query),
      write(resolve),
      read(query),
    ],
  });
  for (const [result, status] of [
    [paused, "backlog"],
    [edited, "backlog"],
    [reactivated, "active"],
  ] as const) {
    assert(result && "stages" in result);
    assert.equal(result.status, status);
    assert.deepEqual(result.andon, stopped.andon);
  }
  assert(completed && "stages" in completed);
  assert.equal(completed.status, "completed");
  assert.equal(completed.andon, null);
  assert.deepEqual(completed.stages, trimmed.stages);
  assert.deepEqual(await core.query(query), completed);
  assert.equal(calls.commits, commits + 2);
});
