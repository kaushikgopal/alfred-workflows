import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { AppBundle } from "./model.ts";

// Alfred starts a new process for each click; only the private cache holds authority.
export interface RetryReceipt {
  readonly app: AppBundle;
  readonly failed: readonly [string, string][];
}

const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const lifetimeMs = 30 * 60_000;

export async function fileIdentity(file: string): Promise<string | null> {
  const stat = await fs.lstat(file, { bigint: true }).catch(() => null);
  return stat && !stat.isSymbolicLink() ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : null;
}

export async function missing(file: string): Promise<boolean> {
  return fs.lstat(file).then(() => false, (err: NodeJS.ErrnoException) => err.code === "ENOENT");
}

async function privateRetryDir(dir: string): Promise<boolean> {
  const stat = await fs.lstat(dir);
  return stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0;
}

export async function saveRetry(dir: string, receipt: RetryReceipt): Promise<string> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await privateRetryDir(dir))) throw new Error("Retry cache is not private");
  for (const name of await fs.readdir(dir)) {
    if (!idPattern.test(name)) continue;
    const file = path.join(dir, name);
    const stat = await fs.lstat(file).catch(() => null);
    if (stat?.isFile() && stat.uid === process.getuid?.() && Date.now() - stat.mtimeMs > lifetimeMs) {
      await fs.unlink(file).catch(() => {});
    }
  }
  const id = randomUUID();
  await fs.writeFile(path.join(dir, id), JSON.stringify(receipt), { flag: "wx", mode: 0o600 });
  return JSON.stringify([...receipt.failed.map(([file]) => file), `retry:${id}`]);
}

export async function readRetry(dir: string, token: string, appPath: string): Promise<RetryReceipt | null> {
  if (!token.startsWith("retry:") || !idPattern.test(token.slice(6))) return null;
  const file = path.join(dir, token.slice(6));
  try {
    if (!(await privateRetryDir(dir))) return null;
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0
      || Date.now() - stat.mtimeMs > lifetimeMs) return null;
    const receipt: RetryReceipt = JSON.parse(await fs.readFile(file, "utf8"));
    if (receipt.app.path !== path.resolve(appPath) || receipt.app.protection.kind !== "none"
      || !Array.isArray(receipt.failed) || !receipt.failed.length
      || !receipt.failed.every(([p, id]) => typeof p === "string" && typeof id === "string")) return null;
    return receipt;
  } catch {
    return null;
  }
}

export async function claimRetry(dir: string, token: string): Promise<boolean> {
  try {
    await fs.unlink(path.join(dir, token.slice(6)));
    return true;
  } catch {
    return false;
  }
}
