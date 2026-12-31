// A request as code in a few languages, from what is sent: variables have their values.
import { buildRequest, toCurl, type HttpDraft, type HttpPayload, type HttpRow, type Variables } from './httpRequest.ts';

const js = (text: string): string => JSON.stringify(text);
const indent = (text: string, by: string): string => text.replace(/\n/g, `\n${by}`);

/** Headers of the same name in one, for languages that keep them by name. */
function headerPairs(p: HttpPayload): [string, string][] {
  const out: [string, string][] = [];
  for (const h of p.headers) {
    const same = out.find(([name]) => name.toLowerCase() === h.name.toLowerCase());
    if (same) same[1] += `, ${h.value}`;
    else out.push([h.name, h.value]);
  }
  return out;
}

function toFetch(p: HttpPayload): string {
  const lines = [`method: ${js(p.method)},`];
  const headers = headerPairs(p);
  if (headers.length) lines.push(`headers: {\n${headers.map(([k, v]) => `  ${js(k)}: ${js(v)},`).join('\n')}\n},`);
  const before: string[] = [];
  if (p.parts) {
    before.push('const form = new FormData();');
    for (const part of p.parts) before.push(part.file ? `form.append(${js(part.name)}, file, ${js(part.file)}); // file: a File or Blob` : `form.append(${js(part.name)}, ${js(part.value ?? '')});`);
    lines.push('body: form,');
  } else if (p.data !== undefined) lines.push('body: file, // a File or Blob');
  else if (p.text !== undefined) lines.push(`body: ${js(p.text)},`);
  if (p.noRedirects) lines.push('redirect: "manual",');
  return [...before, `const response = await fetch(${js(p.url)}, {`, ...lines.map((l) => `  ${indent(l, '  ')}`), '});', 'console.log(response.status, await response.text());'].join('\n');
}

function toPython(p: HttpPayload): string {
  const args = [js(p.method), js(p.url)];
  const headers = headerPairs(p);
  if (headers.length) args.push(`headers={\n${headers.map(([k, v]) => `    ${js(k)}: ${js(v)},`).join('\n')}\n}`);
  // (None, value) makes a field without a file, and the body a multipart one also when no file is in it.
  if (p.parts) args.push(`files=[\n${p.parts.map((x) => `    (${js(x.name)}, ${x.file ? `open(${js(x.file)}, "rb")` : `(None, ${js(x.value ?? '')})`}),`).join('\n')}\n]`);
  else if (p.data !== undefined) args.push('data=open("FILE", "rb")');
  else if (p.text !== undefined) args.push(`data=${js(p.text)}.encode()`);
  args.push(`timeout=${p.timeoutMs / 1000}`);
  if (p.noRedirects) args.push('allow_redirects=False');
  if (p.skipVerify) args.push('verify=False');
  return ['import requests', '', 'response = requests.request(', ...args.map((a) => `    ${indent(a, '    ')},`), ')', 'print(response.status_code, response.text)'].join('\n');
}

function toGo(p: HttpPayload): string {
  const uses = new Set(['fmt', 'io', 'net/http', 'time']);
  const out: string[] = [];
  const check = ['if err != nil {', '\tpanic(err)', '}'];
  let body = 'nil';
  if (p.parts) {
    uses.add('bytes').add('mime/multipart');
    out.push('var body bytes.Buffer', 'form := multipart.NewWriter(&body)');
    for (const part of p.parts) {
      if (!part.file) {
        out.push(`form.WriteField(${js(part.name)}, ${js(part.value ?? '')})`);
        continue;
      }
      uses.add('os');
      out.push('{', `\tfile, err := os.Open(${js(part.file)})`, ...check.map((l) => `\t${l}`), '\tdefer file.Close()', `\tpart, _ := form.CreateFormFile(${js(part.name)}, ${js(part.file)})`, '\tio.Copy(part, file)', '}');
    }
    out.push('form.Close()', '');
    body = '&body';
  } else if (p.data !== undefined) {
    uses.add('os');
    out.push('file, err := os.Open("FILE")', ...check, 'defer file.Close()', '');
    body = 'file';
  } else if (p.text !== undefined) {
    uses.add('strings');
    body = `strings.NewReader(${js(p.text)})`;
  }
  out.push(`request, err := http.NewRequest(${js(p.method)}, ${js(p.url)}, ${body})`, ...check);
  for (const h of p.headers) out.push(h.name.toLowerCase() === 'host' ? `request.Host = ${js(h.value)}` : `request.Header.Add(${js(h.name)}, ${js(h.value)})`);
  if (p.parts) out.push('request.Header.Set("Content-Type", form.FormDataContentType())');
  out.push('', `client := &http.Client{Timeout: ${p.timeoutMs} * time.Millisecond}`);
  if (p.noRedirects) out.push('client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }');
  if (p.skipVerify) {
    uses.add('crypto/tls');
    out.push('client.Transport = &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}');
  }
  out.push('response, err := client.Do(request)', ...check, 'defer response.Body.Close()', 'answer, _ := io.ReadAll(response.Body)', 'fmt.Println(response.Status, string(answer))');
  return ['package main', '', 'import (', ...[...uses].sort().map((u) => `\t"${u}"`), ')', '', 'func main() {', ...out.map((l) => (l ? `\t${l}` : '')), '}'].join('\n');
}

