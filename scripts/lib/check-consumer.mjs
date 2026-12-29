import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

function run(cwd, command, ...args) {
  const child = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (child.error) throw child.error;
  assert.equal(child.status, 0, `${command} ${args.join(" ")}`);
}

export function checkConsumer(root, manifest, data = []) {
  const pnpm = process.env.npm_execpath;
  assert(pnpm, "Use pnpm to run check-consumer.");
  const manager = /\.[cm]?js$/i.test(pnpm) ? [process.execPath, pnpm] : [pnpm];
  const temp = mkdtempSync(join(tmpdir(), "silvermoon-core-consumer-"));
  try {
    run(root, ...manager, "pack", "--pack-destination", temp);
    const tarballs = readdirSync(temp).filter((f) => f.endsWith(".tgz"));
    assert.equal(tarballs.length, 1);
    writeFileSync(
      join(temp, "package.json"),
      JSON.stringify({
        name: "core-isolated-consumer",
        private: true,
        type: "module",
        dependencies: { [manifest.name]: `file:./${tarballs[0]}` },
      }),
    );
    cpSync(
      join(root, "test/fixtures/consumer.mts"),
      join(temp, "consumer.mts"),
    );
    run(
      temp,
      ...manager,
      "install",
      "--offline",
      "--ignore-workspace",
      "--ignore-scripts",
      "--no-lockfile",
    );
    const pkg = join(temp, "node_modules", manifest.name);
    const packed = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
    assert.equal(packed.private, false);
    assert.equal(packed.publishConfig.access, "public");
    assert.equal(packed.license, "MIT");
    assert.deepEqual(
      readdirSync(pkg).sort(),
      ["LICENSE", "README.md", "dist", "package.json", "src", ...data].sort(),
    );
    assert.deepEqual(
      Object.keys(packed.exports).sort(),
      [".", "./package.json", ...data.map((f) => `./${f}`)].sort(),
    );
    for (const field of ["bin", "dependencies", "peerDependencies"])
      assert(!(field in packed));
    for (const file of ["LICENSE", ...data])
      assert.deepEqual(
        readFileSync(join(pkg, file)),
        readFileSync(join(root, file)),
      );
    for (const ext of ["js", "d.ts"]) {
      const map = JSON.parse(
        readFileSync(join(pkg, `dist/index.${ext}.map`), "utf8"),
      );
      assert.deepEqual(map.sources, ["../src/index.ts"]);
      assert.deepEqual(
        readFileSync(join(pkg, "dist", map.sources[0])),
        readFileSync(join(root, "src/index.ts")),
      );
    }
    run(
      temp,
      process.execPath,
      fileURLToPath(
        new URL("bin/tsc", import.meta.resolve("typescript/package.json")),
      ),
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--target",
      "ES2022",
      "--module",
      "NodeNext",
      "consumer.mts",
    );
    run(temp, process.execPath, "consumer.mts");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
