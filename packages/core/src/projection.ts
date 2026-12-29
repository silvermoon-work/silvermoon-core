import {
  CoreError,
  demand,
  type Answer,
  type Query,
  type Stage,
  type Submission,
  type Task,
  type Attestation,
} from "./abi.js";
import type * as M from "./model/types.js";

export const byId = (a: { id: string }, b: { id: string }) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
function submission({ attestations, ...rest }: M.Submission): Submission {
  const votes = Object.fromEntries(
    attestations.map(({ gateId, actor, atRev, ...vote }) => {
      void [actor, atRev];
      return [gateId, vote as Attestation];
    }),
  );
  return { ...rest, attestations: votes };
}
function stage({ gates, submissions, ...rest }: M.Stage): Stage {
  return {
    ...rest,
    gates: gates.slice().sort(byId),
    submissions: submissions.map(submission),
  };
}
function task({ closure, stages, lastInvalidation, ...rest }: M.Task): Task {
  return {
    ...rest,
    stages: stages.map(stage),
    lastInvalidation: lastInvalidation
      ? {
          atRev: lastInvalidation.atRev,
          reason: lastInvalidation.reason ?? lastInvalidation.type,
        }
      : null,
    ...(closure
      ? { resolution: closure.resolution, reason: closure.reason }
      : {}),
  };
}
function find<T extends { id: string | number }>(
  items: readonly T[],
  id: string | number,
): T {
  const item = items.find((x) => x.id === id);
  demand(item, "NOT_FOUND");
  return item;
}
export function project(state: M.State, q: Query): Answer {
  const t = "taskId" in q ? find(state.tasks, q.taskId) : undefined;
  const s = "stageId" in q ? find(t!.stages, q.stageId) : undefined;
  switch (q.type) {
    case "squad.get":
      return state.squad;
    case "bulletin.get":
      return find(state.bulletins, q.bulletinId);
    case "bulletin.list":
      return state.bulletins.slice().sort((a, b) => a.atRev - b.atRev);
    case "tag.get":
      return find(state.tags, q.tagId);
    case "tag.list":
      return state.tags.slice().sort(byId);
    case "task.list":
      return state.tasks.slice().sort(byId).map(task);
    case "task.get":
      return task(t!);
    case "task.directive.list":
      return t!.directives;
    case "task.directive.get":
      return find(t!.directives, q.directiveId);
    case "task.stage.list":
      return t!.stages.map(stage);
    case "task.stage.get":
      return stage(s!);
    case "task.stage.gate.list":
      return s!.gates.slice().sort(byId);
    case "task.stage.gate.get":
      return find(s!.gates, q.gateId);
    case "task.stage.submission.list":
      return s!.submissions.map(submission);
    case "task.stage.submission.get":
      return submission(find(s!.submissions, q.submissionId));
    default:
      throw new CoreError("INVALID_ARGUMENT");
  }
}
