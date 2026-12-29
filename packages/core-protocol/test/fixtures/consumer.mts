import { schema, vectors } from "@silvermoon-work/silvermoon-core-protocol";
import rawSchema from "@silvermoon-work/silvermoon-core-protocol/schema.json" with { type: "json" };
import rawVectors from "@silvermoon-work/silvermoon-core-protocol/vectors.json" with { type: "json" };
import manifest from "@silvermoon-work/silvermoon-core-protocol/package.json" with { type: "json" };

const id: string = schema.$id;
const methods: string[] = vectors.map((vector) => vector.method);
if (
  schema !== rawSchema ||
  vectors !== rawVectors ||
  !id.startsWith("urn:silvermoon:core:") ||
  manifest.name !== "@silvermoon-work/silvermoon-core-protocol" ||
  !methods.includes("query")
)
  throw new Error("The protocol entry and JSON subpaths must agree.");
