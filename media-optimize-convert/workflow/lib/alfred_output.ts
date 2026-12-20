/** Message for an unexpected failure, safe to show the user. */
export function failureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0].trim() || "Unexpected error";
}

export function emitAlfredOutput(title: string, text: string, arg = ""): void {
  const payload = {
    alfredworkflow: {
      arg,
      variables: {
        notif_title: title,
        notif_text: text,
      },
    },
  };
  process.stdout.write(JSON.stringify(payload));
}
