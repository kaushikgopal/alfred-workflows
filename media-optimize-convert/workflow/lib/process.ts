import { execFile } from "node:child_process";

export function runCommand(cmd: readonly string[]): Promise<readonly [number, string]> {
  const [bin, ...args] = cmd;
  return new Promise((resolve) => {
    execFile(bin, args, { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      const msg = (stderr || stdout || (err ? err.message : "")).trim();
      resolve([code, msg]);
    });
  });
}
