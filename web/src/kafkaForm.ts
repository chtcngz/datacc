import type { KafkaConnectPayload, KafkaFields, KafkaSession } from './types';

export const EMPTY_KAFKA: KafkaFields = {
  brokers: '',
  security: 'plain',
  ca: '',
  cert: '',
  key: '',
  mechanism: '',
  username: '',
  password: '',
  registry: '',
  registryUser: '',
  registryPassword: '',
  registryCa: '',
  manage: false,
  keep: true,
};

/** The form for changing a connection. It has no password and no certificate: those stay on the server. */
export function kafkaFieldsOf(session: KafkaSession | null): KafkaFields {
  if (!session?.connected) return EMPTY_KAFKA;
  return {
    ...EMPTY_KAFKA,
    brokers: session.brokers,
    security: session.clientCert ? 'mtls' : session.tls ? 'tls' : 'plain',
    mechanism: session.mechanism,
    username: session.username,
    registry: session.registry,
    registryUser: session.registryUser,
    manage: session.manage,
  };
}

const pemProblem = (text: string, kind: 'certificate' | 'key'): string => {
  if (!text.trim()) return '';
  if (kind === 'key' && /ENCRYPTED/.test(text)) return 'A private key with a passphrase cannot be used.';
  const wanted =
    kind === 'key'
      ? /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+-----END/
      : /-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----/;
  return wanted.test(text) ? '' : `The ${kind === 'key' ? 'private key' : 'certificate'} is not in PEM format.`;
};

/** What is wrong with a list of brokers; '' if nothing is. */
export function brokersProblem(text: string): string {
  const addresses = text.split(',').map((a) => a.trim()).filter(Boolean);
  if (!addresses.length) return 'Enter at least one broker, such as broker.example.org:9092.';
  for (const address of addresses) {
    if (/[@?#/\\\s]/.test(address)) return `${address}: enter host:port only, without a scheme or a login.`;
    const parts = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(address);
    if (!parts || Number(parts[2]) < 1 || Number(parts[2]) > 65535) {
      return `${address}: a broker needs a host and a port, such as broker.example.org:9092.`;
    }
  }
  return '';
}

/** The request to connect, or what is wrong with the form. */
export function kafkaPayload(f: KafkaFields, session: KafkaSession | null): KafkaConnectPayload | string {
  const brokers = f.brokers.split(',').map((a) => a.trim()).filter(Boolean).join(',');
  const registry = f.registry.trim().replace(/\/+$/, '');
  const tls = f.security !== 'plain';
  const mtls = f.security === 'mtls';
  const kept = f.keep && Boolean(session?.connected && session.brokers === brokers);
  const keptCert = kept && Boolean(session?.clientCert) && !f.cert.trim() && !f.key.trim();
  const problem =
    brokersProblem(f.brokers) ||
    (tls && pemProblem(f.ca, 'certificate')) ||
    (mtls && (pemProblem(f.cert, 'certificate') || pemProblem(f.key, 'key'))) ||
    (mtls && !keptCert && (!f.cert.trim() || !f.key.trim()) && 'mTLS needs a client certificate and its private key.') ||
    (f.mechanism && !f.username.trim() && 'Enter the user of the login.') ||
    (registry && (!/^https?:\/\//i.test(registry) || /[@?#]/.test(registry)) &&
      'The Schema Registry needs an http or https address without a login.') ||
    (registry && pemProblem(f.registryCa, 'certificate'));
  if (problem) return problem;
  return {
    brokers,
    tls,
    ...(tls ? { ca: f.ca.trim() } : {}),
    ...(mtls ? { cert: f.cert.trim(), key: f.key.trim() } : {}),
    ...(f.mechanism ? { mechanism: f.mechanism, username: f.username.trim(), password: f.password } : {}),
    ...(registry
      ? {
          registry,
          registryUser: f.registryUser.trim(),
          registryPassword: f.registryPassword,
          registryCa: f.registryCa.trim(),
        }
      : {}),
    manage: f.manage,
    keepSecrets: f.keep,
    // Going from mTLS to TLS must not bring the certificate back.
    ...(tls && !mtls ? { noClientCert: true } : {}),
  };
}
