// What scripts/shots.mjs needs to know of datacc: its sample servers, how it starts and its screens.
import { execFileSync, spawn } from "node:child_process";
import { openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), PID = "/tmp/datacc-shots.pid", NAME = "datacc-shots-";
const url = "http://127.0.0.1:8099";
export const first = "table:orders";
export const screens = "postgres, table:<name> (customers, orders), sql:<query>, redis, key:<name>, api; after \"up kafka nats\" also kafka, nats";
const RAIL = { postgres: "Postgres", redis: "Redis", kafka: "Kafka", nats: "NATS", api: "API" };

const sh = (cmd, args, o = {}) => execFileSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 1 << 27, ...o });
const until = async (what, fn, s = 60) => { for (const end = Date.now() + s * 1000; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) { try { if (await fn()) return; } catch { /* not yet */ } } throw Error(`${what}: not in ${s} s`); };

const SQL = `CREATE TABLE customers(id serial PRIMARY KEY, full_name text NOT NULL, email text UNIQUE, country char(2), tags text[], profile jsonb, created_at timestamptz DEFAULT now());
CREATE TABLE orders(id serial PRIMARY KEY, customer_id int REFERENCES customers, status text, total numeric(10,2), note text, paid boolean, created_at timestamptz);
CREATE INDEX ON orders(customer_id);
INSERT INTO customers(full_name,email,country,tags,profile) SELECT 'Customer '||i, 'c'||i||'@example.com', (ARRAY['TR','DE','US','FR'])[1+i%4], ARRAY['new','vip'], jsonb_build_object('level', i%5, 'address', jsonb_build_object('city','City '||i%9)) FROM generate_series(1,400) i;
INSERT INTO orders(customer_id,status,total,note,paid,created_at) SELECT 1+i%400, (ARRAY['open','paid','sent','returned'])[1+i%4], (i*7.35)%900, CASE WHEN i%5=0 THEN 'Leave it with the neighbour, second floor' END, i%3=0, timestamptz '2026-01-01' + i*interval '7 minutes' FROM generate_series(1,25000) i;`;
const REDIS = ["SET greeting hello", "SET page:home:html <h1>Shop</h1> EX 86400", "HSET user:1 name Ada country TR level 3", "HSET user:2 name Linus country FI level 5", "RPUSH queue:mail a@example.com b@example.com c@example.com", "SADD tags new vip sale", "ZADD scores 10 ada 25 linus 17 grace", "XADD events * type order id 1", "XADD events * type payment id 1", `SET cart:7 '{"items":[{"sku":"A-1","count":2}],"total":59.9}'`].join("\n");

const IMAGES = {
  pg: ["postgres:16-alpine", ["-e", "POSTGRES_PASSWORD=secret", "-e", "POSTGRES_DB=shop", "-p", "127.0.0.1:25432:5432"]],
  redis: ["redis:7-alpine", ["-p", "127.0.0.1:26379:6379"]],
  nats: ["nats:2.11-alpine", ["-p", "127.0.0.1:24222:4222"], ["-js"]],
  kafka: ["apache/kafka:3.9.1", ["-p", "127.0.0.1:29092:29092", ...Object.entries({ NODE_ID: 1, PROCESS_ROLES: "broker,controller", CONTROLLER_QUORUM_VOTERS: "1@localhost:9093", CONTROLLER_LISTENER_NAMES: "CONTROLLER", LISTENERS: "IN://:9092,OUT://:29092,CONTROLLER://:9093", ADVERTISED_LISTENERS: "IN://localhost:9092,OUT://127.0.0.1:29092", INTER_BROKER_LISTENER_NAME: "IN", LISTENER_SECURITY_PROTOCOL_MAP: "IN:PLAINTEXT,OUT:PLAINTEXT,CONTROLLER:PLAINTEXT", OFFSETS_TOPIC_REPLICATION_FACTOR: 1 }).flatMap(([k, v]) => ["-e", `KAFKA_${k}=${v}`])]],
};
const running = (n) => sh("docker", ["ps", "-q", "-f", `name=^${NAME}${n}$`]).trim();
const inside = (n, args, input) => sh("docker", ["exec", "-i", NAME + n, ...args], { input });

