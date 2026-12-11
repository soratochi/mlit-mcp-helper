import fs from "node:fs";
import { fileURLToPath } from "node:url";

// src/version.ts and dist/version.js both sit one level below package.json,
// which npm always includes in the published package.
function readPackageVersion(): string {
  try {
    const pkgPath = fileURLToPath(new URL("../package.json", import.meta.url));
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: unknown };
    if (typeof pkg.version === "string" && pkg.version.length > 0) return pkg.version;
  } catch {
    // fall through
  }
  return "0.0.0";
}

export const PACKAGE_VERSION = readPackageVersion();
