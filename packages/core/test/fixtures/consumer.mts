import { SilvermoonCore, abiVersion, CoreError } from "@silvermoon-ai/core";
import type {
  Action,
  Answer,
  Batch,
  Query,
  WorkbenchClient,
  Task,
  Apply,
} from "@silvermoon-ai/core";

if (String(abiVersion) !== "0.1.0") throw new Error("Unexpected ABI");
const generation = "00000000-0000-4000-8000-000000000001";
const envelope = {
  actor: { kind: "assistant" },
  expectedGeneration: generation,
} as const;
const action: Action = { type: "task.create", taskId: "example" };
const write: Apply = { ...envelope, action };
const q = { type: "task.get", taskId: "example" } satisfies Query;
const batch: Batch = {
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
  const squad = "/demo";
  const paths = new Map([[squad + "/squad.json", "ba"]]);
  const files = new Map<string, Uint8Array>([
    [
      "ba",
      new TextEncoder().encode(
        JSON.stringify({ generation, rev: 0, name: "demo", description: "" }),
      ),
    ],
  ]);
  const host: WorkbenchClient = {
    content: {
      snapshot: () => Promise.resolve({ headCid: "bhead", cursor: "1" }),
      inspect({ target }) {
        if (target.path !== squad + "/tasks/example/task.json")
          throw new Error("Unexpected inspect");
        throw Object.assign(new Error("absent"), { code: "content.notFound" });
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
        rootCid: target.root!,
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
  const core = new SilvermoonCore({ squad, host });
  const applied: unknown = await core.apply(write);
  if (applied !== null) throw new Error("Wrong write result");
  const [answer] = await core.batch(batch);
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
  return task;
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
