import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const DSH_PACKAGE = "@deepseek-ai/dsh";
export const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/;

export function assertVersion(value) {
  if (typeof value !== "string" || !VERSION_PATTERN.test(value)) {
    throw new Error(`registry returned an invalid DSH version: ${JSON.stringify(value)}`);
  }
  return value;
}

function parseIdentifier(value) {
  return /^\d+$/.test(value) ? Number(value) : value;
}

export function parseSemver(value) {
  assertVersion(value);
  const [withoutBuild] = value.split("+");
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(withoutBuild);
  const [, major, minor, patch, prerelease = ""] = match;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: prerelease === "" ? [] : prerelease.split(/[.-]/).map(parseIdentifier)
  };
}

export function compareVersions(left, right) {
  const a = parseSemver(left);
  const b = parseSemver(right);
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const av = a.prerelease[index];
    const bv = b.prerelease[index];
    if (av === undefined) return -1;
    if (bv === undefined) return 1;
    if (av === bv) continue;
    if (typeof av === "number" && typeof bv === "string") return -1;
    if (typeof av === "string" && typeof bv === "number") return 1;
    return av < bv ? -1 : 1;
  }
  return 0;
}

export function parseRegistryView(stdout) {
  const parsed = JSON.parse(stdout);
  const latest = parsed?.["dist-tags"]?.latest ?? parsed?.distTags?.latest ?? parsed?.version;
  return assertVersion(latest);
}

function readPackage(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export function discoverInstallation(entryPath) {
  let cursor = resolve(entryPath);
  if (!existsSync(cursor)) throw new Error(`DSH entry does not exist: ${cursor}`);
  cursor = dirname(cursor);
  while (true) {
    const manifestPath = join(cursor, "package.json");
    const manifest = readPackage(manifestPath);
    if (manifest?.name === DSH_PACKAGE) {
      const nodeModules = dirname(dirname(cursor));
      if (nodeModules.split(/[\\/]/).at(-1) !== "node_modules") {
        throw new Error(`cannot derive installation prefix from ${cursor}`);
      }
      return {
        packageDir: cursor,
        manifestPath,
        prefix: dirname(nodeModules),
        version: assertVersion(manifest.version)
      };
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  throw new Error(`cannot locate ${DSH_PACKAGE} above ${entryPath}`);
}

export function trimLog(text, max = 160) {
  const normalized = String(text).replace(/\r/g, "").trim();
  return normalized.length <= max ? normalized : `${normalized.slice(0, max - 1)}…`;
}
