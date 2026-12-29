import {
  CoreError,
  demand,
  type Entry,
  type Query,
  type Answer,
  type Stat,
  type Squad,
} from "./abi.js";
import { readJson, writeJson } from "./codec/json.js";
import { input, validated } from "./codec/schema.js";
import { validState } from "./model/invariants.js";
import { validId, nonblank } from "./model/rules.js";
import type { State, Task, Json } from "./model/types.js";
import type { Action } from "./abi.js";
import { project } from "./projection.js";
import {
  directory,
  fileSize,
  compareNames,
  type Link,
} from "./unixfs/directory.js";
import { readDirectory } from "./unixfs/car.js";

type Target = { path: string; root: string };
type Bind = {
  kind: "bind";
  path: string;
  cid: string;
  expect: { kind: "any" };
};
export interface RootClient {
  readonly content: {
    snapshot(): Promise<{ headCid: string; cursor: string }>;
    inspect(request: {
      target: Target;
    }): Promise<{ cid: string; rootCid: string; node: { kind: Stat["kind"] } }>;
    list(request: {
      target: Target;
      after: string | null;
      limit: number;
    }): Promise<{
      cid: string;
      rootCid: string;
      entries: Entry[];
      next: string | null;
    }>;
    commit(request: {
      expectedHead: string;
      changes: Bind[];
    }): Promise<{ headCid: string; previousHead: string; cursor: string }>;
  };
  uploadFile(
    bytes: Uint8Array,
  ): Promise<{ cid: string; protectedUntil: string }>;
  downloadCar(request: { target: Target }): Promise<{
    rootCid: string;
    nodeCid: string;
    stream: AsyncIterable<unknown>;
  }>;
  downloadFile(request: { target: Target }): Promise<{
    rootCid: string;
    nodeCid: string;
    status: 200 | 206;
    contentLength: number;
    stream: AsyncIterable<unknown>;
  }>;
}
function hostCode(error: unknown) {
  return error instanceof Error && "code" in error ? error.code : undefined;
}
export function storage(error: unknown): CoreError {
  if (error instanceof CoreError) return error;
  const code = hostCode(error);
  switch (code) {
    case "content.notFound":
      return new CoreError("NOT_FOUND");
    case "temporaryRoot.forbidden":
      return new CoreError("FORBIDDEN");
    case "temporaryRoot.gone":
    case "temporaryRoot.limit":
    case "temporaryRoot.protectionUnavailable":
      return new CoreError("STORAGE_ERROR", code);
    default:
      return new CoreError("STORAGE_ERROR");
  }
}
type Manifest = Squad & {
  tasks?: string[];
  bulletins?: State["bulletins"];
};
const taskPath = (id: string) => `tasks/${id}/task.json`;
const ledgerAncestor = (path: string) => /^tasks(?:\/[^/]+)?$/.test(path);
const mutableInput = "Frozen input cannot reference a ledger ancestor";
const encode = (object: unknown) =>
  new TextEncoder().encode(writeJson(object as Json));
