import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Message for an unexpected failure, safe to show the user. */
export function failureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0].trim() || "Unexpected error";
}

export function isInvokedDirectly(moduleUrl: string): boolean {
  const script = process.argv[1];
  return Boolean(script && moduleUrl === pathToFileURL(realpathSync(script)).href);
}
