import type { RedisTlsFields } from './types';

/** Only the certificate fields that are filled in. */
export function redisTlsOf(from: RedisTlsFields): RedisTlsFields {
  const out: RedisTlsFields = {};
  for (const key of ['tlsCa', 'tlsCert', 'tlsKey', 'tlsServerName'] as const) {
    const text = from[key]?.trim();
    if (text) out[key] = text;
  }
  if (from.useCurrentTls) out.useCurrentTls = true;
  return out;
}

/** Sorts the parts of a PEM text into the fields they are for. A file often holds the certificate and its key. */
export function pemParts(text: string): { certs: string; key: string } {
  const certs: string[] = [];
  let key = '';
  for (const [block, type] of text.matchAll(/-----BEGIN ([A-Z0-9 ]+)-----[\s\S]*?-----END \1-----/g)) {
    if (type.endsWith('CERTIFICATE')) certs.push(block);
    else if (type.endsWith('PRIVATE KEY') && !key) key = block;
  }
  return { certs: certs.join('\n'), key };
}

/** What to change when a file is chosen for a field, or what is wrong with it. */
export function fieldsFromFile(field: 'tlsCa' | 'tlsCert' | 'tlsKey', text: string): RedisTlsFields | string {
  const { certs, key } = pemParts(text);
  if (field === 'tlsKey') return key ? { tlsKey: key } : 'There is no private key in PEM format in this file.';
  if (!certs) return 'There is no certificate in PEM format in this file.';
  if (field === 'tlsCa') return { tlsCa: certs };
  return key ? { tlsCert: certs, tlsKey: key } : { tlsCert: certs };
}
