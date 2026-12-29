import { writeFile } from "node:fs/promises";
import { format, resolveConfig } from "prettier";
import { fileURLToPath } from "node:url";

const ref = (name) => ({ $ref: `#/definitions/${name}` });
const values = (...items) => ({ enum: items });
const array = (items) => ({ type: "array", items });
const union = (...oneOf) => ({ oneOf });
const object = (required, optional = {}) => ({
  type: "object",
  additionalProperties: false,
  properties: { ...required, ...optional },
  ...(Object.keys(required).length ? { required: Object.keys(required) } : {}),
});
const variant = (type, required, optional) =>
  object({ type: { const: type }, ...required }, optional);
const nullable = (schema) => union(schema, { type: "null" });
const string = { type: "string" };
const text = { ...string, pattern: "\\S" };
const rev = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const positive = { ...rev, minimum: 1 };
const id = ref("Id");
const generation = ref("Generation");
const digest = ref("Digest");
const path = ref("AssetPath");
const task = { taskId: id };
const stage = { ...task, stageId: id };
const contract = { contractPath: path, contractDigest: digest };
const frozenPath = ref("FrozenInputPath");
const frozenContract = { ...contract, contractPath: frozenPath };
const signature = { ...stage, submissionId: positive, gateId: id };
const priority = values("urgent", "high", "normal", "low");
const terminal = values("completed", "closed");
const resolution = union(
  object({ kind: values("duplicate-to", "resolved-in"), refTaskId: id }),
  object({ kind: values("obsolete", "wont-fix") }),
);
const position = union(
  object({ kind: values("start", "end") }),
  object({ kind: values("before", "after"), stageId: id }),
);
const review = "task.stage.submission.review";
const check = "task.stage.submission.check";
const decisions = (yes, no) => [
  [{ decision: values(yes) }, { comment: string }],
  [{ decision: values(no), reason: text }],
];
const reviews = [
  { via: values("role") },
  { via: values("user-proxy"), confirmation: text },
].flatMap((via) =>
  decisions("approve", "reject").map(([decision, optional]) => [
    { ...via, ...decision },
    optional,
  ]),
);
const checks = decisions("pass", "fail");
const gate = (bundlePath) =>
  union(
    object(
      { id, kind: values("review"), reviewer: id },
      { instructions: text },
    ),
    object({
      id,
      kind: values("check"),
      bundlePath,
      bundleDigest: digest,
      params: {},
    }),
    object({
      id,
      kind: values("ledger"),
      op: values("task-terminal"),
      ...task,
      acceptedStatuses: { ...array(terminal), minItems: 1, uniqueItems: true },
    }),
  );
const action = union(
  variant("squad.setName", { name: text }),
  variant("squad.setDescription", { description: string }),
  variant("bulletin.post", { text }),
  variant("bulletin.remove", { bulletinId: ref("BulletinId") }),
  variant("task.create", task),
  variant("task.setTitle", { ...task, title: text }),
  variant("task.setDescription", { ...task, description: string }),
  variant("task.setPriority", { ...task, priority }),
  variant("task.setWorkspace", { ...task, workspace: string }),
  variant("task.activate", task),
  variant("task.deactivate", { ...task, reason: text }),
  variant("task.close", { ...task, resolution, reason: text }),
  variant("task.raiseAndon", { ...stage, expectedTaskRev: rev, reason: text }),
  variant("task.resolveAndon", {
    ...task,
    expectedAndonRev: positive,
    reason: text,
  }),
  variant("task.directive.post", { ...task, text }),
  variant(
    "task.stage.insert",
    { ...stage, proposer: id, ...frozenContract },
    { position },
  ),
  variant("task.stage.remove", stage),
  variant("task.stage.setContract", { ...stage, ...frozenContract }),
  variant("task.stage.setProposer", { ...stage, proposer: id }),
  variant("task.stage.reopen", { ...stage, reason: text }),
  variant("task.stage.gate.add", { ...stage, gate: gate(frozenPath) }),
  variant("task.stage.gate.remove", { ...stage, gateId: id }),
  variant("task.stage.submission.propose", {
    ...stage,
    expectedTaskRev: rev,
    artifactPath: path,
    artifactDigest: digest,
    summary: text,
  }),
  ...reviews.map(([params, optional]) =>
    variant(review, { ...signature, ...params }, optional),
  ),
  ...checks.map(([params, optional]) =>
    variant(check, { ...signature, ...params }, optional),
  ),
);