function base64(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
function validDigest(s: unknown): s is string {
  return (
    typeof s === "string" && /^(b[a-z2-7]+|Qm[1-9A-HJ-NP-Za-km-z]{44})$/.test(s)
  );
}
function validKind(kind: string) {
  return ["file", "block", "directory", "bundle"].includes(kind);
}
function validTask(t: Task) {
  return t.stages.every(
    (s) =>
      validId(s.proposer) &&
      s.gates.every(
        (g) =>
          g.kind !== "review" ||
          (validId(g.reviewer) &&
            (g.instructions === undefined || nonblank(g.instructions))),
      ) &&
      s.submissions.every((sub) => nonblank(sub.summary)),
  );
}

function mayComplete(a: Action): boolean {
  switch (a.type) {
    case "task.activate":
    case "task.resolveAndon":
    case "task.stage.remove":
    case "task.stage.gate.remove":
    case "task.stage.submission.propose":
      return true;
    case "task.stage.submission.review":
      return a.decision === "approve";
    case "task.stage.submission.check":
      return a.decision === "pass";
    case "squad.setName":
    case "squad.setDescription":
    case "bulletin.post":
    case "bulletin.remove":
    case "task.create":
    case "task.setTitle":
    case "task.setPriority":
    case "task.setDescription":
    case "task.setWorkspace":
    case "task.deactivate":
    case "task.close":
    case "task.raiseAndon":
    case "task.directive.post":
    case "task.stage.insert":
    case "task.stage.setContract":
    case "task.stage.setProposer":
    case "task.stage.gate.add":
    case "task.stage.reopen":
      return false;
    default:
      return a satisfies never;
  }
}

export class Overlay {
  readonly host: RootClient;
  readonly root: string;
  private original?: { state: State; rev: number; ids: ReadonlySet<string> };
  // An action can remove a stage before another task from the same root is read.
  private readonly originalSubmissionIds = new Set<number>();
  private ids = new Set<string>();
  private readonly dirty = new Map<
    string,
    { bytes: Uint8Array; cid?: string }
  >();
  private readonly bases = new Map<string, Map<string, Link>>();
  private readonly previews = new Map<string, Link & { kind: Stat["kind"] }>();
  private readonly directories = new Map<string, Set<string>>();
  constructor(host: RootClient, root: string) {
    this.host = host;
    this.root = root;
  }
  private target(path: string) {
    return {
      root: this.root,
      path: `/${path}`,
    };
  }
  private async bytes(path: string) {
    const staged = this.dirty.get(path);
    if (staged) return staged.bytes;
    const result = await this.host.downloadFile({ target: this.target(path) });
    demand(
      result.status === 200 &&
        result.rootCid === this.root &&
        validDigest(result.nodeCid) &&
        Number.isSafeInteger(result.contentLength) &&
        result.contentLength >= 0,
      "STORAGE_ERROR",
    );
    const bytes = new Uint8Array(result.contentLength);
    let offset = 0;
    for await (const chunk of result.stream) {
      demand(chunk instanceof Uint8Array, "STORAGE_ERROR");
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    demand(offset === bytes.length, "STORAGE_ERROR");
    return bytes;
  }
  private async metadata(path: string) {
    let bytes: Uint8Array;
    try {
      bytes = await this.bytes(path);
    } catch (error) {
      if (hostCode(error) === "content.notFound" && path !== "squad.json")
        throw new CoreError("CORRUPT_STATE");
      throw error;
    }
    try {
      const parsed = readJson(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
      demand(parsed.ok, "CORRUPT_STATE");
      return parsed.value;
    } catch {
      throw new CoreError("CORRUPT_STATE");
    }
  }
  private async manifestRecord() {
    if (this.original) return this.original;
    const r = validated<Manifest>(
      await this.metadata("squad.json"),
      input.manifest,
    );
    demand(r.ok, "CORRUPT_STATE");
    const { tasks = [], bulletins = [], ...squad } = r.value;
    this.ids = new Set(tasks);
    demand(
      tasks.length === this.ids.size &&
        validState({ squad, tasks: [], bulletins }),
      "CORRUPT_STATE",
    );
    const state: State = { squad, bulletins, tasks: [] };
    this.original = { state, rev: squad.rev, ids: new Set(this.ids) };
    return this.original;
  }
  async manifest() {
    return (await this.manifestRecord()).state;
  }

  load(id?: string) {
    return this.loadTasks(id === undefined ? undefined : [id], id);
  }
  private async loadTasks(roots?: Iterable<string>, requested?: string) {
    const base = await this.manifestRecord();
    const { state } = base;
    const pending = new Set(roots ?? this.ids);
    const loaded = new Map(state.tasks.map((t) => [t.id, t]));
    const includeHistorical = (id: string) => {
      demand(base.ids.has(id), "CORRUPT_STATE");
      pending.add(id);
    };
    for (const key of pending) {
      if (loaded.has(key)) continue;
      demand(
        base.ids.has(key),
        key === requested ? "NOT_FOUND" : "CORRUPT_STATE",
      );
      const parsed = validated<Task>(
        await this.metadata(taskPath(key)),
        input.task,
      );
      demand(
        parsed.ok &&
          parsed.value.id === key &&
          parsed.value.updatedAtRev <= base.rev &&
          validTask(parsed.value),
        "CORRUPT_STATE",
      );
      const t = parsed.value;
      loaded.set(key, t);
      state.tasks.push(t);
      if (t.closure && "refTaskId" in t.closure.resolution)
        includeHistorical(t.closure.resolution.refTaskId);
      for (const s of t.stages) {
        for (const sub of s.submissions) {
          demand(!this.originalSubmissionIds.has(sub.id), "CORRUPT_STATE");
          this.originalSubmissionIds.add(sub.id);
        }
        for (const g of s.gates)
          if (g.kind === "ledger") includeHistorical(g.taskId);
      }
    }
    demand(validState(state), "CORRUPT_STATE");
    return state;
  }
  async prepare(a: Action) {
    const state = await this.manifest();
    if (!("taskId" in a)) return { state, trial: null };
    if (a.type === "task.close")
      return { state: await this.load(), trial: null };
    const roots = [a.taskId];
    if (a.type === "task.stage.gate.add" && a.gate.kind === "ledger")
      roots.push(a.gate.taskId);
    await this.loadTasks(roots.filter((id) => this.ids.has(id)));
    return {
      state,
      trial:
        state.tasks.length < this.ids.size && mayComplete(a) ? a.taskId : null,
    };
  }
  private async frozen(path: string, digest: string) {
    demand(!ledgerAncestor(path), "CORRUPT_STATE", mutableInput);
    const stat = await this.base(path);
    demand(stat, "CORRUPT_STATE", "Missing frozen content");
    demand(stat.cid === digest, "CORRUPT_STATE", "Frozen content changed");
  }
  async verify(a: Action, state: State) {
    if ("submissionId" in a || "artifactPath" in a) {
      const stage = state.tasks
        .find((t) => t.id === a.taskId)!
        .stages.find((s) => s.id === a.stageId)!;
      await this.frozen(stage.contractPath, stage.contractDigest);
      if ("submissionId" in a) {
        const sub = stage.submissions.find((s) => s.id === a.submissionId)!;
        await this.frozen(sub.artifactPath, sub.artifactDigest);
        const gate = stage.gates.find((g) => g.id === a.gateId)!;
        if (gate.kind === "check")
          await this.frozen(gate.bundlePath, gate.bundleDigest);
      }
    }
    if (a.type === "task.create") {
      try {
        await this.host.content.inspect({
          target: this.target(taskPath(a.taskId)),
        });
      } catch (error) {
        if (hostCode(error) === "content.notFound") return;
        throw error;
      }
      throw new CoreError(
        "CORRUPT_STATE",
        "Task file exists outside the index",
      );
    }
    const ref =
      "contractPath" in a
        ? ([a.contractPath, a.contractDigest] as const)
        : "artifactPath" in a
          ? ([a.artifactPath, a.artifactDigest] as const)
          : "gate" in a && a.gate.kind === "check"
            ? ([a.gate.bundlePath, a.gate.bundleDigest] as const)
            : null;
    if (!ref) return;
    const [path, digest] = ref;
    demand(!ledgerAncestor(path), "INVALID_ARGUMENT", mutableInput);
    const stat = await this.base(path);
    demand(stat, "NOT_FOUND");
    demand(
      stat.cid === digest,
      "INVALID_ARGUMENT",
      "Frozen content digest mismatch",
    );
    if ("artifactPath" in a)
      demand(stat.kind === "directory" || stat.kind === "bundle");
  }
  stage(state: State) {
    const { squad, bulletins, tasks } = state;
    for (const task of tasks) this.ids.add(task.id);
    this.stageFile(
      "squad.json",
      encode({ ...squad, bulletins, tasks: [...this.ids] }),
    );
    for (const task of tasks)
      if (task.updatedAtRev === squad.rev)
        this.stageFile(taskPath(task.id), encode(task));
  }
  private stageFile(path: string, bytes: Uint8Array) {
    this.dirty.set(path, { bytes });
    let parent = "";
    for (const name of path.split("/")) {
      const children = this.directories.get(parent) ?? new Set<string>();
      children.add(name);
      this.directories.set(parent, children);
      this.previews.delete(parent);
      parent = parent ? `${parent}/${name}` : name;
    }
  }
  private async base(path: string) {
    try {
      const { rootCid, cid, node } = await this.host.content.inspect({
        target: this.target(path),
      });
      demand(
        rootCid === this.root && validDigest(cid) && validKind(node.kind),
        "STORAGE_ERROR",
      );
      return { kind: node.kind, cid };
    } catch (error) {
      if (hostCode(error) === "content.notFound") return;
      throw error;
    }
  }
  private async preview(path: string): Promise<Link & { kind: Stat["kind"] }> {
    const cached = this.previews.get(path);
    if (cached) return cached;
    const base = await this.base(path);
    demand(
      !base || base.kind === "directory" || base.kind === "bundle",
      "CORRUPT_STATE",
    );
    if (base && !this.bases.has(base.cid)) {
      this.bases.set(base.cid, await readDirectory(this.host, base.cid));
    }
    const entries = new Map(base ? this.bases.get(base.cid) : undefined);
    for (const name of this.directories.get(path)!) {
      const child = path ? `${path}/${name}` : name;
      const file = this.dirty.get(child);
      entries.set(
        name,
        file
          ? { cid: await this.upload(file), size: fileSize(file.bytes.length) }
          : await this.preview(child),
      );
    }
    const result = { ...directory(entries), kind: base?.kind ?? "directory" };
    this.previews.set(path, result);
    return result;
  }
  private async upload(file: { bytes: Uint8Array; cid?: string }) {
    if (!file.cid) {
      const { cid } = await this.host.uploadFile(file.bytes);
      demand(validDigest(cid), "STORAGE_ERROR");
      file.cid = cid;
    }
    return file.cid;
  }
  private async stat(path: string): Promise<Stat> {
    const file = this.dirty.get(path);
    if (file) return { kind: "file", cid: await this.upload(file) };
    if (this.directories.has(path)) {
      const { kind, cid } = await this.preview(path);
      return { kind, cid };
    }
    const base = await this.base(path);
    demand(base, "NOT_FOUND");
    return base;
  }
  async query(q: Query): Promise<Answer> {
    switch (q.type) {
      case "stat":
        return this.stat(q.path);
      case "read":
        return { base64: base64(await this.bytes(q.path)) };
      case "list": {
        const prefix = q.path ? `${q.path}/` : "";
        const limit = Math.min(q.limit ?? 100, 100);
        const changed = this.directories.get(q.path);
        let page;
        try {
          page = await this.host.content.list({
            target: this.target(q.path),
            after: q.after ?? null,
            limit,
          });
        } catch (error) {
          if (!changed || hostCode(error) !== "content.notFound") throw error;
          page = { rootCid: this.root, entries: [], next: null };
        }
        demand(
          page.rootCid === this.root &&
            page.entries.length <= limit &&
            (page.next === null ||
              (nonblank(page.next) && page.next !== q.after)),
          "STORAGE_ERROR",
        );
        const original = new Map<string, Entry>();
        for (const { name, kind, cid } of page.entries) {
          demand(
            nonblank(name) &&
              !name.includes("/") &&
              validated(name, input.path).ok &&
              validDigest(cid) &&
              validKind(kind),
            "STORAGE_ERROR",
          );
          original.set(name, { name, kind, cid });
        }
        if (!changed)
          return { entries: [...original.values()], next: page.next };
        const names = new Set(original.keys());
        for (const name of changed)
          if (q.after === undefined || compareNames(name, q.after) > 0)
            names.add(name);
        const entries: Entry[] = [];
        for (const name of [...names].sort(compareNames).slice(0, limit)) {
          entries.push(
            changed.has(name)
              ? { name, ...(await this.stat(prefix + name)) }
              : original.get(name)!,
          );
        }
        return {
          entries,
          next:
            names.size > limit || page.next !== null
              ? entries.at(-1)!.name
              : null,
        };
      }
      default: {
        const state =
          "taskId" in q
            ? await this.load(q.taskId)
            : q.type === "task.list"
              ? await this.load()
              : await this.manifest();
        return project(state, q);
      }
    }
  }
  async commit() {
    const changes: Bind[] = [];
    for (const [path, file] of this.dirty)
      changes.push({
        kind: "bind",
        path: this.target(path).path,
        cid: await this.upload(file),
        expect: { kind: "any" },
      });
    try {
      const receipt = await this.host.content.commit({
        expectedHead: this.root,
        changes,
      });
      demand(
        receipt.previousHead === this.root && validDigest(receipt.headCid),
        "COMMIT_UNKNOWN",
      );
      return receipt.headCid;
    } catch (error) {
      switch (hostCode(error)) {
        case "content.headConflict":
        case "content.pathConflict":
          return null;
        case "content.incomplete":
        case "content.invalidGraph":
        case "content.digestMismatch":
        case "content.wrongKind":
        case "protocol.invalidRequest":
          throw new CoreError("STORAGE_ERROR");
        case "temporaryRoot.forbidden":
        case "temporaryRoot.gone":
        case "temporaryRoot.limit":
        case "temporaryRoot.protectionUnavailable":
          throw storage(error);
        default:
          throw new CoreError("COMMIT_UNKNOWN");
      }
    }
  }
}
