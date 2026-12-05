import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function isInvokedDirectly(moduleUrl: string): boolean {
  const script = process.argv[1];
  return Boolean(script && moduleUrl === pathToFileURL(realpathSync(script)).href);
}