const entities = [
  ["squad", "Squad", {}],
  ["bulletin", "Bulletin", {}, { bulletinId: ref("BulletinId") }],
  ["task", "Task", {}, task],
  ["task.directive", "Directive", task, { directiveId: ref("DirectiveId") }],
  ["task.stage", "Stage", task, { stageId: id }],
  ["task.stage.gate", "Gate", stage, { gateId: id }],
  ["task.stage.submission", "Submission", stage, { submissionId: positive }],
];
const nodeKind = values("block", "file", "directory", "bundle");
const query = union(
  variant("stat", { path: ref("TreePath") }),
  variant("list", { path: ref("TreePath") }, { after: text, limit: positive }),
  variant("read", { path: ref("RelativePath") }),
  ...entities.flatMap(([name, , parent, key]) => [
    variant(`${name}.get`, { ...parent, ...key }),
    ...(key ? [variant(`${name}.list`, parent)] : []),
  ]),
);
const answers = {
  stat: object({ kind: nodeKind, cid: digest }),
  list: object({
    entries: array(object({ name: text, kind: nodeKind, cid: digest })),
    next: nullable(text),
  }),
  read: object({
    base64: {
      ...string,
      pattern:
        "^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$",
    },
  }),
};
for (const [name, entity, , key] of entities) {
  answers[`${name}.get`] = ref(entity);
  if (key) answers[`${name}.list`] = array(ref(entity));
}
const auth = { actor: ref("Actor"), expectedGeneration: generation };
const readOp = object({ kind: values("query"), query: ref("Query") });
const writeOp = object({ kind: values("apply"), action: ref("Action") });
const defs = {
  Id: {
    ...string,
    pattern: "^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$",
    not: { pattern: "^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\\.|$)|[\\r\\n]" },
  },
  BulletinId: { ...string, pattern: "^bul-[1-9][0-9]*$" },
  DirectiveId: { ...string, pattern: "^dir-[1-9][0-9]*$" },
  Generation: {
    ...string,
    pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
  },
  Digest: { ...string, pattern: "^(b[a-z2-7]+|Qm[1-9A-HJ-NP-Za-km-z]{44})$" },
  RelativePath: {
    ...string,
    minLength: 1,
    not: { pattern: "[:\\\\\\u0000-\\u001f]|(^|/)(\\.{1,2}|)(/|$)" },
  },
  TreePath: union(ref("RelativePath"), { const: "" }),
  AssetPath: {
    allOf: [
      ref("RelativePath"),
      {
        not: {
          pattern: "(^|/)(squad\\.json|task\\.json|\\.bundle[^/]*\\.yaml)(/|$)",
        },
      },
    ],
  },
  FrozenInputPath: {
    allOf: [path, { not: { pattern: "^tasks(?:/[^/]+)?$" } }],
  },
  Actor: union(
    object({ kind: values("assistant", "check", "runner") }),
    object({ kind: values("worker"), role: id }),
  ),
  Gate: gate(path),
  Squad: object({ generation, rev, name: text, description: string }),
  Bulletin: object({ id: ref("BulletinId"), text, atRev: positive }),
  Directive: object({ id: ref("DirectiveId"), text, atRev: positive }),
  Task: object(
    {
      id,
      title: string,
      description: string,
      status: values("backlog", "active", "completed", "closed"),
      priority,
      rev,
      updatedAtRev: rev,
      workspace: string,
      andon: nullable(
        object({ atRev: positive, stageId: id, taskRev: rev, reason: text }),
      ),
      lastInvalidation: nullable(object({ atRev: positive, reason: text })),
      directives: array(ref("Directive")),
      stages: array(ref("Stage")),
    },
    { resolution, reason: text },
  ),
  Stage: object({
    id,
    proposer: id,
    ...contract,
    gates: array(ref("Gate")),
    submissions: array(ref("Submission")),
    activeSubmissionId: nullable(positive),
    consensusRev: nullable(positive),
  }),
  Submission: object({
    id: positive,
    artifactPath: path,
    artifactDigest: digest,
    prevSubmissionId: nullable(positive),
    summary: text,
    status: values("active", "failed", "superseded", "consensual"),
    attestations: {
      type: "object",
      propertyNames: id,
      additionalProperties: union(
        ...[...reviews, ...checks].map(([fields, optional]) =>
          object(fields, optional),
        ),
      ),
    },
  }),
  Action: action,
  Query: query,
  Apply: object({ ...auth, action: ref("Action") }),
  Batch: union(
    object({ operations: { ...array(readOp), minItems: 1 } }),
    object({
      ...auth,
      operations: { ...array(union(readOp, writeOp)), contains: writeOp },
    }),
  ),
  ApplyResult: object({ candidateCid: digest }),
  QueryResult: {
    anyOf: Object.keys(answers).map((name) => ref(`${name}Result`)),
  },
  ReadBatchResult: array(ref("QueryResult")),
  WriteBatchResult: object({
    answers: ref("ReadBatchResult"),
    candidateCid: digest,
  }),
  BatchResult: union(ref("ReadBatchResult"), ref("WriteBatchResult")),
  ...Object.fromEntries(
    Object.entries(answers).map(([name, schema]) => [`${name}Result`, schema]),
  ),
  Error: object(
    {
      code: values(
        "INVALID_ARGUMENT",
        "FORBIDDEN",
        "NOT_FOUND",
        "ALREADY_EXISTS",
        "STALE",
        "TERMINAL",
        "INVALID_STATE",
        "CYCLE",
        "REV_OVERFLOW",
        "CORRUPT_STATE",
        "STORAGE_ERROR",
        "CONFLICT",
        "COMMIT_UNKNOWN",
      ),
      message: text,
    },
    { index: rev },
  ),
};
export const schema = {
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: "urn:silvermoon:core:0.2.0",
  oneOf: [ref("Query"), ref("Apply"), ref("Batch")],
  definitions: defs,
};

if (import.meta.main) {
  const file = fileURLToPath(
    new URL("../../packages/core-protocol/schema.json", import.meta.url),
  );
  await writeFile(
    file,
    await format(JSON.stringify(schema), {
      ...(await resolveConfig(file)),
      filepath: file,
    }),
  );
}
