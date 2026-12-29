import { schema, vectors } from "@silvermoon-ai/core-protocol";
import rawSchema from "@silvermoon-ai/core-protocol/schema.json" with { type: "json" };
import rawVectors from "@silvermoon-ai/core-protocol/vectors.json" with { type: "json" };
import manifest from "@silvermoon-ai/core-protocol/package.json" with { type: "json" };

const id: string = schema.$id;
const methods: string[] = vectors.map((vector) => vector.method);
if (
  schema !== rawSchema ||
  vectors !== rawVectors ||
  !id.startsWith("urn:silvermoon:core:") ||
  manifest.name !== "@silvermoon-ai/core-protocol" ||
  !methods.includes("query")
)
  throw new Error("The protocol entry and JSON subpaths must agree.");

const andonVectors = vectors.filter((vector) => "initialTasks" in vector);
const errors = andonVectors.map((vector) => vector.error?.code);
if (
  !errors.includes("STALE") ||
  !errors.includes("FORBIDDEN") ||
  !andonVectors.some(
    (vector) =>
      vector.method === "batch" &&
      vector.result !== undefined &&
      JSON.stringify(vector.result).includes('"stageId":"s"') &&
      JSON.stringify(vector.result).includes('"andon":null'),
  ) ||
  !andonVectors.some(
    (vector) =>
      vector.result !== undefined &&
      JSON.stringify(vector.result).includes('"status":"closed"'),
  )
)
  throw new Error("Published Andon vectors are incomplete.");
