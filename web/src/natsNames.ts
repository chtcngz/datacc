/** What a stream is for: KV buckets and object stores are streams with a prefix (as in panels/nats/workspace.js). */
export function natsKind(stream: string): { label: string; detail: string } {
  if (stream.startsWith('KV_')) return { label: stream.slice(3), detail: 'KV bucket' };
  if (stream.startsWith('OBJ_')) return { label: stream.slice(4), detail: 'object store' };
  return { label: stream, detail: 'stream' };
}

const PROBLEMS: Record<string, string> = {
  denied: 'This login may not list the streams.',
  disabled: 'JetStream is off for this server or account.',
  timeout: 'NATS did not answer in time.',
  auth: 'NATS refused the login.',
  closed: 'Not connected to NATS.',
  connection: 'No connection to NATS.',
};

/** The sentence for the one word the server gives. */
export function natsProblem(code: string): string {
  return PROBLEMS[code] ?? 'The streams could not be read.';
}
