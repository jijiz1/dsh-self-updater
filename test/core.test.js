import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareVersions, discoverInstallation, parseRegistryView } from "../lib/core.js";

test("SemVer comparison handles release candidates", () => {
  assert.equal(compareVersions("0.1.0-rc.6", "0.1.1-rc.1"), -1);
  assert.equal(compareVersions("0.1.1-rc.2", "0.1.1-rc.1"), 1);
  assert.equal(compareVersions("0.1.1", "0.1.1-rc.9"), 1);
  assert.equal(compareVersions("1.0.0", "1.0.0"), 0);
});

test("registry parser accepts dist-tags.latest and rejects commands", () => {
  assert.equal(parseRegistryView(JSON.stringify({ "dist-tags": { latest: "0.1.1-rc.1" }, version: "0.1.1-rc.1" })), "0.1.1-rc.1");
  assert.throws(() => parseRegistryView(JSON.stringify({ "dist-tags": { latest: "latest && whoami" } })), /invalid DSH version/);
});

test("installation discovery derives prefix from a scoped package", () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-updater-"));
  try {
    const packageDir = join(root, "node_modules", "@deepseek-ai", "dsh");
    const libDir = join(packageDir, "lib");
    mkdirSync(libDir, { recursive: true });
    writeFileSync(join(packageDir, "package.json"), JSON.stringify({ name: "@deepseek-ai/dsh", version: "0.1.0-rc.6" }));
    const entry = join(libDir, "bin.js");
    writeFileSync(entry, "");
    assert.deepEqual(discoverInstallation(entry), {
      packageDir,
      manifestPath: join(packageDir, "package.json"),
      prefix: root,
      version: "0.1.0-rc.6"
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
