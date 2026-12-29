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
