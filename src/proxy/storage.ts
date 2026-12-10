import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;
const MAX_DIRECTORY_FILES = 128;

export function writeManagedFile(
  filePath: string, content: string, files: RegExp, ttlMs: number, now = Date.now()
): void {
  const size = Buffer.byteLength(content);
  if (size > MAX_FILE_BYTES) throw new Error("Disk output exceeds the per-file limit");
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const entries = fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && files.test(entry.name) && entry.name !== path.basename(filePath))
    .flatMap((entry) => {
      const file = path.join(dir, entry.name);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      return stat?.isFile() ? [{ file, stat }] : [];
    })
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);

  let allocatedBytes = size;
  let allocatedFiles = 1;
  for (const { file, stat } of entries) {
    if (now - stat.mtimeMs > ttlMs || allocatedBytes + stat.size > MAX_DIRECTORY_BYTES ||
        allocatedFiles >= MAX_DIRECTORY_FILES) {
      try {
        fs.unlinkSync(file);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    } else {
      allocatedBytes += stat.size;
      allocatedFiles++;
    }
  }

  const tempPath = filePath + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tempPath, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
    fs.utimesSync(tempPath, now / 1000, now / 1000);
    fs.renameSync(tempPath, filePath);
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}
