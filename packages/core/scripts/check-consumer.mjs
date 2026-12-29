import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import manifest from "../package.json" with { type: "json" };
import { checkConsumer } from "../../../scripts/lib/check-consumer.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const forbidden = new Set([
  "process",
  "Buffer",
  "Date",
  "performance",
  "crypto",
  "fetch",
  "globalThis",
  "global",
  "require",
  "WebSocket",
  "XMLHttpRequest",
  "structuredClone",
  "navigator",
  "localStorage",
  "sessionStorage",
  "setTimeout",
  "setInterval",
  "eval",
  "Function",
]);
function scan(directory) {
  const files = readdirSync(directory, { recursive: true }).filter((f) =>
    [".ts", ".js"].includes(extname(f)),
  );
  assert(files.length > 0);
  for (const file of files) {
    const tree = ts.createSourceFile(
      file,
      readFileSync(join(directory, file), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    function check(node) {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier
      ) {
        assert(
          ts.isStringLiteral(node.moduleSpecifier) &&
            /^(?:\.\.?\/)+.+\.js$/.test(node.moduleSpecifier.text),
          file,
        );
      }
      if (ts.isIdentifier(node))
        assert(!forbidden.has(node.text), `${file}: ${node.text}`);
      if (ts.isCallExpression(node))
        assert(
          node.expression.kind !== ts.SyntaxKind.ImportKeyword,
          `${file}: dynamic import`,
        );
      if (
        ts.isPropertyAccessExpression(node) &&
        node.expression.getText(tree) === "Math"
      )
        assert.notEqual(node.name.text, "random", file);
      if (ts.isVariableStatement(node) && node.parent === tree)
        assert(
          node.declarationList.flags & ts.NodeFlags.Const,
          `${file}: mutable module binding`,
        );
      ts.forEachChild(node, check);
    }
    check(tree);
  }
  console.log(`Host isolation: ${files.length} files scanned in ${directory}.`);
}

scan(join(root, "src"));
scan(join(root, "dist"));
checkConsumer(root, manifest);
