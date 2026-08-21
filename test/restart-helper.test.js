import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("restart helper relaunches the original Node entry after its parent is gone", async () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-restart-"));
  try {
    const marker = join(root, "started.txt");
    const entry = join(root, "entry.mjs");
    writeFileSync(entry, 'import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], "started");\n');
    const helper = resolve("lib/restart-helper.mjs");
    await new Promise((resolvePromise, reject) => {
      const child = spawn(process.execPath, [
        helper,
        "2147483647",
        process.execPath,
        entry,
        root,
        JSON.stringify([marker])
      ], { cwd: root, stdio: "ignore", windowsHide: true });
      child.on("error", reject);
      child.on("close", (code) => code === 0 ? resolvePromise() : reject(new Error(`helper exited ${code}`)));
    });
    const deadline = Date.now() + 3000;
    while (!existsSync(marker) && Date.now() < deadline) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
    }
    assert.equal(readFileSync(marker, "utf8"), "started");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
