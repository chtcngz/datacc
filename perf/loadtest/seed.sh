#!/usr/bin/env bash
# Fills the test PostgreSQL and Redis of the load test. Only for servers made for this test.
set -euo pipefail
export PGHOST=127.0.0.1 PGPORT="${PGPORT:-55432}" PGUSER=postgres
REDIS_PORT="${REDIS_PORT:-56379}"

psql -qc "create role datacc superuser login" -c "create role app login" -c "create database perf" -c "create database many"
for i in 1 2 3 4 5 6 7 8 9 10; do psql -qc "create database side$i"; done
pgbench -i -s 50 -q perf >/dev/null 2>&1 & jobs=($!)
psql -q perf -c "create table big10 as select g::bigint id, md5(g::text) name, (g::bigint*7919)%1000003 amount, timestamptz '2025-01-01'+g*interval '1 second' created_at, repeat('x',40) note from generate_series(1,10000000) g; alter table big10 add primary key(id)" & jobs+=($!)
psql -q perf -c "create table big1 as select g::bigint id, md5(g::text) name, (g::bigint*7919)%1000003 amount, timestamptz '2025-01-01'+g*interval '1 second' created_at, repeat('x',40) note from generate_series(1,1000000) g; alter table big1 add primary key(id)" & jobs+=($!)
for job in "${jobs[@]}"; do wait "$job"; done
psql -q perf <<'S'
create table wide(id int primary key, body text);
insert into wide select g, repeat(md5(g::text),3200) from generate_series(1,10000) g;
create table docs(id int primary key, doc jsonb);
insert into docs select g,(select jsonb_object_agg('k'||i, md5((g*i)::text)) from generate_series(1,200) i) from generate_series(1,10000) g;
create table edit(id int primary key, val text, n int default 0);
create table pagemove(id int primary key, n int default 0, pad text default repeat('y',100));
insert into pagemove select g from generate_series(1,20000) g;
do $$ declare s text; begin
 select 'create table cols200(id int primary key,'||string_agg('c'||i||' text default ''value '||i||'''',',')||')' into s from generate_series(1,199) i; execute s; end $$;
insert into cols200(id) select g from generate_series(1,10000) g;
create table cmpa as select id, name, amount, note from big1 where id <= 200000;
alter table cmpa add primary key(id);
create table cmpb as select id, name, case when id%100=0 then amount+1 else amount end amount, note from big1 where id <= 200000;
alter table cmpb add primary key(id);
grant all on all tables in schema public to app;
vacuum analyze;
S
tables=$(mktemp)
trap 'rm -f "$tables"' EXIT
psql -At many -c "select format('create table t%s(id int primary key, a text not null, b int, c timestamptz default now(), d jsonb, e numeric(10,2));',g) from generate_series(1,5000) g" > "$tables"
# Not in one transaction: that would need more locks than PostgreSQL has room for.
psql -q many -f "$tables"
psql -q many -c "vacuum analyze"

for k in $(seq 0 9); do
  redis-cli -p "$REDIS_PORT" eval "for i=ARGV[1]*100000,ARGV[1]*100000+99999 do redis.call('SET','user:'..(i%1000)..':'..i,'v'..i) end return 1" 0 "$k" >/dev/null
done
redis-cli -p "$REDIS_PORT" eval "for i=1,20000 do redis.call('HSET','big:hash','f'..i,'v'..i) redis.call('ZADD','big:zset',i,'m'..i) end redis.call('SET','big:string',string.rep('a',100*1024*1024)) for i=1,20 do redis.call('SET','rare:'..i,'x') end return redis.call('DBSIZE')" 0
