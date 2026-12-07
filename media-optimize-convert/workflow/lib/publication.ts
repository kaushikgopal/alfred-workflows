import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function atomicMoveNoClobber(srcTmp: string, dstPath: string): string {
  const dstDir = path.dirname(dstPath);
  const parsed = path.parse(dstPath);
  const staged = path.join(
    dstDir,
    `.alfred-imgtmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}${parsed.ext}`,
  );
  fs.copyFileSync(srcTmp, staged);
  try {
    let candidate = dstPath;
    let counter = 2;
    while (true) {
      try {
        fs.linkSync(staged, candidate);
        return candidate;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") {
          candidate = path.join(dstDir, `${parsed.name}-${counter}${parsed.ext}`);
          counter++;
          continue;
        }
        throw err;
      }
    }
  } finally {
    try {
      fs.unlinkSync(staged);
    } catch {
      // ignore cleanup error
    }
  }
}
