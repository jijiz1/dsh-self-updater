import { spawn } from "node:child_process";

const [parentRaw, executable, entry, cwd, argsJson] = process.argv.slice(2);
const parentPid = Number(parentRaw);
const args = JSON.parse(argsJson);

if (!Number.isSafeInteger(parentPid) || parentPid <= 0 || !Array.isArray(args)) process.exit(2);

const deadline = Date.now() + 30_000;
let parentAlive = true;
while (Date.now() < deadline) {
  try { process.kill(parentPid, 0); } catch { parentAlive = false; }
  if (!parentAlive) break;
  await new Promise((resolve) => setTimeout(resolve, 250));
}
if (parentAlive) process.exit(3);

const child = spawn(executable, [entry, ...args], {
  cwd,
  env: process.env,
  detached: true,
  stdio: "ignore",
  windowsHide: true
});
child.unref();