export async function up(more) {
  for (const n of more) if (!["kafka", "nats"].includes(n)) throw Error("up takes kafka and nats, not " + n);
  for (const n of ["pg", "redis", ...more]) {
    if (running(n)) continue;
    const [image, opts, cmd = []] = IMAGES[n];
    sh("docker", ["run", "-d", "--rm", "--name", NAME + n, ...opts, image, ...cmd]);
    if (n === "pg") { await until("PostgreSQL", () => inside("pg", ["psql", "-h", "127.0.0.1", "-U", "postgres", "-d", "shop", "-c", "select 1"])); inside("pg", ["psql", "-U", "postgres", "-d", "shop", "-v", "ON_ERROR_STOP=1", "-q"], SQL); }
    if (n === "redis") { await until("Redis", () => inside("redis", ["redis-cli", "ping"]).includes("PONG")); inside("redis", ["redis-cli"], REDIS); }
    if (n === "kafka") { await until("Kafka", () => { inside("kafka", ["/opt/kafka/bin/kafka-topics.sh", "--bootstrap-server", "localhost:9092", "--create", "--if-not-exists", "--topic", "orders", "--partitions", "3"]); return true; }, 90); inside("kafka", ["/opt/kafka/bin/kafka-console-producer.sh", "--bootstrap-server", "localhost:9092", "--topic", "orders"], Array.from({ length: 60 }, (_, i) => `{"id":${i + 1},"status":"open","total":${(i * 7.35).toFixed(2)}}`).join("\n")); }
  }
  // The page is inside the program. Its build overwrites a committed placeholder: that is put back.
  sh("bash", ["-c", "[ -d web/node_modules ] || npm --prefix web ci; npm --prefix web run build && go build -o /tmp/datacc-shots ./cmd/server; r=$?; git checkout -q -- internal/api/dist/index.html; exit $r"]);
  stop();
  const env = { ...process.env, LISTEN_ADDR: url.slice(7), PG_HOST: "127.0.0.1", PG_PORT: "25432", PG_USER: "postgres", PG_PASSWORD: "secret", PG_DATABASE: "shop", PG_SSLMODE: "disable", REDIS_HOST: "127.0.0.1", REDIS_PORT: "26379" };
  if (running("kafka")) env.KAFKA_BROKERS = "127.0.0.1:29092";
  if (running("nats")) Object.assign(env, { NATS_HOST: "127.0.0.1", NATS_PORT: "24222" });
  const log = openSync("/tmp/datacc-shots.log", "w"), p = spawn("/tmp/datacc-shots", [], { env, detached: true, stdio: ["ignore", log, log] });
  p.unref(); writeFileSync(PID, String(p.pid));
  await until("datacc (/tmp/datacc-shots.log)", () => fetch(url + "/api/health").then((r) => r.ok), 20);
  return url;
}
function stop() { try { process.kill(Number(readFileSync(PID, "utf8"))); } catch { /* it does not run */ } rmSync(PID, { force: true }); }
export function down() { stop(); for (const n of Object.keys(IMAGES)) if (running(n)) sh("docker", ["rm", "-f", NAME + n]); }

export async function load(page, { theme }) {
  await page.goto(`${url}/?theme=${theme}`).catch(() => { throw Error("datacc does not answer: node scripts/shots.mjs up"); });
  await page.locator(".tool-rail").waitFor();
}
export async function go(page, screen) {
  const [kind, ...rest] = screen.split(":"), what = rest.join(":"), engine = { table: "postgres", sql: "postgres", key: "redis" }[kind] || kind;
  if (!RAIL[engine]) throw Error(`no screen "${screen}": ${screens}`);
  await page.locator(".tool-rail .rail-btn", { hasText: RAIL[engine] }).first().click();
  if (kind === "table") { await page.locator(".tree-row-table", { hasText: what }).first().dblclick(); await page.locator('tr[data-row="e0"]').first().waitFor(); }
  if (kind === "key") { await page.getByRole("button", { name: "Flat", exact: true }).click(); await page.getByText(what, { exact: true }).first().click(); }
  if (kind === "sql") { await page.locator(".cm-content:visible").last().click(); await page.keyboard.insertText(what); await page.keyboard.press("Escape"); await page.keyboard.press("Control+Enter"); }
  await page.waitForTimeout(500);
}
