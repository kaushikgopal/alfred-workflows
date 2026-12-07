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