function toPowerShell(p: HttpPayload): string {
  // PowerShell takes the curly quotes for quotes too.
  const q = (text: string) => `'${text.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;
  const known = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(p.method);
  const args = [`${known ? '-Method' : '-CustomMethod'} ${known ? p.method : q(p.method)}`, `-Uri ${q(p.url)}`];
  const headers = headerPairs(p);
  const own = ([name]: [string, string]) => /^(content-type|user-agent)$/i.test(name);
  const table = headers.filter((h) => !own(h));
  for (const [name, value] of headers.filter(own)) args.push(`${name.toLowerCase() === 'user-agent' ? '-UserAgent' : '-ContentType'} ${q(value)}`);
  if (table.length) args.push(`-Headers @{\n${table.map(([k, v]) => `    ${q(k)} = ${q(v)}`).join('\n')}\n  }`);
  if (p.parts) args.push(`-Form ([ordered]@{\n${p.parts.map((x) => `    ${q(x.name)} = ${x.file ? `Get-Item ${q(x.file)}` : q(x.value ?? '')}`).join('\n')}\n  })`);
  else if (p.data !== undefined) args.push("-InFile 'FILE'");
  else if (p.text !== undefined) args.push(`-Body ([Text.Encoding]::UTF8.GetBytes(${q(p.text)}))`);
  args.push(`-TimeoutSec ${Math.ceil(p.timeoutMs / 1000)}`);
  if (p.noRedirects) args.push('-MaximumRedirection 0');
  if (p.skipVerify) args.push('-SkipCertificateCheck');
  return `Invoke-WebRequest ${args.join(' `\n  ')}`;
}

export const CODE: { id: string; label: string; make: (p: HttpPayload) => string }[] = [
  { id: 'curl', label: 'cURL', make: toCurl },
  { id: 'powershell', label: 'PowerShell', make: toPowerShell },
  { id: 'fetch', label: 'JavaScript (fetch)', make: toFetch },
  { id: 'python', label: 'Python (requests)', make: toPython },
  { id: 'go', label: 'Go', make: toGo },
];

const HIDDEN = '******';
const SECRET = /authorization|cookie|token|secret|password|api-?key/i;

/** The code of a request, or why there is none. `masked` leaves out logins and secrets: for the screen, not to copy. */
export function codeOf(draft: HttpDraft, vars: HttpRow[], language: string, masked = false): { code: string } | { problem: string } {
  const values: Variables = {};
  for (const v of vars) if (v.on && v.key.trim()) values[v.key.trim()] = masked && v.secret && v.value ? HIDDEN : v.value;
  const hide = (rows: HttpRow[]) =>
    rows.map((r) => {
      if (!SECRET.test(r.key) || !r.value) return r;
      const { raw: _, ...rest } = r;
      return { ...rest, value: HIDDEN };
    });
  const { auth } = draft;
  const shown: HttpDraft = masked
    ? { ...draft, params: hide(draft.params), headers: hide(draft.headers), form: hide(draft.form), auth: { ...auth, token: auth.token && HIDDEN, keyValue: auth.keyValue && HIDDEN } }
    : draft;
  const built = buildRequest(shown, values);
  if (typeof built === 'string') return { problem: built };
  const { payload } = built;
  // Basic is only another way of writing the password.
  if (masked) payload.headers = payload.headers.map((h) => (h.name === 'Authorization' && h.value.startsWith('Basic ') ? { ...h, value: `Basic ${HIDDEN}` } : h));
  return { code: (CODE.find((c) => c.id === language) ?? CODE[0]).make(payload) };
}
