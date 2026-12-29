import { SilvermoonCore, abiVersion, CoreError } from "@silvermoon-ai/core";
import type {
  Action,
  Answer,
  WriteBatch,
  Query,
  RootClient,
  Task,
  Apply,
} from "@silvermoon-ai/core";

if (String(abiVersion) !== "0.2.0") throw new Error("Unexpected ABI");
const generation = "00000000-0000-4000-8000-000000000001";
const envelope = {
  actor: { kind: "assistant" },
  expectedGeneration: generation,
} as const;
const action: Action = { type: "task.create", taskId: "example" };
const write: Apply = { ...envelope, action };
const q = { type: "task.get", taskId: "example" } satisfies Query;
const contractDigest =
  "bafybeiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const batch: WriteBatch = {
  ...envelope,
  operations: [
    {
      kind: "apply",
      action: { type: "task.setTitle", taskId: "example", title: "Example" },
    },
    { kind: "query", query: q },
    {
      kind: "apply",
      action: {
        type: "task.setWorkspace",
        taskId: "example",
        workspace: "  opaque://repo  ",
      },
    },
  ],
};
async function smoke(): Promise<Answer<typeof q>> {
  const paths = new Map([
    ["/squad.json", "ba"],
    ["/assets/contract", contractDigest],
  ]);
  const files = new Map<string, Uint8Array>([
    [
      "ba",
      new TextEncoder().encode(
        JSON.stringify({ generation, rev: 0, name: "demo", description: "" }),
      ),
    ],
  ]);
  const host: RootClient = {
    content: {
      snapshot: () => Promise.resolve({ headCid: "bhead", cursor: "1" }),
      inspect({ target }) {
        const cid = paths.get(target.path);
        if (!cid)
          throw Object.assign(new Error("absent"), {
            code: "content.notFound",
          });
        return Promise.resolve({
          cid,
          rootCid: target.root,
          node: { kind: files.has(cid) ? "file" : "directory" },
        });
      },
      list() {
        throw new Error("Unexpected list");
      },
      commit({ changes }) {
        for (const change of changes) paths.set(change.path, change.cid);
        return Promise.resolve({
          headCid: "bnext",
          previousHead: "bhead",
          cursor: "2",
        });
      },
    },
    uploadFile(bytes) {
      const cid = "b" + "a".repeat(files.size + 1);
      files.set(cid, bytes);
      return Promise.resolve({ cid, protectedUntil: "0" });
    },
    downloadCar() {
      throw new Error("Unexpected CAR access");
    },
    downloadFile({ target }) {
      const nodeCid = paths.get(target.path)!;
      const bytes = files.get(nodeCid)!;
      return Promise.resolve({
        rootCid: target.root,
        nodeCid,
        status: 200,
        contentLength: bytes.length,
        stream: {
          async *[Symbol.asyncIterator]() {
            yield await Promise.resolve(bytes);
          },
        },
      });
    },
  };
  const core = new SilvermoonCore({ root: host });
  const applied = await core.apply(write);
  if (applied.candidateCid !== "bnext") throw new Error("Wrong write result");
  const {
    answers: [answer],
    candidateCid,
  } = await core.batch(batch);
  if (candidateCid !== "bnext") throw new Error("Wrong batch receipt");
  const task = await core.query(q);
  if (
    task.title !== "Example" ||
    !answer ||
    !("title" in answer) ||
    answer.title !== task.title ||
    answer.workspace !== "" ||
    task.workspace !== "  opaque://repo  " ||
    answer.rev >= task.rev
  )
    throw new Error("Projection mismatch");
  try {
    await core.apply(write);
    throw new Error("Expected duplicate");
  } catch (error) {
    if (!(error instanceof CoreError) || error.code !== "ALREADY_EXISTS")
      throw error;
  }
  for (const stageId of ["original", "next"])
    await core.apply({
      ...envelope,
      action: {
        type: "task.stage.insert",
        taskId: task.id,
        stageId,
        proposer: "dev",
        contractPath: "assets/contract",
        contractDigest,
      },
    });
  await core.apply({
    ...envelope,
    action: { type: "task.activate", taskId: task.id },
  });
  await core.apply({
    ...envelope,
    actor: { kind: "worker", role: "dev" },
    action: {
      type: "task.raiseAndon",
      taskId: task.id,
      stageId: "original",
      expectedTaskRev: (await core.query(q)).rev,
      reason: "stop",
    },
  });
  const { andon } = await core.query(q);
  if (!andon) throw new Error("Missing Andon");
  await core.apply({
    ...envelope,
    action: { type: "task.stage.remove", taskId: task.id, stageId: "original" },
  });
  const reader = new SilvermoonCore({ root: host });
  const edited = await reader.query(q);
  if (
    edited.status !== "active" ||
    edited.stages.length !== 1 ||
    edited.stages[0]?.id !== "next" ||
    JSON.stringify(edited.andon) !== JSON.stringify(andon)
  )
    throw new Error("Historical Andon was not preserved.");
  await reader.apply({
    ...envelope,
    action: {
      type: "task.resolveAndon",
      taskId: task.id,
      expectedAndonRev: andon.atRev,
      reason: "resume",
    },
  });
  const resumed = await core.query(q);
  if (resumed.andon !== null || resumed.status !== "active")
    throw new Error("Explicit Andon resolution failed.");
  return resumed;
}
function readonlyContract(task: Task) {
  // @ts-expect-error Runtime tags are not protocol queries.
  const tag: Query = { type: "tag.list" };
  const legacy: Action = {
    type: "task.setWorkspace",
    taskId: "a",
    // @ts-expect-error Workspace accepts a string, not the former mode union.
    mode: "none",
  };
  void [tag, legacy];
  // @ts-expect-error The public snapshot is deeply readonly.
  task.title = "oops";
}
void readonlyContract;
const first = JSON.stringify(await smoke());
const globals = [
  "process",
  "Date",
  "performance",
  "crypto",
  "fetch",
  "Buffer",
] as const;
const saved = globals.map(
  (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
);
const random = Math.random;
try {
  for (const key of globals)
    Object.defineProperty(globalThis, key, {
      configurable: true,
      get() {
        throw new Error(`Unexpected host access: ${key}`);
      },
    });
  Math.random = () => {
    throw new Error("Unexpected random access.");
  };
  if (JSON.stringify(await smoke()) !== first)
    throw new Error("Host changed Core output.");
} finally {
  Math.random = random;
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
}
const hidden = "@silvermoon-ai/core/dist/model/rules.js";
try {
  await import(hidden);
  throw new Error("Internal path was exported.");
} catch (error) {
  if (
    !(error instanceof Error) ||
    !("code" in error) ||
    error.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED"
  )
    throw error;
}
console.log(
  "Isolated tarball: declarations, apply, batch, query, errors, host isolation and private exports passed.",
);
