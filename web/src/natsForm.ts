import type { NatsConnectPayload, NatsEndpoint, NatsFields, NatsSession } from './types';

export const EMPTY_NATS: NatsFields = {
  host: '127.0.0.1',
  port: '4222',
  domain: '',
  login: '',
  user: '',
  password: '',
  token: '',
  creds: '',
  tls: false,
  first: false,
  ca: '',
  cert: '',
  key: '',
  write: false,
  keep: true,
};

/** The form for changing a connection. It has no secret: those stay on the server. */
export function natsFieldsOf(session: NatsSession | null): NatsFields {
  if (!session?.host) return EMPTY_NATS;
  return {
    ...EMPTY_NATS,
    host: session.host,
    port: String(session.port),
    domain: session.domain,
    login: session.login,
    user: session.user,
    tls: session.tls,
    first: session.first,
    write: session.write,
  };
}

/** The form after a change. Another server gets neither this one's login nor the permission to change it. */
export function changeNats(fields: NatsFields, patch: Partial<NatsFields>): NatsFields {
  const elsewhere = (['host', 'port', 'domain', 'tls', 'first'] as const).some((k) => k in patch && patch[k] !== fields[k]);
  return {
    ...fields,
    ...(elsewhere ? { password: '', token: '', creds: '', ca: '', cert: '', key: '', write: false } : {}),
    ...patch,
  };
}

const hostOf = (text: string) => text.trim().replace(/^nats:\/\//i, '').replace(/^\[(.*)\]$/, '$1');

const samePlace = (f: NatsFields, session: NatsSession | null) =>
  f.keep && session?.host.toLowerCase() === hostOf(f.host).toLowerCase() && session.port === Number(f.port);

/** Whether the server has what is left empty from the connection before. */
export function natsKept(f: NatsFields, session: NatsSession | null) {
  const same = samePlace(f, session) && session !== null;
  return {
    login: same && f.login !== '' && session.login === f.login && session.user === f.user.trim(),
    ca: same && f.tls && session.customCa,
    cert: same && f.tls && session.clientCert,
  };
}

/** The request to connect, or what is wrong with the form. */
export function natsPayload(f: NatsFields, session: NatsSession | null): NatsConnectPayload | string {
  const host = hostOf(f.host);
  const port = Number(f.port);
  const kept = natsKept(f, session);
  if (!host || !/^[a-zA-Z0-9.:-]+$/.test(host)) return 'Enter a host, such as nats.example.org, without a login.';
  if (host.includes(':') && !/^[0-9a-fA-F.]*:[0-9a-fA-F.]*:[0-9a-fA-F:.]*$/.test(host)) return 'Enter the port in its own field.';
  if (!Number.isInteger(port) || port < 1 || port > 65535) return 'Port must be between 1 and 65535.';
  if (!/^[a-zA-Z0-9_-]*$/.test(f.domain.trim())) return 'The JetStream domain can have letters, digits, _ and - only.';
  if (f.login === 'user' && !f.user.trim()) return 'Enter the user.';
  if (f.login === 'token' && !f.token && !kept.login) return 'Enter the token.';
  if (f.login === 'creds') {
    if (!f.creds.trim() && !kept.login) return 'Choose the .creds file, or paste its content.';
    if (f.creds.trim() && !/BEGIN NATS USER JWT[\s\S]+BEGIN USER NKEY SEED/.test(f.creds)) {
      return 'This is not the content of a .creds file: it needs a user JWT and an NKEY seed.';
    }
  }
  if (f.tls && Boolean(f.cert.trim()) !== Boolean(f.key.trim())) return 'A client certificate needs its private key, and the key its certificate.';
  return {
    host,
    port,
    domain: f.domain.trim(),
    login: f.login,
    ...(f.login === 'user' ? { user: f.user.trim(), password: f.password } : {}),
    ...(f.login === 'token' ? { token: f.token } : {}),
    ...(f.login === 'creds' ? { creds: f.creds.trim() } : {}),
    tls: f.tls,
    ...(f.tls ? { first: f.first, ca: f.ca.trim(), cert: f.cert.trim(), key: f.key.trim() } : {}),
    write: f.write,
    keepSecrets: f.keep,
  };
}

/** The server's one word for a failed connection, as a sentence. */
/** onHost: datacc runs on the computer itself, not in a container. */
export function natsConnectProblem(code: string, f: NatsFields, onHost = false): string {
  switch (code) {
    case 'auth':
      return f.login === 'creds'
        ? "The server refused this .creds file. It may be another server's, or expired."
        : f.login
          ? 'The server refused this login.'
          : 'This server requires a login.';
    case 'certificate':
      return 'A certificate or the private key cannot be used: PEM is needed, and a key without a passphrase.';
    case 'invalid':
      return 'Check the host, port and login.';
    case 'connection':
      return !onHost && /^(127\.|localhost$|::1$)/i.test(hostOf(f.host))
        ? 'Could not connect. In a container, this address is the container itself: for a NATS on the computer, use host.docker.internal.'
        : `Could not connect. Check the address${f.tls ? ', the certificates' : ''} and whether the server ${f.tls ? 'uses' : 'wants'} TLS.`;
    default:
      return code || 'NATS connection failed.';
  }
}

/** The servers connected to before, the newest first: addresses only, never a login or a permission. */
export function rememberEndpoint(list: readonly NatsEndpoint[], e: NatsEndpoint): NatsEndpoint[] {
  const { host, port, domain, tls, first } = e;
  const one = { host, port, domain, tls, first };
  return [one, ...list.filter((x) => endpointName(x) !== endpointName(one) || x.first !== first)].slice(0, 32);
}

export function endpointName(e: NatsEndpoint): string {
  const host = e.host.includes(':') ? `[${e.host}]` : e.host;
  return `${host}:${e.port}${e.domain ? ` / ${e.domain}` : ''}${e.tls ? ' TLS' : ''}`;
}

/** What a page around datacc gave as saved servers, without anything else that may be in it. */
export function readEndpoints(value: unknown): NatsEndpoint[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((x) => x && typeof x.host === 'string' && Number.isInteger(x.port))
    .slice(0, 32)
    .map((x) => ({ host: x.host, port: x.port, domain: typeof x.domain === 'string' ? x.domain : '', tls: x.tls === true, first: x.first === true }));
}
