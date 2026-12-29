import type * as M from "./model/types.js";

export const abiVersion = "0.2.0";
export type Actor = Exclude<M.Actor, { kind: "user" }>;
export type Action = M.DeepReadonly<
  | Exclude<M.Action, { via: "role" | "user-direct" }>
  | (Extract<M.Action, { via: "role" | "user-direct" }> & { via: "role" })
>;
export type Squad = Readonly<Omit<M.State["squad"], "rolledBackFrom">>;
export type Bulletin = Readonly<M.Message>;
export type Directive = Bulletin;
export type Gate = M.DeepReadonly<M.Gate>;
export type Attestation = M.Check | (M.Review & { via: "role" | "user-proxy" });
export type Submission = Readonly<
  Omit<M.Submission, "attestations"> & {
    attestations: Readonly<Record<string, Attestation>>;
  }
>;
export type Stage = Readonly<
  Omit<M.Stage, "submissions" | "gates"> & {
    submissions: readonly Submission[];
    gates: readonly Gate[];
  }
>;
export type Task = M.DeepReadonly<
  Omit<M.Task, "closure" | "stages" | "lastInvalidation"> & {
    stages: Stage[];
    lastInvalidation: { atRev: number; reason: string } | null;
    reason?: string;
    resolution?: M.Resolution;
  }
>;
type TargetKey = { taskId: string };
type StageKey = TargetKey & { stageId: string };
type Collections = {
  bulletin: [Bulletin, unknown, { bulletinId: string }];
  task: [Task, unknown, TargetKey];
  "task.directive": [Directive, TargetKey, { directiveId: string }];
  "task.stage": [Stage, TargetKey, { stageId: string }];
  "task.stage.gate": [Gate, StageKey, { gateId: string }];
  "task.stage.submission": [Submission, StageKey, { submissionId: number }];
};
type Kind = "file" | "block" | "bundle" | "directory";
export type Stat = { kind: Kind; cid: string };
export type Entry = Stat & { name: string };
type Queries = {
  stat: { path: string };
  list: { path: string; after?: string; limit?: number };
  read: { path: string };
  "squad.get": unknown;
} & {
  [K in keyof Collections as `${K}.get`]: Collections[K][1] & Collections[K][2];
} & { [K in keyof Collections as `${K}.list`]: Collections[K][1] };
type Answers = {
  stat: Stat;
  list: { entries: Entry[]; next: string | null };
  read: { base64: string };
  "squad.get": Squad;
} & { [K in keyof Collections as `${K}.get`]: Collections[K][0] } & {
  [K in keyof Collections as `${K}.list`]: Collections[K][0][];
};
export type Query = {
  [K in keyof Queries]: { type: K } & Queries[K];
}[keyof Queries];
export type Answer<Q extends Query = Query> = Answers[Q["type"]];
type Identity = { actor: Actor; expectedGeneration: string };
export type Apply = Identity & { action: Action };
type Read = { kind: "query"; query: Query };
export type Operation = Read | { kind: "apply"; action: Action };
export type ReadBatch = { operations: readonly Read[] };
export type WriteBatch = Identity & { operations: readonly Operation[] };
export type Batch = ReadBatch | WriteBatch;
export type ApplyResult = { candidateCid: string };
export type WriteBatchResult = ApplyResult & { answers: Answer[] };
export type BatchResult = Answer[] | WriteBatchResult;
export type Code =
  | "INVALID_ARGUMENT"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "ALREADY_EXISTS"
  | "STALE"
  | "TERMINAL"
  | "INVALID_STATE"
  | "CYCLE"
  | "REV_OVERFLOW"
  | "CORRUPT_STATE"
  | "STORAGE_ERROR"
  | "CONFLICT"
  | "COMMIT_UNKNOWN";
export class CoreError extends Error {
  readonly code: Code;
  declare readonly index?: number;
  constructor(code: Code, message: string = code, index?: number) {
    super(message);
    this.code = code;
    if (index !== undefined) this.index = index;
  }
  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.index === undefined ? {} : { index: this.index }),
    };
  }
}
export function demand(
  condition: unknown,
  code: Code = "INVALID_ARGUMENT",
  message?: string,
): asserts condition {
  if (!condition) throw new CoreError(code, message);
}
export function rejection(code: M.Code): CoreError {
  switch (code) {
    case "STALE":
    case "FORBIDDEN":
    case "NOT_FOUND":
    case "ALREADY_EXISTS":
    case "TERMINAL":
      return new CoreError(code);
    case "REV_EXHAUSTED":
      return new CoreError("REV_OVERFLOW");
    case "LEDGER_CYCLE":
      return new CoreError("CYCLE");
    default:
      return new CoreError(
        code.startsWith("INVALID_") ? "INVALID_ARGUMENT" : "INVALID_STATE",
        code,
      );
  }
}
