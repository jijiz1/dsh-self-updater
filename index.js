import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DSH_PACKAGE,
  compareVersions,
  discoverInstallation,
  parseRegistryView,
  trimLog
} from "./lib/core.js";

export const name = "self-updater";
export const inject = ["webServer"];

const packageDir = dirname(fileURLToPath(import.meta.url));
const restartHelper = join(packageDir, "lib", "restart-helper.mjs");

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'"
  });
  res.end(payload);
}

function readJsonBody(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("request body is too large"), { status: 413 }));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > limit) return;
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw === "" ? {} : JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error("request body must be valid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function assertLocalRequest(req, port) {
  const host = String(req.headers.host ?? "").toLowerCase();
  const allowed = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  if (!allowed.has(host)) throw Object.assign(new Error("untrusted host"), { status: 403 });
  const origin = req.headers.origin;
  if (origin) {
    let originHost = "";
    try { originHost = new URL(origin).host.toLowerCase(); } catch {}
    if (originHost !== host) throw Object.assign(new Error("cross-origin request rejected"), { status: 403 });
  }
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") {
    throw Object.assign(new Error("cross-site request rejected"), { status: 403 });
  }
}

function registerRoute(ctx, path, handler) {
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path,
    async handler(req, res) {
      try {
        assertLocalRequest(req, ctx.webServer.port);
        if (req.method !== "POST") {
          res.setHeader("allow", "POST");
          sendJson(res, 405, { error: "method not allowed" });
          return;
        }
        const body = await readJsonBody(req);
        sendJson(res, 200, await handler(body));
      } catch (error) {
        sendJson(res, Number.isInteger(error?.status) ? error.status : 400, {
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
  }), `self-updater: ${path}`);
}

function npmEnvironment(cacheDir) {
  return {
    ...process.env,
    npm_config_cache: cacheDir,
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false"
  };
}

function runNpm(args, options = {}) {
  return new Promise((resolve, reject) => {
    const command = process.platform === "win32" ? "npm.cmd" : "npm";
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      shell: process.platform === "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const append = (kind, chunk) => {
      const text = String(chunk);
      if (kind === "stdout") stdout = (stdout + text).slice(-262_144);
      else stderr = (stderr + text).slice(-262_144);
      options.onOutput?.(kind, text);
    };
    child.stdout.on("data", (chunk) => append("stdout", chunk));
    child.stderr.on("data", (chunk) => append("stderr", chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

class UpdateManager {
  constructor(installation, cacheDir) {
    this.installation = installation;
    this.cacheDir = cacheDir;
    this.job = null;
    this.state = {
      status: "idle",
      currentVersion: installation.version,
      latestVersion: null,
      updateAvailable: null,
      progress: 0,
      message: "尚未检查更新",
      logs: [],
      checkedAt: null,
      startedAt: null,
      finishedAt: null,
      canRestart: false
    };
  }

  snapshot() {
    return JSON.parse(JSON.stringify({
      ...this.state,
      installPrefix: this.installation.prefix,
      packageName: DSH_PACKAGE
    }));
  }

  log(message) {
    const line = trimLog(message, 240);
    if (!line) return;
    this.state.logs = [...this.state.logs.slice(-39), line];
  }

  async check() {
    if (this.job) return this.job;
    this.job = this.performCheck().finally(() => { this.job = null; });
    return this.job;
  }

  async performCheck() {
    this.state.status = "checking";
    this.state.progress = 15;
    this.state.message = "正在查询 npm registry…";
    this.state.logs = [];
    const result = await runNpm(["view", DSH_PACKAGE, "dist-tags", "version", "--json"], {
      cwd: this.installation.prefix,
      env: npmEnvironment(this.cacheDir)
    });
    if (result.code !== 0) {
      this.state.status = "failed";
      this.state.message = "检查更新失败";
      this.log(result.stderr || result.stdout || `npm exited with ${result.code}`);
      this.state.progress = 0;
      throw Object.assign(new Error(this.state.message), { status: 502 });
    }
    const latest = parseRegistryView(result.stdout);
    this.state.currentVersion = discoverInstallation(process.argv[1]).version;
    this.state.latestVersion = latest;
    this.state.updateAvailable = compareVersions(this.state.currentVersion, latest) < 0;
    this.state.status = this.state.updateAvailable ? "available" : "up-to-date";
    this.state.message = this.state.updateAvailable ? `发现新版本 ${latest}` : "当前已是最新版";
    this.state.progress = 100;
    this.state.checkedAt = Date.now();
    return this.snapshot();
  }

  startUpdate() {
    if (this.job) return this.snapshot();
    this.job = this.performUpdate().finally(() => { this.job = null; });
    return this.snapshot();
  }

  async performUpdate() {
    try {
      if (!this.state.latestVersion) await this.performCheck();
      if (!this.state.updateAvailable) return this.snapshot();
      const target = this.state.latestVersion;
      this.state.status = "updating";
      this.state.progress = 30;
      this.state.startedAt = Date.now();
      this.state.finishedAt = null;
      this.state.canRestart = false;
      this.state.message = `正在安装 ${DSH_PACKAGE}@${target}…`;
      this.state.logs = [`目标版本：${target}`, `安装目录：${this.installation.prefix}`];
      const result = await runNpm([
        "install",
        "--prefix", this.installation.prefix,
        "--save-exact",
        "--no-audit",
        "--no-fund",
        `${DSH_PACKAGE}@${target}`
      ], {
        cwd: this.installation.prefix,
        env: npmEnvironment(this.cacheDir),
        onOutput: (_kind, chunk) => {
          for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) this.log(line);
          this.state.progress = Math.min(88, this.state.progress + 1);
        }
      });
      if (result.code !== 0) throw new Error(trimLog(result.stderr || result.stdout || `npm exited with ${result.code}`, 500));
      const installed = discoverInstallation(process.argv[1]).version;
      if (installed !== target) throw new Error(`installed version ${installed} does not match target ${target}`);
      this.state.currentVersion = installed;
      this.state.updateAvailable = false;
      this.state.status = "succeeded";
      this.state.progress = 100;
      this.state.message = `更新完成：${installed}`;
      this.state.finishedAt = Date.now();
      this.state.canRestart = true;
      this.log("安装校验通过，准备重启 DSH");
      return this.snapshot();
    } catch (error) {
      this.state.status = "failed";
      this.state.progress = 0;
      this.state.message = "更新失败，当前进程仍在运行";
      this.state.finishedAt = Date.now();
      this.state.canRestart = false;
      this.log(error instanceof Error ? error.message : String(error));
      return this.snapshot();
    }
  }
}

export function apply(ctx) {
  const entry = realpathSync(process.argv[1]);
  const installation = discoverInstallation(entry);
  const dshHome = process.env.DSH_HOME || join(homedir(), ".dsh");
  const cacheDir = join(dshHome, "self-updater", "npm-cache");
  mkdirSync(cacheDir, { recursive: true });
  const manager = new UpdateManager(installation, cacheDir);

  registerRoute(ctx, "/dsh-updater/state", () => manager.snapshot());
  registerRoute(ctx, "/dsh-updater/check", () => manager.check());
  registerRoute(ctx, "/dsh-updater/update", () => manager.startUpdate());
  registerRoute(ctx, "/dsh-updater/restart", () => {
    if (!manager.state.canRestart) throw new Error("no verified update is ready to restart");
    manager.state.status = "restarting";
    manager.state.message = "DSH 正在重启…";
    const helper = spawn(process.execPath, [
      restartHelper,
      String(process.pid),
      process.execPath,
      entry,
      process.cwd(),
      JSON.stringify(process.argv.slice(2))
    ], {
      cwd: process.cwd(),
      env: process.env,
      detached: true,
      stdio: "ignore",
      windowsHide: true
    });
    helper.unref();
    setTimeout(() => process.kill(process.pid, "SIGTERM"), 900);
    return { restarting: true, targetVersion: manager.state.currentVersion };
  });
}
