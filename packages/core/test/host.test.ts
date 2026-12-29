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
  RootClient,
} from "@silvermoon-ai/core";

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
type Target = { root: string; path: string };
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
      data instanceof Uint8Array
        ? data
        : Buffer.from(typeof data === "string" ? data : JSON.stringify(data)),
    );
    heads.get(head)!.set(`/${path}`, cid);
  }
  seed("squad.json", meta);
  seed("assets/raw", "ab");
  tree.set(`/assets/contract`, digest);
  tree.set("/", "broot");
  const calls = {
    commits: 0,
    bindings: [] as { root: string; paths: string[] }[],
    downloads: [] as Target[],
    inspections: [] as Target[],
    lists: [] as Target[],
    cars: [] as Target[],
    uploads: 0,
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
  const host: RootClient = {
    content: {
      snapshot() {
        calls.snapshots++;
        return Promise.resolve({ headCid: head, cursor: "1" });
      },
      inspect({ target }) {
        calls.inspections.push(target);
        return Promise.resolve(resolve(target));
      },
      list({ target, after, limit }) {
        calls.lists.push(target);
        const { rootCid, cid } = resolve(target);
        const all = ["assets", "squad.json"]
          .map((name) => ({
            name,
            ...resolve({ ...target, path: `/${name}` }),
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
          const manifestCid = heads.get(prior)!.get(`/squad.json`)!;
          const manifest = JSON.parse(
            Buffer.from(files.get(manifestCid)!).toString(),
          ) as Squad;
          seed("squad.json", {
            ...manifest,
            rev: Math.max(10, manifest.rev + 1),
            generation: calls.rollback
              ? "22222222-2222-4222-8222-222222222222"
              : generation,
          });
        }
        if (expectedHead !== head) throw failure("content.headConflict");
        const next = new Map(heads.get(head));
        for (const c of changes) {
          assert(c.path.startsWith("/"));
          assert(files.has(c.cid));
          next.set(c.path, c.cid);
        }
        const previousHead = head;
        head += "a";
        heads.set(head, next);
        calls.bindings.push({
          root: expectedHead,
          paths: changes.map((c) => c.path),
        });
        if (calls.unknown) throw new Error("connection lost");
        return Promise.resolve({ headCid: head, cursor: "2", previousHead });
      },
    },
    uploadFile(source) {
      calls.uploads++;
      const cid = "bf" + "a".repeat(files.size);
      files.set(cid, source);
      return Promise.resolve({ cid, protectedUntil: "1" });
    },
    downloadCar({ target }) {
      calls.cars.push(target);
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
  tree.set(`/assets`, "bassets");
  const core = new api.SilvermoonCore({ root: host });
  const link = (path: string, cid: string) =>
    heads.get(head)!.set(`/${path}`, cid);
  function contents() {
    return [...heads.get(head)!]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, cid]) => [
        path,
        files.has(cid)
          ? { base64: Buffer.from(files.get(cid)!).toString("base64") }
          : { cid },
      ]);
  }
  function directory(path: string) {
    link(path, digest);
  }
  const unlink = (path: string) => heads.get(head)!.delete(`/${path}`);
  return { core, calls, tree, seed, host, contents, directory, link, unlink };
}

const taskFile = (id: string) => `/tasks/${id}/task.json`;
const title = { type: "task.setTitle", taskId: "a", title: "new" } as const;

await test("uses the injected root and returns its commit receipt, not a later HEAD", async () => {
  const { host: fixtureRoot, calls } = fixture();
  let head = "ba";
  const root = {
    ...fixtureRoot,
    content: {
      ...fixtureRoot.content,
      snapshot: () => Promise.resolve({ headCid: head, cursor: "1" }),
      commit: (request: Parameters<RootClient["content"]["commit"]>[0]) => {
        assert.equal(request.expectedHead, "ba");
        assert.deepEqual(
          request.changes.map(({ path }) => path),
          ["/squad.json", "/tasks/a/task.json"],
        );
        head = "blater";
        return Promise.resolve({
          previousHead: "ba",
          headCid: digest,
          cursor: "2",
        });
      },
    },
  };
  const core = new api.SilvermoonCore({ root });
  const readonly = new api.SilvermoonCore({
    root: {
      ...root,
      uploadFile() {
        assert.fail("read-only batch uploaded data");
      },
      content: {
        ...root.content,
        commit() {
          assert.fail("read-only batch submitted");
        },
      },
    },
  });
  assert.deepEqual(await readonly.batch({ operations: [read(get)] }), [
    initial,
  ]);
  assert.deepEqual(await core.apply({ ...auth, action: create }), {
    candidateCid: digest,
  });
  assert.deepEqual(
    calls.downloads,
    Array.from({ length: 2 }, () => ({
      root: "ba",
      path: "/squad.json",
    })),
  );
});

await test("rejects freezing a ledger ancestor even when absent from the pinned tree", async () => {
  const { core, calls } = fixture();
  await assert.rejects(
    core.batch({
      ...auth,
      operations: [write(create), write({ ...insert, contractPath: "tasks" })],
    }),
    { code: "INVALID_ARGUMENT", index: 1 },
  );
  assert.equal(calls.commits, 0);
  assert.equal(calls.uploads, 0);
});

await test("rejects freezing existing ledger ancestors before committing any batch writes", async () => {
  const createB = { ...create, taskId: "b" };
  for (const [path, resource, first, last] of [
    ["tasks", { ...insert, contractPath: "tasks" }, [write(create)], []],
    [
      "tasks/b",
      {
        type: "task.stage.setContract",
        ...stage,
        contractPath: "tasks/b",
        contractDigest: digest,
      },
      [],
      [write(createB)],
    ],
    [
      "tasks/b",
      {
        type: "task.stage.gate.add",
        ...stage,
        gate: {
          kind: "check",
          id: "check",
          bundlePath: "tasks/b",
          bundleDigest: digest,
          params: {},
        },
      },
      [],
      [write(createB)],
    ],
  ] as const) {
    const f = first.length ? fixture() : await tasks(["a"]);
    f.directory(path);
    const before = f.contents();
    const head = await f.host.content.snapshot();
    const measured = measure(f);
    await assert.rejects(
      f.core.batch({
        ...auth,
        operations: [
          read(get),
          ...first,
          write(resource),
          ...last,
          read({ type: "task.stage.get", ...stage }),
        ],
      }),
      { code: "INVALID_ARGUMENT", index: 1 + first.length },
    );
    assert.equal(measured().commits, 0);
    assert.equal(measured().uploads, 0);
    assert.deepEqual(await f.host.content.snapshot(), head);
    assert.deepEqual(f.contents(), before);
  }
});

await test("freezes an independent subtree under a task directory while updating the ledger", async () => {
  const f = await tasks(["a"]);
  const path = "tasks/a/stages/s/inputs";
  f.directory(path);
  const head = await f.host.content.snapshot();
  const measured = measure(f);
  const { candidateCid, answers } = await f.core.batch({
    ...auth,
    operations: [
      write({
        type: "task.stage.setContract",
        ...stage,
        contractPath: path,
        contractDigest: digest,
      }),
      write({
        type: "task.stage.gate.add",
        ...stage,
        gate: {
          kind: "check",
          id: "check",
          bundlePath: path,
          bundleDigest: digest,
          params: {},
        },
      }),
      read({ type: "stat", path }),
    ],
  });
  assert.notEqual(candidateCid, head.headCid);
  assert.deepEqual(answers, [{ kind: "directory", cid: digest }]);
  assert.deepEqual(
    measured().inspections,
    Array.from({ length: 3 }, () => ({
      path: `/${path}`,
      root: head.headCid,
    })),
  );
  assert.equal(measured().commits, 1);
});

await test("rejects a matching but unsafe historical contract when proposing", async () => {
  const f = await tasks(["a"], [{ type: "task.activate", taskId: "a" }]);
  const { base64 } = await f.core.query({
    type: "read",
    path: "tasks/a/task.json",
  });
  const record = JSON.parse(
    Buffer.from(base64, "base64").toString("utf8"),
  ) as Task;
  f.seed("tasks/a/task.json", {
    ...record,
    stages: record.stages.map((s) => ({ ...s, contractPath: "tasks/a" })),
  });
  f.directory("tasks/a");
  const { action } = await prepareSubmission(f, "a");
  const measured = measure(f);
  await assert.rejects(f.core.apply({ ...worker, action }), {
    code: "CORRUPT_STATE",
    message: "Frozen input cannot reference a ledger ancestor",
  });
  assert.equal(measured().commits, 0);
});

await test("reports explicit temporary root rejections and never retries invalid receipts", async () => {
  for (const [hostCode, error] of [
    ["temporaryRoot.forbidden", { code: "FORBIDDEN" }],
    [
      "temporaryRoot.gone",
      { code: "STORAGE_ERROR", message: "temporaryRoot.gone" },
    ],
    [
      "temporaryRoot.limit",
      { code: "STORAGE_ERROR", message: "temporaryRoot.limit" },
    ],
    [
      "temporaryRoot.protectionUnavailable",
      { code: "STORAGE_ERROR", message: "temporaryRoot.protectionUnavailable" },
    ],
  ] as const) {
    const { core, host, calls } = fixture();
    host.content.commit = () => {
      throw failure(hostCode);
    };
    await assert.rejects(core.apply({ ...auth, action: create }), error);
    assert.equal(calls.snapshots, 1);
    host.content.snapshot = () => {
      throw failure(hostCode);
    };
    await assert.rejects(core.query(get), error);
  }
  for (const [headCid, previousHead] of [
    ["bad cid", "ba"],
    ["bac", "bb"],
  ] as const) {
    const { core, host, calls } = fixture();
    host.content.commit = () =>
      Promise.resolve({ headCid, previousHead, cursor: "2" });
    await assert.rejects(
      core.batch({ ...auth, operations: [write(create), read(get)] }),
      {
        code: "COMMIT_UNKNOWN",
      },
    );
    assert.equal(calls.snapshots, 1);
  }
});

const priority = {
  type: "task.setPriority",
  taskId: "a",
  priority: "high",
} as const;
const close = {
  type: "task.close",
  taskId: "a",
  reason: "done",
  resolution: { kind: "obsolete" },
} as const;
function ledger(taskId: string, target: string, stageId = "s"): Action {
  return {
    type: "task.stage.gate.add",
    taskId,
    stageId,
    gate: {
      kind: "ledger",
      id: `wait-${target}`,
      op: "task-terminal",
      taskId: target,
      acceptedStatuses: ["completed", "closed"],
    },
  };
}
async function prepareSubmission(
  f: ReturnType<typeof fixture>,
  taskId: string,
  stageId = "s",
) {
  const task = await f.core.query({ type: "task.get", taskId });
  const { rev } = await f.core.query(get);
  const artifactPath = `tasks/${taskId}/stages/${stageId}/sub-${rev + 1}`;
  f.directory(artifactPath);
  f.seed(`${artifactPath}/evidence.txt`, `evidence for ${taskId}`);
  return {
    id: rev + 1,
    action: {
      type: "task.stage.submission.propose",
      taskId,
      stageId,
      expectedTaskRev: task.rev,
      artifactPath,
      artifactDigest: digest,
      summary: "evidence",
    },
  } as const;
}
async function submit(
  f: ReturnType<typeof fixture>,
  taskId: string,
  stageId = "s",
) {
  const { id, action } = await prepareSubmission(f, taskId, stageId);
  await f.core.apply({ ...worker, action });
  return id;
}
async function tasks(ids: string[], actions: Action[] = []) {
  const f = fixture();
  for (const id of ids) {
    f.directory(`assets/${id}`);
    f.seed(`assets/${id}/contract.txt`, `contract for ${id}`);
  }
  await f.core.batch({
    ...auth,
    operations: [
      ...ids.flatMap((taskId) => [
        write({ ...create, taskId }),
        write({ ...title, taskId, title: "initial title" }),
        write({ ...insert, taskId, contractPath: `assets/${taskId}` }),
      ]),
      ...actions.map(write),
    ],
  });
  return f;
}

function measure({ calls }: ReturnType<typeof fixture>) {
  const start = {
    downloads: calls.downloads.length,
    inspections: calls.inspections.length,
    lists: calls.lists.length,
    cars: calls.cars.length,
    bindings: calls.bindings.length,
  };
  const commits = calls.commits;
  const uploads = calls.uploads;
  return () => ({
    downloads: calls.downloads.slice(start.downloads),
    inspections: calls.inspections.slice(start.inspections),
    lists: calls.lists.slice(start.lists),
    cars: calls.cars.slice(start.cars),
    bindings: calls.bindings.slice(start.bindings),
    commits: calls.commits - commits,
    uploads: calls.uploads - uploads,
  });
}
type Measurement = ReturnType<ReturnType<typeof measure>>;
function metadataReads(io: Measurement, ids: string[]) {
  assert.deepEqual(
    io.downloads.map((t) => t.path).sort(),
    [`/squad.json`, ...ids.map(taskFile)].sort(),
  );
}

for (const size of [4, 24]) {
  for (const action of [title, priority]) {
    await test(`local IO: ${action.type} with ${size} tasks`, async () => {
      const others = Array.from({ length: size - 1 }, (_, i) => `d${i}`);
      const f = await tasks(
        ["a", ...others],
        others.map((taskId) => ({ type: "task.activate", taskId })),
      );
      for (const taskId of others) await submit(f, taskId);
      const query = { type: "task.get", taskId: "a" } as const;
      const field = action.type === "task.setTitle" ? "title" : "priority";
      const expected =
        action.type === "task.setTitle" ? action.title : action.priority;
      assert.notEqual((await f.core.query(query))[field], expected);
      const before = f.contents();
      const measured = measure(f);
      const result = await f.core.apply({ ...auth, action });
      const io = measured();
      assert.equal((await f.core.query(query))[field], expected);
      if (process.env.SILVERMOON_HOST_TRACE === "1") {
        console.log(
          JSON.stringify({
            case: `${action.type}/${size}`,
            before,
            result,
            tree: f.contents(),
            io,
          }),
        );
        return;
      }
      metadataReads(io, ["a"]);
      assert.deepEqual([...io.inspections, ...io.cars, ...io.lists], []);
      assert.deepEqual(
        io.bindings.flatMap((b) => b.paths),
        [`/squad.json`, taskFile("a")],
      );
    });
  }
}

async function compareCase(
  name: string,
  f: ReturnType<typeof fixture>,
  run: () => Promise<unknown>,
) {
  const before = f.contents();
  const measured = measure(f);
  let result: unknown;
  try {
    result = await run();
  } catch (error) {
    if (!(error instanceof api.CoreError)) throw error;
    result = { code: error.code, index: error.index };
    assert.deepEqual(f.contents(), before);
  }
  const io = measured();
  if (process.env.SILVERMOON_HOST_TRACE === "1") {
    console.log(
      JSON.stringify({ case: name, before, result, tree: f.contents(), io }),
    );
    return;
  }
  return { result, io };
}

await test("local IO: create, duplicate and orphan", async () => {
  const f = await tasks(["a", "d"]);
  const action = { ...create, taskId: "x" };
  const apply = () => f.core.apply({ ...auth, action });
  const newTask = await compareCase("new task", f, apply);
  const duplicate = await compareCase("duplicate task", f, apply);
  const orphanPath = "tasks/y/task.json";
  f.seed(orphanPath, "{}");
  const orphan = await compareCase("orphan task", f, () =>
    f.core.apply({ ...auth, action: { ...create, taskId: "y" } }),
  );
  if (!newTask || !duplicate || !orphan) return;
  metadataReads(newTask.io, []);
  assert.deepEqual(
    newTask.io.inspections.map((t) => t.path),
    [taskFile("x")],
  );
  metadataReads(duplicate.io, ["x"]);
  assert.deepEqual(duplicate.result, {
    code: "ALREADY_EXISTS",
    index: undefined,
  });
  assert.equal(duplicate.io.commits, 0);
  metadataReads(orphan.io, []);
  assert.deepEqual(
    orphan.io.inspections.map((t) => t.path),
    [taskFile("y")],
  );
  assert.deepEqual(orphan.result, { code: "CORRUPT_STATE", index: undefined });
  assert.equal(orphan.io.commits, 0);
});

await test("local IO: new Ledger edges traverse the historical closure, including future stages", async () => {
  const f = await tasks(
    ["a", "b", "c", "d"],
    [
      { ...insert, taskId: "b", stageId: "future" },
      ledger("a", "b"),
      ledger("b", "c", "future"),
    ],
  );
  for (const [source, target, ids, code] of [
    ["c", "absent", ["c"], "NOT_FOUND"],
    ["c", "c", ["c"], "CYCLE"],
    ["b", "a", ["a", "b", "c"], "CYCLE"],
    ["c", "a", ["a", "b", "c"], "CYCLE"],
    ["a", "c", ["a", "b", "c"], null],
  ] as const) {
    const sample = await compareCase(`edge ${source}/${target}`, f, () =>
      f.core.batch({
        ...auth,
        operations: [
          write({ ...title, taskId: source }),
          write(ledger(source, target)),
        ],
      }),
    );
    if (!sample) continue;
    metadataReads(sample.io, [...ids]);
    assert.deepEqual(
      sample.result,
      code
        ? { code, index: 1 }
        : {
            answers: [],
            candidateCid: (await f.host.content.snapshot()).headCid,
          },
    );
    assert.equal(sample.io.commits, code ? 0 : 1);
  }
  await f.core.apply({ ...auth, action: { ...close, taskId: "b" } });
  const sample = await compareCase("terminal edge cutoff", f, () =>
    f.core.apply({ ...auth, action: ledger("c", "b") }),
  );
  if (!sample) return;
  metadataReads(sample.io, ["b", "c"]);
  assert.deepEqual(sample.result, {
    candidateCid: (await f.host.content.snapshot()).headCid,
  });
});

for (const mode of ["complete", "close"] as const) {
  await test(`local IO: ${mode} scans and propagates to a reverse-ordered fixed point`, async () => {
    const f = await tasks(
      ["z", "b", "a", "d", "m"],
      [
        ledger("a", "b"),
        ledger("b", "z"),
        {
          type: "task.stage.gate.add",
          taskId: "m",
          stageId: "s",
          gate: {
            kind: "ledger",
            id: "opposite",
            op: "task-terminal",
            taskId: "z",
            acceptedStatuses: [mode === "complete" ? "closed" : "completed"],
          },
        },
        ...["a", "b", "z", "m"].map((taskId) => ({
          type: "task.activate" as const,
          taskId,
        })),
        ...["one", "two"].map((id) => ({
          type: "task.stage.gate.add" as const,
          taskId: "z",
          stageId: "s",
          gate: { kind: "review" as const, id, reviewer: "user" },
        })),
      ],
    );
    for (const [taskId, closure] of [
      ["a", ["a", "b", "z"]],
      ["b", ["b", "z"]],
      ["m", ["m", "z"]],
    ] as const) {
      const proposalIO = measure(f);
      // submit also reads the task's revision and the squad revision up front.
      await submit(f, taskId);
      if (process.env.SILVERMOON_HOST_TRACE !== "1") {
        assert.deepEqual(
          proposalIO()
            .downloads.map((t) => t.path)
            .sort(),
          [
            ...closure.flatMap((id) => [taskFile(id), taskFile(id)]),
            ...Array<string>(3).fill(`/squad.json`),
          ].sort(),
        );
      }
    }
    const submissionId = await submit(f, "z");
    const review = {
      type: "task.stage.submission.review",
      taskId: "z",
      stageId: "s",
      submissionId,
      gateId: "one",
      decision: "approve",
      via: "user-proxy",
      confirmation: "confirmed",
    } as const;
    const partial = await compareCase(`partial ${mode}`, f, () =>
      f.core.apply({ ...auth, action: review }),
    );
    if (partial) {
      metadataReads(partial.io, ["z"]);
      assert.deepEqual(partial.result, {
        candidateCid: (await f.host.content.snapshot()).headCid,
      });
    }
    const sample = await compareCase(mode, f, () =>
      f.core.batch({
        ...auth,
        operations: [
          write({ ...title, taskId: "d", title: "staged" }),
          write({ ...create, taskId: "x" }),
          write(
            mode === "complete"
              ? { ...review, gateId: "two" }
              : { ...close, taskId: "z" },
          ),
          read({ type: "task.list" }),
        ],
      }),
    );
    if (!sample) return;
    metadataReads(sample.io, ["a", "b", "d", "m", "z"]);
    assert.equal(sample.io.commits, 1);
    assert.deepEqual(
      sample.io.bindings.flatMap((b) => b.paths).sort(),
      [`/squad.json`, ...["a", "b", "d", "x", "z"].map(taskFile)].sort(),
    );
    const all = await f.core.query({ type: "task.list" });
    const [a, b, d, m, x, z] = all;
    assert.deepEqual(
      all.map((t) => t.id),
      ["a", "b", "d", "m", "x", "z"],
    );
    const rev = (await f.core.query(get)).rev;
    for (const task of [a!, b!]) {
      assert.equal(task.status, "completed");
      assert.equal(task.stages[0]?.consensusRev, rev);
    }
    assert.equal(d?.title, "staged");
    assert.equal(m?.status, "active");
    assert.equal(x?.status, "backlog");
    assert.equal(z?.status, mode === "complete" ? "completed" : "closed");
    assert.deepEqual(sample.result, {
      answers: [all],
      candidateCid: (await f.host.content.snapshot()).headCid,
    });
  });
}
await test("local IO: mixed writes and reads replay from the new root on conflict", async () => {
  const f = await tasks(["a", "d"]);
  f.calls.conflict = true;
  const sample = await compareCase("mixed batch with conflict", f, () =>
    f.core.batch({
      ...auth,
      operations: [
        read(get),
        write(title),
        write({ ...create, taskId: "x" }),
        read({ type: "task.get", taskId: "x" }),
        read({ type: "read", path: "tasks/x/task.json" }),
        read({ type: "stat", path: "tasks/x/task.json" }),
        write({ ...priority, taskId: "x" }),
        read({ type: "task.get", taskId: "x" }),
      ],
    }),
  );
  if (!sample) return;
  const { io, result } = sample;
  assert.equal(io.commits, 2);
  assert.equal(io.bindings.length, 1);
  assert.deepEqual(io.downloads, [
    { root: "baa", path: `/squad.json` },
    { root: "baa", path: taskFile("a") },
    { root: "bchanged", path: `/squad.json` },
    { root: "bchanged", path: taskFile("a") },
  ]);
  const x = await f.core.query({ type: "task.get", taskId: "x" });
  assert(result && typeof result === "object" && "answers" in result);
  const { answers } = result;
  assert(Array.isArray(answers));
  assert.deepEqual(answers[0], { ...initial, rev: 10 });
  assert.deepEqual(answers[1], { ...x, priority: "normal", updatedAtRev: 12 });
  assert.deepEqual(answers[4], x);
  assert.equal(x.priority, "high");
});

await test("local IO: nonfinal consensus, trial rejection and structural completion", async () => {
  for (const complete of [false, true]) {
    const f = await tasks(
      ["a", "d"],
      [
        { ...insert, stageId: "tail" },
        ...(complete ? [] : [{ ...insert, stageId: "extra" }]),
        { type: "task.activate", taskId: "a" },
      ],
    );
    const query = { type: "task.get", taskId: "a" } as const;
    const { id, action } = await prepareSubmission(f, "a");
    const proposal = await compareCase(
      `nonfinal consensus/${complete}`,
      f,
      () => f.core.apply({ ...worker, action }),
    );
    const ready = await f.core.query(query);
    assert.equal(ready.status, "active");
    const [first] = ready.stages;
    assert(first);
    assert.equal(first.consensusRev, id);
    assert.equal(first.submissions[0]?.status, "consensual");
    if (proposal) {
      metadataReads(proposal.io, ["a"]);
      assert.equal(proposal.io.bindings.length, 1);
      assert.deepEqual(
        proposal.io.inspections.map(({ path }) => path),
        [`/assets/a`, `/${action.artifactPath}`],
      );
    }

    const remove = {
      type: "task.stage.remove",
      taskId: "a",
      stageId: "tail",
    } as const;
    if (!complete) {
      const rejected = await compareCase("trial rejection", f, () =>
        f.core.batch({
          ...auth,
          operations: [write({ ...remove, stageId: "missing" })],
        }),
      );
      if (rejected) {
        assert.deepEqual(rejected.result, { code: "NOT_FOUND", index: 0 });
        metadataReads(rejected.io, ["a"]);
        assert.deepEqual(rejected.io.bindings, []);
        assert.deepEqual(rejected.io.inspections, []);
        assert.equal(rejected.io.commits, 0);
      }
    }
    const trimmed = await compareCase(
      `structural completion/${complete}`,
      f,
      () => f.core.batch({ ...auth, operations: [write(remove), read(query)] }),
    );
    const task = await f.core.query(query);
    assert.equal(task.status, complete ? "completed" : "active");
    assert.deepEqual(
      task.stages.map((s) => s.id),
      complete ? ["s"] : ["s", "extra"],
    );
    assert.deepEqual(task.stages[0], ready.stages[0]);
    if (trimmed) {
      assert.deepEqual(trimmed.result, {
        answers: [task],
        candidateCid: (await f.host.content.snapshot()).headCid,
      });
      metadataReads(trimmed.io, complete ? ["a", "d"] : ["a"]);
      assert.deepEqual(
        trimmed.io.bindings.flatMap((b) => b.paths),
        [`/squad.json`, taskFile("a")],
      );
    }
  }
});

await test("partial expansion still validates history against the original manifest", async () => {
  for (const defect of ["future revision", "dangling reference"] as const) {
    const f = await tasks(["a", "d"]);
    const { base64 } = await f.core.query({
      type: "read",
      path: "tasks/d/task.json",
    });
    const raw = JSON.parse(Buffer.from(base64, "base64").toString()) as Record<
      string,
      unknown
    >;
    const { rev } = await f.core.query(get);
    if (defect === "future revision") raw.updatedAtRev = rev + 1;
    else {
      raw.status = "closed";
      raw.closure = {
        atRev: rev,
        reason: "historical",
        resolution: { kind: "duplicate-to", refTaskId: "x" },
      };
      raw.rev = rev - 1;
    }
    f.seed("tasks/d/task.json", raw);
    const before = f.contents();
    const io = measure(f);
    await assert.rejects(
      f.core.batch({
        ...auth,
        operations: [
          write({ ...create, taskId: "x" }),
          read({ type: "task.list" }),
        ],
      }),
      { code: "CORRUPT_STATE", index: 1 },
    );
    assert.equal(io().commits, 0);
    assert.deepEqual(f.contents(), before);
    const local = measure(f);
    await f.core.apply({ ...auth, action: title });
    metadataReads(local(), ["a"]);
    // Restore the original revision so the point read still observes the bad record.
    f.seed("squad.json", { ...initial, rev, tasks: ["a", "d"] });
    await assert.rejects(f.core.query({ type: "task.get", taskId: "d" }), {
      code: "CORRUPT_STATE",
    });
  }
});

await test("partial expansion detects original duplicate submissions after stage removal", async () => {
  for (const duplicate of [true, false]) {
    const f = await tasks(
      ["a", "b", "d"],
      [
        { ...insert, stageId: "later" },
        { type: "task.activate", taskId: "a" },
        { type: "task.activate", taskId: "b" },
      ],
    );
    const id = await submit(f, "a");
    const otherId = await submit(f, "b");
    assert.notEqual(id, otherId);
    if (duplicate) {
      const { base64 } = await f.core.query({
        type: "read",
        path: "tasks/b/task.json",
      });
      const raw = JSON.parse(Buffer.from(base64, "base64").toString()) as {
        stages: { submissions: { id: number; artifactPath: string }[] }[];
      };
      const sub = raw.stages[0]!.submissions[0]!;
      sub.id = id;
      sub.artifactPath = `tasks/b/stages/s/sub-${id}`;
      f.directory(sub.artifactPath);
      f.seed("tasks/b/task.json", raw);
    }
    for (const taskId of ["a", "b"])
      assert.equal(
        (await f.core.query({ type: "task.get", taskId })).id,
        taskId,
      );
    if (duplicate)
      await assert.rejects(f.core.query({ type: "task.list" }), {
        code: "CORRUPT_STATE",
      });
    const before = f.contents();
    const measured = measure(f);
    const run = () =>
      f.core.batch({
        ...auth,
        operations: [
          write({ type: "task.stage.remove", ...stage }),
          read({ type: "task.list" }),
        ],
      });
    if (duplicate) {
      await assert.rejects(run(), { code: "CORRUPT_STATE", index: 1 });
      assert.equal(measured().commits, 0);
      assert.deepEqual(measured().bindings, []);
      assert.deepEqual(
        measured().downloads.map(({ path }) => path),
        [`/squad.json`, taskFile("a"), taskFile("b")],
      );
      assert.deepEqual(measured().inspections, []);
      assert.deepEqual(f.contents(), before);
    } else {
      const { answers } = await run();
      const io = measured();
      const all = await f.core.query({ type: "task.list" });
      assert.deepEqual(answers, [all]);
      assert.deepEqual(
        all[0]?.stages.map((s) => s.id),
        ["later"],
      );
      metadataReads(io, ["a", "b", "d"]);
      assert.equal(io.bindings.length, 1);
    }
  }
});

for (const defect of ["cycle", "wrong ID", "invalid UTF-8"] as const) {
  await test(`local IO: rejects historical dependency ${defect}`, async () => {
    const f = await tasks(["a", "b", "d"], [ledger("a", "b")]);
    const path = "tasks/b/task.json";
    const { base64 } = await f.core.query({ type: "read", path });
    const raw = JSON.parse(Buffer.from(base64, "base64").toString()) as {
      id: string;
      stages: { gates: unknown[] }[];
    };
    if (defect === "cycle") {
      const edge = ledger("b", "a");
      assert(edge.type === "task.stage.gate.add");
      raw.stages[0]!.gates.push(edge.gate);
    }
    if (defect === "wrong ID") raw.id = "d";
    f.seed(path, defect === "invalid UTF-8" ? Uint8Array.of(0xff) : raw);
    const sample = await compareCase(`historical dependency ${defect}`, f, () =>
      f.core.batch({ ...auth, operations: [write(title)] }),
    );
    if (!sample) return;
    assert.deepEqual(sample.result, { code: "CORRUPT_STATE", index: 0 });
    metadataReads(sample.io, ["a", "b"]);
    assert.deepEqual(sample.io.inspections, []);
    assert.deepEqual(sample.io.bindings, []);
    assert.equal(sample.io.commits, 0);
  });
}

for (const [object, defect] of [
  ["contract", "missing"],
  ["contract", "replaced"],
  ["check bundle", "missing"],
  ["check bundle", "replaced"],
  ["artifact", "replaced"],
] as const) {
  await test(`local IO: ${object} ${defect} rejects frozen verification`, async () => {
    const bundlePath = "assets/contract";
    const f = await tasks(
      ["a", "d"],
      [
        { type: "task.activate", taskId: "a" },
        {
          type: "task.stage.gate.add",
          ...stage,
          gate: {
            kind: "check",
            id: "ci",
            bundlePath,
            bundleDigest: digest,
            params: {},
          },
        },
        {
          type: "task.stage.gate.add",
          ...stage,
          gate: { kind: "review", id: "review", reviewer: "user" },
        },
      ],
    );
    const submissionId = await submit(f, "a");
    const contractPath = "assets/a";
    const artifactPath = `tasks/a/stages/s/sub-${submissionId}`;
    const path =
      object === "contract"
        ? contractPath
        : object === "check bundle"
          ? bundlePath
          : artifactPath;
    if (defect === "missing") assert.equal(f.unlink(path), true);
    else f.link(path, "breplaced");
    const check = object === "check bundle";
    const sample = await compareCase(`frozen ${object}/${defect}`, f, () =>
      check
        ? f.core.apply({
            ...auth,
            actor: { kind: "check" },
            action: {
              type: "task.stage.submission.check",
              ...stage,
              submissionId,
              gateId: "ci",
              decision: "pass",
            },
          })
        : f.core.batch({
            ...auth,
            operations: [
              write(title),
              read({ type: "task.get", taskId: "a" }),
              write({
                type: "task.stage.submission.review",
                ...stage,
                submissionId,
                gateId: "review",
                decision: "approve",
                via: "user-proxy",
                confirmation: "confirmed",
              }),
            ],
          }),
    );
    if (!sample) return;
    assert.deepEqual(sample.result, {
      code: "CORRUPT_STATE",
      index: check ? undefined : 2,
    });
    metadataReads(sample.io, ["a"]);
    const inspected = [contractPath, artifactPath, bundlePath];
    assert.deepEqual(
      sample.io.inspections.map((t) => t.path),
      inspected.slice(0, inspected.indexOf(path) + 1).map((p) => `/${p}`),
    );
    assert.deepEqual(sample.io.bindings, []);
    assert.equal(sample.io.commits, 0);
  });
}

await test("terminal trial validates unrelated history before making any binding", async () => {
  const f = await tasks(["a", "d"], [{ type: "task.activate", taskId: "a" }]);
  const { rev } = await f.core.query(get);
  const target = await f.core.query({ type: "task.get", taskId: "a" });
  const artifactPath = `tasks/a/stages/s/sub-${rev + 2}`;
  f.directory(artifactPath);
  f.seed("tasks/d/task.json", "{");
  const before = f.contents();
  const measured = measure(f);
  await assert.rejects(
    f.core.batch({
      ...worker,
      operations: [
        write(title),
        write({
          type: "task.stage.submission.propose",
          ...stage,
          expectedTaskRev: target.rev,
          artifactPath,
          artifactDigest: digest,
          summary: "evidence",
        }),
      ],
    }),
    { code: "CORRUPT_STATE", index: 1 },
  );
  const io = measured();
  metadataReads(io, ["a", "d"]);
  assert.equal(io.commits, 0);
  assert.deepEqual(io.inspections, []);
  assert.deepEqual(f.contents(), before);
});

await test("local writes classify squad, stage structure, and task lifecycle actions", async () => {
  const f = await tasks(["a", "d", "x"], [ledger("a", "d")]);
  const apply = async (
    action: Action,
    identity: typeof auth | typeof worker = auth,
  ) => {
    const measured = measure(f);
    await f.core.apply({ ...identity, action });
    const io = measured();
    metadataReads(io, "taskId" in action ? ["a", "d"] : []);
    assert.equal(io.commits, 1);
    const frozen =
      "contractPath" in action
        ? action.contractPath
        : "gate" in action && action.gate.kind === "check"
          ? action.gate.bundlePath
          : undefined;
    assert.deepEqual(
      io.inspections.map((t) => t.path),
      frozen ? [`/${frozen}`] : [],
    );
  };
  const bulletinId = `bul-${(await f.core.query(get)).rev + 3}`;
  for (const action of [
    { type: "squad.setName", name: "new squad" },
    { type: "squad.setDescription", description: "detail" },
    { type: "bulletin.post", text: "notice" },
    { type: "bulletin.remove", bulletinId },
    { type: "task.setDescription", taskId: "a", description: "detail" },
    { type: "task.setWorkspace", taskId: "a", workspace: "opaque" },
    { type: "task.directive.post", taskId: "a", text: "do this" },
    { ...insert, stageId: "later" },
    {
      type: "task.stage.setContract",
      ...stage,
      contractPath: "assets/contract",
      contractDigest: digest,
    },
    { type: "task.stage.setProposer", ...stage, proposer: "qa" },
    { type: "task.stage.reopen", ...stage, reason: "rework" },
    {
      type: "task.stage.gate.add",
      ...stage,
      gate: { kind: "review", id: "qa", reviewer: "qa" },
    },
    {
      type: "task.stage.gate.add",
      ...stage,
      gate: {
        kind: "check",
        id: "ci",
        bundlePath: "assets/contract",
        bundleDigest: digest,
        params: {},
      },
    },
    { type: "task.activate", taskId: "a" },
    { type: "task.stage.remove", taskId: "a", stageId: "later" },
    { type: "task.stage.gate.remove", ...stage, gateId: "qa" },
  ] satisfies Action[])
    await apply(action);
  const task = await f.core.query({ type: "task.get", taskId: "a" });
  await apply(
    {
      type: "task.raiseAndon",
      ...stage,
      expectedTaskRev: task.rev,
      reason: "hold",
    },
    worker,
  );
  await apply({
    type: "task.resolveAndon",
    taskId: "a",
    expectedAndonRev: (await f.core.query(get)).rev,
    reason: "resolved",
  });
  await apply({ type: "task.deactivate", taskId: "a", reason: "pause" });
  assert.equal(
    (await f.core.query({ type: "task.get", taskId: "a" })).status,
    "backlog",
  );
});

for (const kind of ["review", "check"] as const) {
  await test(`negative ${kind} only reads its own task and frozen evidence`, async () => {
    const f = await tasks(
      ["a", "d"],
      [
        { type: "task.activate", taskId: "a" },
        {
          type: "task.stage.gate.add",
          ...stage,
          gate:
            kind === "review"
              ? { kind, id: "qa", reviewer: "dev" }
              : {
                  kind,
                  id: "qa",
                  bundlePath: "assets/contract",
                  bundleDigest: digest,
                  params: {},
                },
        },
      ],
    );
    const submissionId = await submit(f, "a");
    const measured = measure(f);
    await f.core.apply(
      kind === "review"
        ? {
            ...worker,
            action: {
              type: "task.stage.submission.review",
              ...stage,
              gateId: "qa",
              submissionId,
              decision: "reject",
              via: "role",
              reason: "not yet",
            },
          }
        : {
            ...auth,
            actor: { kind: "check" },
            action: {
              type: "task.stage.submission.check",
              ...stage,
              gateId: "qa",
              submissionId,
              decision: "fail",
              reason: "not yet",
            },
          },
    );
    const io = measured();
    metadataReads(io, ["a"]);
    assert.deepEqual(
      io.inspections.map((t) => t.path),
      [
        `/assets/a`,
        `/tasks/a/stages/s/sub-${submissionId}`,
        ...(kind === "check" ? [`/assets/contract`] : []),
      ],
    );
    assert.equal(
      (
        await f.core.query({
          type: "task.stage.submission.get",
          ...stage,
          submissionId,
        })
      ).status,
      "failed",
    );
  });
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
  const { answers: results } = await core.batch({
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
    request.target.path === `/tasks`
      ? Promise.resolve({
          rootCid: request.target.root,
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
  tree.set("/", root);
  tree.set("/assets", assets);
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
  const {
    answers: [one, top, more, child, leaf, two],
  } = await core.batch({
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
  for (const options of [
    {},
    { host, squad: "/old" },
    { root: host, host },
    { root: host, squad: "/old" },
  ])
    assert.throws(() => Reflect.construct(api.SilvermoonCore, [options]), {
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
    const answers = Array.isArray(v.result)
      ? v.result
      : (v.result as { answers?: unknown[] } | undefined)?.answers;
    const tasks =
      last?.kind === "query" && last.query.type === "task.list" && answers
        ? (answers.at(-1) as unknown)
        : initialTasks;
    const reloaded = new api.SilvermoonCore({ root: host });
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
  assert.deepEqual(calls.downloads, [{ root: "ba", path: `/assets/raw` }]);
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
    {
      answers: [
        { ...initial, rev: 10 },
        { ...initial, rev: 11 },
      ],
      candidateCid: "bchangeda",
    },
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
  const {
    answers: [before, after, raw],
  } = await core.batch({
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
    new api.SilvermoonCore({ root: host, authorize: () => false }).apply({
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
  tree.set(`/tasks/a/stages/s/sub-9`, digest);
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
  tree.set(`/${artifactPath}`, digest);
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
  const {
    answers: [removed],
  } = await core.batch({
    ...auth,
    operations: [write(remove), read(taskQuery)],
  });
  assert(removed && "andon" in removed);
  assert.deepEqual(removed.andon, stopped.andon);
  const reloaded = new api.SilvermoonCore({ root: host });
  assert.deepEqual(await reloaded.query(taskQuery), removed);
  await assert.rejects(reloaded.query(stageQuery), { code: "NOT_FOUND" });
  const {
    answers: [missingAgain, rebuilt, renewed],
  } = await reloaded.batch({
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
  const f = await proposed();
  const { core, action } = f;
  await core.apply({ ...auth, action: { ...create, taskId: "d" } });
  const checkIO = measure(f);
  await core.apply({ ...auth, actor: { kind: "check" }, action });
  metadataReads(checkIO(), ["a"]);
  const removalIO = measure(f);
  await core.apply({
    ...auth,
    action: { type: "task.stage.gate.remove", ...stage, gateId: "review" },
  });
  metadataReads(removalIO(), ["a", "d"]);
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
    const entry = new api.SilvermoonCore({ root: host, authorize });
    const user = { kind: "user", keyId: "alice" } as const;
    await assert.rejects(
      // @ts-expect-error User is not a public actor; exercise untyped callers.
      entry.apply({ ...auth, actor: user, action }),
      { code: "FORBIDDEN" },
    );
    await assert.rejects(
      // @ts-expect-error User is not a public actor.
      entry.batch({
        ...auth,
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
  const {
    answers: [trimmed],
  } = await core.batch({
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
  const {
    answers: [paused, edited, reactivated, completed],
  } = await core.batch({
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
