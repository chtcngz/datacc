import type { SshFields, SshHostKey } from './types';

const SECRETS = ['sshPassword', 'sshKey', 'sshPassphrase'] as const;
const FIELDS = ['sshHost', 'sshPort', 'sshUser', 'sshAuth', ...SECRETS, 'useCurrentSsh'] as const;

/** A tunnel that has just been switched on. */
export const NEW_SSH: SshFields = { sshHost: '', sshUser: '', sshAuth: 'password' };

/** Whether to go through an SSH server, even one that is not filled in yet. */
export const hasSsh = (f: SshFields) => f.sshHost !== undefined;

const typed = (f: SshFields) => Boolean(f.sshAuth === 'key' ? f.sshKey?.trim() : f.sshPassword);

/** The secrets of a tunnel that the page does not know, but the server does. */
export function hiddenSsh(f: SshFields): string[] {
  if (!hasSsh(f) || !f.useCurrentSsh || typed(f)) return [];
  return f.sshAuth === 'key' ? ['sshKey', 'sshPassphrase'] : ['sshPassword'];
}

/** The tunnel's part of a request to connect. */
export function sshPayload(f: SshFields): SshFields {
  if (!hasSsh(f)) return {};
  return {
    sshHost: f.sshHost?.trim(),
    sshPort: Number(f.sshPort) || 22,
    sshUser: f.sshUser?.trim() ?? '',
    ...(f.sshAuth === 'key'
      ? { sshAuth: 'key', sshKey: f.sshKey?.trim() ?? '', sshPassphrase: f.sshPassphrase ?? '' }
      : { sshAuth: 'password', sshPassword: f.sshPassword ?? '' }),
    ...(hiddenSsh(f).length ? { useCurrentSsh: true } : {}),
  };
}

/** What is wrong with the form; '' if nothing is. */
export function sshProblem(f: SshFields): string {
  if (!hasSsh(f)) return '';
  const port = f.sshPort ?? 22;
  if (!f.sshHost?.trim()) return 'Enter the SSH host, or turn the SSH tunnel off.';
  if (/[@/\s]/.test(f.sshHost.trim())) return 'The SSH host is a name or an address only: the user has a field of its own.';
  if (!Number.isInteger(port) || port < 1 || port > 65535) return 'The SSH port must be between 1 and 65535.';
  if (!f.sshUser?.trim()) return 'Enter the SSH user.';
  if (typed(f) || f.useCurrentSsh) return '';
  return f.sshAuth === 'key' ? 'Choose the SSH private key, or paste its text.' : 'Enter the SSH password.';
}

/** The form after a change. What the server remembers is for one server and user only. */
export function changeSsh(f: SshFields, patch: SshFields): SshFields {
  const elsewhere = (['sshHost', 'sshPort', 'sshUser', 'sshAuth'] as const).some((k) => k in patch && patch[k] !== f[k]);
  return { ...(elsewhere ? { useCurrentSsh: false } : {}), ...patch };
}

/** Takes the tunnel away. */
export const noSsh = (): SshFields => Object.fromEntries(FIELDS.map((k) => [k, undefined]));

/** The tunnel of a session or a data source, for another connection through it: without its secrets, which the
 * server remembers. */
export function sshOf(from: SshFields | null | undefined): SshFields {
  if (!from?.sshHost) return {};
  const { sshHost, sshPort, sshUser, sshAuth } = from;
  return { sshHost, sshPort, sshUser, sshAuth, useCurrentSsh: true };
}

/** The tunnel of a data source for a new one beside it, which has the secrets of the first. */
export function sshCopy(from: (SshFields & { id: string; secretsFrom?: string }) | undefined): SshFields & { secretsFrom?: string } {
  if (!from || !hasSsh(from)) return {};
  return { ...from.sshHost ? { ...sshPayload(from), useCurrentSsh: from.useCurrentSsh } : NEW_SSH, secretsFrom: from.secretsFrom ?? from.id };
}

/** How a tunnel is kept on this computer. */
export function keptSsh(f: SshFields, secrets = true): SshFields {
  const { useCurrentSsh: _u, ...kept } = sshPayload(f);
  if (!secrets) for (const name of SECRETS) delete kept[name];
  return kept;
}

/** The fields of anything that has them, without the tunnel's. */
export function withoutSsh(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(data).filter(([k]) => !(FIELDS as readonly string[]).includes(k)));
}

/** Whether both are reached the same way: an address behind an SSH server is another server than without it. */
export function sameWay(a: SshFields, b: SshFields): boolean {
  const way = (f: SshFields) => (f.sshHost ? `${f.sshHost.trim().toLowerCase()}:${Number(f.sshPort) || 22}` : '');
  return way(a) === way(b);
}

/** What is wrong with a file chosen as the private key; '' if nothing is. */
export function keyFileProblem(text: string): string {
  if (/^PuTTY-User-Key-File/.test(text)) return 'This is a PuTTY key (.ppk). Open it in PuTTYgen and use Conversions > Export OpenSSH key.';
  if (/^(ssh-|ecdsa-)/.test(text)) return 'This is the public key. The private one is the file of the same name without .pub.';
  return /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text) ? '' : 'There is no private key in this file.';
}

// The question whether an SSH server is the right one. One at a time; the dialog shows it.
interface Question {
  key: SshHostKey;
  answer: (yes: boolean) => void;
}
let question: Question | null = null;
const listeners = new Set<() => void>();

function show(next: Question | null) {
  question = next;
  listeners.forEach((tell) => tell());
}

export const hostKeyQuestion = () => question;

export function onHostKeyQuestion(tell: () => void): () => void {
  listeners.add(tell);
  return () => listeners.delete(tell);
}

export function askHostKey(key: SshHostKey): Promise<boolean> {
  question?.answer(false);
  return new Promise((resolve) => {
    show({
      key,
      answer: (yes) => {
        show(null);
        resolve(yes);
      },
    });
  });
}
