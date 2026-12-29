import {
  CoreError,
  demand,
  rejection,
  type Actor,
  type Apply,
  type Batch,
  type Query,
  type Answer,
  type Operation,
} from "./abi.js";
import { step } from "./apply/transition.js";
import { input, validated } from "./codec/schema.js";
import { Overlay, storage, type WorkbenchClient } from "./host.js";
import { validId, nonblank } from "./model/rules.js";
import type { Action, DeepReadonly, Envelope, State } from "./model/types.js";

export { abiVersion, CoreError } from "./abi.js";
export type * from "./abi.js";
export type { WorkbenchClient } from "./host.js";
export type {
  Priority,
  Resolution,
  Status,
  Terminal,
  Workspace,
  Position,
  Json,
} from "./model/types.js";
export type CoreOptions = {
  host: WorkbenchClient;
  squad: string;
  authorize?: (actor: Readonly<Actor>) => boolean | Promise<boolean>;
};
function checkActor(
  actor: Envelope["actor"],
  operations: readonly Operation[],
) {
  if (
    actor.kind === "user" &&
    operations.every(
      (op) =>
        op.kind === "query" ||
        op.action.type === "task.raiseAndon" ||
        op.action.type === "task.resolveAndon",
    )
  )
    throw new CoreError("FORBIDDEN");
  demand(
    actor.kind !== "user" && (actor.kind !== "worker" || validId(actor.role)),
  );
}
function checkAction(a: DeepReadonly<Action>) {
  if ("proposer" in a) demand(validId(a.proposer));
  if ("gate" in a && a.gate.kind === "review")
    demand(
      validId(a.gate.reviewer) &&
        (a.gate.instructions === undefined || nonblank(a.gate.instructions)),
    );
  if ("summary" in a) demand(nonblank(a.summary));
  if ("via" in a) demand(a.via !== "user-direct");
}
function at(error: unknown, index?: number) {
  const failure = storage(error);
  return index === undefined
    ? failure
    : new CoreError(failure.code, failure.message, index);
}
export class SilvermoonCore {
  readonly #options: CoreOptions;
  constructor({ host, squad, authorize }: CoreOptions) {
    demand(
      typeof squad === "string" &&
        squad.startsWith("/") &&
        validated(squad.slice(1), input.path).ok,
    );
    this.#options = { host, squad, ...(authorize ? { authorize } : {}) };
  }
  async query<Q extends Query>(query: Q): Promise<Answer<Q>> {
    const answers = await this.#run(
      { operations: [{ kind: "query", query }] },
      false,
    );
    return answers[0] as Answer<Q>;
  }
  async apply(request: Apply): Promise<null> {
    const result = validated<Apply>(request, input.apply);
    demand(result.ok);
    const { actor, expectedGeneration, action } = result.value;
    await this.#run(
      { actor, expectedGeneration, operations: [{ kind: "apply", action }] },
      false,
    );
    return null;
  }
  async batch(request: Batch): Promise<Answer[]> {
    return this.#run(request, true);
  }
  async #run(request: Batch, indexed: boolean) {
    const outer = validated<Batch>(request, input.batch);
    demand(outer.ok && outer.value.operations.length > 0);
    const operations = outer.value.operations.map((op, index) => {
      try {
        const result = validated<Operation>(op, input.operation);
        demand(result.ok);
        if (result.value.kind === "apply") checkAction(result.value.action);
        return result.value;
      } catch (error) {
        throw at(error, indexed ? index : undefined);
      }
    });
    const writes = operations.some((op) => op.kind === "apply");
    const { host, squad, authorize } = this.#options;
    const identity = outer.value;
    demand(
      "actor" in identity === writes &&
        "expectedGeneration" in identity === writes,
    );
    if ("actor" in identity) {
      checkActor(identity.actor, operations);
      if (authorize) {
        try {
          demand(
            (await authorize(Object.freeze({ ...identity.actor }))) === true,
            "FORBIDDEN",
          );
        } catch {
          throw new CoreError("FORBIDDEN");
        }
      }
    }
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const { headCid } = await host.content.snapshot();
        demand(headCid, "STORAGE_ERROR");
        const overlay = new Overlay(host, squad, headCid);
        if ("actor" in identity)
          demand(
            (await overlay.manifest()).squad.generation ===
              identity.expectedGeneration,
            "STALE",
          );
        const answers: Answer[] = [];
        for (const [index, op] of operations.entries()) {
          try {
            if (op.kind === "query") {
              const copy = validated<Answer>(
                await overlay.query(op.query),
                input.json,
              );
              demand(copy.ok, "CORRUPT_STATE");
              answers.push(copy.value);
            } else if ("actor" in identity) {
              const { state, trial } = await overlay.prepare(op.action);
              if (trial !== null) {
                // Validate additional history before a new terminal status makes
                // pending submissions eligible to settle.
                const copy = validated<State>(state, input.json);
                demand(copy.ok, "CORRUPT_STATE");
                const error = step(copy.value, identity, op.action, "", true);
                if (error) throw rejection(error.code);
                if (
                  copy.value.tasks.some(
                    (t) => t.id === trial && t.status === "completed",
                  )
                )
                  await overlay.load();
              }
              const error = step(state, identity, op.action, "", true);
              if (error) throw rejection(error.code);
              await overlay.verify(op.action, state);
              overlay.stage(state);
            }
          } catch (error) {
            throw at(error, indexed ? index : undefined);
          }
        }
        if (await overlay.publish()) return answers;
      }
      throw new CoreError("CONFLICT");
    } catch (error) {
      throw storage(error);
    }
  }
}
