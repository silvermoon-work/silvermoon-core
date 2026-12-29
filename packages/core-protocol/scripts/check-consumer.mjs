import { fileURLToPath } from "node:url";
import { checkConsumer } from "../../../scripts/lib/check-consumer.mjs";
import manifest from "../package.json" with { type: "json" };

checkConsumer(fileURLToPath(new URL("../", import.meta.url)), manifest, [
  "schema.json",
  "vectors.json",
]);
