import { publint } from "publint";
import { formatMessage } from "publint/utils";
import { readFileSync } from "node:fs";

const manifest = JSON.parse(readFileSync("package.json", "utf8"));
const { messages } = await publint({ strict: true });
for (const message of messages) console.error(formatMessage(message, manifest));
if (messages.length) process.exitCode = 1;
else console.log("Package lint passed.");
