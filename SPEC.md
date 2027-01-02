# `datacc` — Faz 1 (MVP) Mimari ve API Sözleşmesi (`SPEC.md`)

Bu doküman, `FROM scratch` tabanlı, tek binary çalışan, DataGrip benzeri IDE arayüzüne sahip hafif **PostgreSQL web istemcisi (Docker sidecar)** için tek ve bağlayıcı teknik sözleşmedir.

## 1. Kapsam

**Faz 1 (MVP) Dahil:**
- `ENV` ile otomatik veya bellek-içi manuel PostgreSQL bağlantısı.
- Veritabanı → şema → tablo/view → kolon/tip/primary key/indeks ağacı (`GET /api/schema`).
- Çoklu SQL konsolu, sorgu çalıştırma (`POST /api/query`), varsayılan `500` satır limiti, sorgu iptali (`POST /api/query/{queryId}/cancel`).
- Kayıpsız PostgreSQL tip dönüşümleri (`NULL` vs `""`, `JSONB`, `ARRAY`, `UUID`, `NUMERIC`, `TIMESTAMPTZ`, `BYTEA`, vb.).
- Subpath (`/explorer/<id>/`), ReverseProxy ve `iframe` uyumluluğu; cookie'siz `AUTH_TOKEN` doğrulaması; `?theme=dark|light` / `DEFAULT_THEME`.
- Multi-stage `Dockerfile` (`FROM scratch`, `< 20 MB`, hedef ~10–15 MB).

**Faz 2 Dahil:**
- `POST /api/query` yanıtında otomatik düzenlenebilirlik ve kaynak tablo meta verisi (`table`, kolon bazlı `editable`).
- Primary Key tabanlı atomik transaction ile görsel/inline CRUD: `POST /api/data/mutate` (`DELETE` → `UPDATE` → `INSERT`, `ROW_CONFLICT` koruması, `DEFAULT` değer desteği, SQL önizleme).
- Akışlı (streaming) CSV, JSON ve Excel dışa aktarma: `POST /api/export` (`csv` / `json` / `xlsx`, `100000` satıra kadar) + mevcut grid anlık indirme.

**Faz 3 (Redis) Dahil:**
- `ENV` (`REDIS_HOST` vb.) ile otomatik veya bellek-içi manuel Redis bağlantısı (`internal/redis`, sıfır harici Go bağımlılığı — saf Go RESP2 TCP/TLS istemcisi).
- `SCAN` tabanlı (asla `KEYS *` kullanmayan) `:` ayırıcılı hiyerarşik anahtar ağacı ve düz liste görünümü, pattern filtresi ve veritabanı (`db0..db15`) seçici.
- Veri tiplerine özel görüntüleme ve düzenleme: `STRING` (JSON otomatik tanıma + Format/Minify), `HASH`, `LIST`, `SET`, `ZSET` ve `STREAM` (salt-okunur); TTL ayarlama / `PERSIST`, yeniden adlandırma ve silme.
- Etkileşimli Redis CLI konsolu (`POST /api/redis/command`, komut geçmişi, `redis-cli` biçimli çıktı).
- Çoklu motor yan çubuk geçişi (**PostgreSQL** ↔ **Redis**) ve tek `< 20 MB` `FROM scratch` imaj.

**Faz 5 (Kafka) Dahil:**
- `ENV` (`KAFKA_BROKERS` vb.) ile otomatik veya bellek-içi manuel Kafka bağlantısı (`internal/kafka`, franz-go): TLS, mTLS, SASL PLAIN/SCRAM.
- Mesajlar, tüketici grupları, küme durumu ve izin verilirse değişiklikler. Okuma hiçbir gruba katılmaz, offset kaydetmez, topic oluşturmaz.
- Schema Registry: Avro (goavro), Protobuf (`internal/protoschema`) ve JSON Schema. Protobuf çözümü kendi kodumuzdur: hazır kütüphaneler imajı yaklaşık 7,5 MB büyütürdü.
- Hedef: datacc bir projenin bileşenlerine tek başına yeter, imaj `< 20 MB` kalır.

**Faz 6 (NATS) Dahil:**
- `ENV` (`NATS_HOST` vb.) ile otomatik veya bellek-içi manuel NATS bağlantısı (`internal/natsstudio`, nats.go): kullanıcı, token, `.creds`, TLS, mTLS, JetStream alanı.
- Stream, consumer, mesaj, KV, nesne, sunucu raporları, canlı örnek; önizleme ve onayla değişiklik, snapshot ve geri yükleme.

**Faz 7 (API istemcisi) Dahil:**
- Bağlantı gerektirmeyen hafif bir istek ekranı (`internal/httpclient`, `web/src/httpRequest.ts`, `httpStore.ts`): koleksiyon, ortam değişkenleri, geçmiş, curl ve Postman dosyası alıp verme. Betik çalıştırmaz.

**Kapsam Dışı:**
- Kullanıcı yönetimi veya kalıcı bağlantı kaydetme (diske hiçbir bağlantı bilgisi yazılmaz).

---

## 2. Klasör Yapısı

```text
datacc/
├── SPEC.md
├── Dockerfile
├── .dockerignore
├── .gitignore
├── go.mod
├── go.sum
├── cmd/
│   ├── app/                 # Kişinin kendi bilgisayarındaki datacc: tarayıcıda ya da kendi penceresinde (bkz. 5.13)
│   └── server/
│       └── main.go          # Giriş noktası, ENV okuma, HTTP sunucu, -healthcheck flag, SIGTERM/SIGINT zarif kapanış
├── internal/
│   ├── keep/                # cmd/app'in şifreli dosyası (AES-256-GCM, anahtarı işletim sisteminin parola kasasında)
│   ├── sshtunnel/           # SSH sunucusu üzerinden bağlanma: dört motorun bağlantıları buradan geçer (bkz. 5.2.1)
│   ├── db/                  # pgx/v5 havuz yönetimi, otomatik/manuel bağlantı, katalog ağacı, sorgu yürütme, tip dönüşümü, aktif sorgu kaydı ve iptali
│   └── api/                 # HTTP router, subpath uyumluluğu, X-Auth-Token middleware, API handler'ları, //go:embed all:dist ile SPA sunumu
│       └── dist/            # Gömülü frontend derleme çıktısı (Kapı 2 için minimal placeholder index.html; Kapı 3/4'te Vite çıktısı)
└── web/                     # TypeScript + React + Vite (base: './') + CodeMirror 6 + TanStack Table & Virtual + react-resizable-panels
```

> **Not (`go:embed`):** Go'da `//go:embed` üst dizine (`..`) çıkamadığı için `internal/api` paketi `//go:embed all:dist` yönergesiyle `internal/api/dist` dizinini gömer. `web/` derlemesi `web/dist` üretir; hem yerel `npm run build` betiği hem de `Dockerfile` bu çıktıyı `internal/api/dist` içine kopyalar.

Önceki yarım kalmış denemelerden kalan ve bu yapıyla çelişen klasörler (`api/`, `internal/config/`, `internal/postgres/`, `internal/redis/`, `internal/ui/`) Kapı 2'de tamamen kaldırılır.

---

## 3. Ortam Değişkenleri (`ENV`) ve Yaşam Döngüsü

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `PG_HOST` | `""` | Boş değilse login ekranı atlanır ve uygulama başlangıçta otomatik bağlanmayı dener (`autoConnected: true`). Başlangıçta PostgreSQL henüz hazır değilse süreç çökmez; havuzu hazır tutup ilk istekte bağlantıyı doğrular. |
| `PG_PORT` | `5432` | PostgreSQL port numarası (`1–65535`). |
| `PG_USER` | `postgres` | PostgreSQL kullanıcı adı. |
| `PG_PASSWORD` | `""` | PostgreSQL parolası. |
| `PG_DATABASE` | `postgres` | Başlangıç veritabanı adı. |
| `PG_SSLMODE` | `prefer` | `disable`, `allow`, `prefer`, `require`, `verify-ca`, `verify-full`. |
| `PG_STATEMENT_TIMEOUT` | `30` | Bir ifadenin en uzun süresi, saniye (`0`: sınırsız). |
| `PG_LOCK_TIMEOUT` | `5` | Bir ifadenin kilit bekleme süresi, saniye (`0`: sınırsız). |
| `PG_IDLE_TX_TIMEOUT` | `300` | Kullanılmayan açık transaction bu kadar saniye sonra geri alınır (`0`: 30 dakika). |
| `PG_MAX_CONNECTIONS` | `10` | Sunucuya açılan toplam bağlantı: tüm veritabanları ve konsollar (`3–100`). |
| `PG_MAX_QUERIES` | `3` | Aynı anda çalışan sorgu; fazlası sırada bekler. |
| `PG_READ_ONLY` | `false` | `true` ise bağlantı salt okunurdur. |
| `PG_GIVE_WAY` | `true` | Başkalarının işini yığan sorgu durdurulur, aktarım yavaşlatılır (bkz. 5.2 Sınırlar). |
| `PG_LIVE` | `false` | `true` ise canlı veritabanı modu (bkz. 5.2 Sınırlar). |
| `PORT` | `8080` | HTTP dinleme portu. `LISTEN_ADDR` tanımlıysa önceliklidir (varsayılan `:8080`). |
| `AUTH_TOKEN` | `""` | Boşsa kimlik doğrulama kapalıdır. Tanımlıysa `/api/health` ve statik UI dosyaları (`/`, `/assets/*`) hariç tüm `/api/*` uç noktaları doğrulama zorunlu tutar. |
| `ALLOWED_HOSTS` | `""` | `AUTH_TOKEN` yokken datacc'nin açılabileceği ek adlar, virgülle ayrılmış. |
| `DEFAULT_THEME` | `dark` | `dark` veya `light`. İstemcide `?theme=dark|light` URL query parametresi varsa `DEFAULT_THEME` değerini ezer. |
| `DEFAULT_ENGINE` | `""` | `postgres`, `redis`, `kafka` veya `nats`: birden çoğu bağlıyken arayüzün hangisiyle açılacağı. Boşsa ya da seçilen bağlı değilse bu sıradaki ilk bağlı olan açılır. `http`: API istemcisi. |
| `HTTP_CLIENT` | `true` | `false` ise API istemcisi kapalıdır: ekranda görünmez, `/api/http/*` 403 döner. |
| `REDIS_HOST` | `""` | Boş değilse uygulama başlangıçta Redis'e otomatik bağlanmayı dener (`redisAutoConnected: true`). |
| `REDIS_PORT` | `6379` | Redis port numarası (`1–65535`). |
| `REDIS_USERNAME` | `""` | Redis 6+ ACL kullanıcı adı (opsiyonel). |
| `REDIS_PASSWORD` | `""` | Redis parolası (opsiyonel). |
| `REDIS_DB` | `0` | Başlangıç Redis mantıksal veritabanı indeksi. |
| `REDIS_TLS` | `false` | `true` / `1` ise TLS bağlantısı kullanılır. |
| `REDIS_TLS_CA_FILE` | `""` | Sunucu sertifikasını imzalayan CA'nın PEM dosyası. Verilirse yalnızca ona güvenilir; boşsa sistemin CA'ları kullanılır. |
| `REDIS_TLS_CERT_FILE`, `REDIS_TLS_KEY_FILE` | `""` | İstemci sertifikası ve özel anahtarının PEM dosyaları (parolasız anahtar). |
| `REDIS_TLS_SERVER_NAME` | `""` | Sunucu sertifikasında beklenen ad, `REDIS_HOST`'tan farklıysa. |
| `KAFKA_BROKERS` | `""` | Boş değilse Kafka başlangıçta açılır. Virgülle ayrılmış `host:port`. |
| `KAFKA_TLS` | `false` | `true` ise TLS. `KAFKA_TLS_CA_FILE`, `KAFKA_TLS_CERT_FILE`, `KAFKA_TLS_KEY_FILE` PEM dosyalarıdır; `_FILE` olmadan değişken PEM metnini taşır. |
| `KAFKA_SASL_MECHANISM` | `""` | `PLAIN`, `SCRAM-SHA-256`, `SCRAM-SHA-512`; `KAFKA_SASL_USERNAME`, `KAFKA_SASL_PASSWORD` ile. |
| `KAFKA_REGISTRY_URL` | `""` | Schema Registry; gerekirse `KAFKA_REGISTRY_USERNAME`, `KAFKA_REGISTRY_PASSWORD`, `KAFKA_REGISTRY_CA_FILE`. |
| `KAFKA_MANAGE` | `false` | `true` ise değişikliklere izin verilir. |
| `KAFKA_OWN_BROKER` | `""` | `port=host:port`: kendini `localhost:port` diye tanıtan broker'a datacc'nin ulaştığı adres. |
| `NATS_HOST` | `""` | Boş değilse NATS başlangıçta açılır. `NATS_PORT` (`4222`), `NATS_DOMAIN` (JetStream alanı) ile. |
| `NATS_USER`, `NATS_PASSWORD` | `""` | Giriş. Yerine `NATS_TOKEN` ya da `NATS_CREDS_FILE` (`NATS_CREDS`: `.creds` içeriği). |
| `NATS_LOGINS` | `""` | Sırayla denenecek girişler, JSON: `[{"user","password"},{"token"},{"creds"},{}]`; `{}` girişsizdir. Yalnızca sunucunun reddettiği giriş sonrakine geçirir. |
| `NATS_TLS`, `NATS_TLS_FIRST` | `false` | TLS ve önce el sıkışma. PEM'ler Kafka'daki gibi: `NATS_TLS_CA`, `NATS_TLS_CERT`, `NATS_TLS_KEY` (`_FILE` ile dosya). `NATS_TLS_PINNED_CERT`: yalnızca bu sertifikaya, adı ne olursa olsun güvenilir. |
| `NATS_MANAGE` | `false` | `true` ise değişikliklere baştan izin verilir. |

### `AUTH_TOKEN` Kuralları (Cookie'siz)
- **`Set-Cookie` / `document.cookie` / `localStorage` / `sessionStorage` kesinlikle kullanılmaz.**
- Backend token'ı önce `X-Auth-Token` HTTP başlığından, yoksa API isteğindeki `?token=` query parametresinden okur ve `subtle.ConstantTimeCompare` ile doğrular.
- Başarısız veya eksik token durumunda `401 Unauthorized` ve standart JSON hata nesnesi (`error.code = "UNAUTHORIZED"`) döner.
- Frontend ilk yüklemede URL'deki `?token=<değer>` parametresini yalnızca **bellekte (in-memory JS state)** saklar, URL çubuğundan `token` parametresini `history.replaceState` ile temizler (diğer query parametrelerini ve trailing slash'i koruyarak) ve tüm `./api/...` isteklerine `X-Auth-Token` başlığını ekler.

### `AUTH_TOKEN` yokken (`internal/api/origin.go`)
- `/api/health` dışındaki her istekte `Host` (ve varsa `X-Forwarded-Host`) bir IP adresi, `localhost`, noktasız bir ad, `.localhost` ya da `.internal` altında bir ad veya `ALLOWED_HOSTS`'ta olmalıdır; değilse `403 FORBIDDEN`.
- `/api/*` yalnızca datacc'nin kendi sayfasına yanıt verir: `Sec-Fetch-Site` `same-origin` ya da `none` olmalı, yoksa `Origin` adresle aynı olmalıdır. İkisi de yoksa (curl) istek kabul edilir.
- Sayfalar `Content-Security-Policy: frame-ancestors 'self'` ve `ALLOWED_HOSTS` ile gönderilir.
- `useCurrentPassword` / `useCurrentTls` yalnızca aynı sunucu, port ve kullanıcı için daha önce girilmiş değeri kullanır.

### `SIGTERM` / `SIGINT` ve `-healthcheck`
- `cmd/server/main.go`, `-healthcheck` CLI bayrağını destekler: `http://127.0.0.1:<PORT>/api/health` adresine kısa timeout (2 sn) ile `GET` atar; `200 OK` alırsa `0`, aksi halde `1` koduyla çıkar (`FROM scratch` imajında `HEALTHCHECK` için).
- `SIGTERM` veya `SIGINT` sinyali alındığında:
  1. Aktif tüm çalışan sorgular iptal edilir (`CancelAll`).
  2. `http.Server.Shutdown` en fazla `5 saniye` timeout ile çağrılır.
  3. `pgxpool.Pool.Close()` ile tüm veritabanı bağlantıları kapatılır.
  4. Temiz kapanış logu yazılıp `0` çıkış koduyla çıkılır.

---

## 4. Sidecar, ReverseProxy & Iframe Kuralları

1. **Mutlak yol yasağı:**
   - Vite yapılandırmasında `base: './'` zorunludur. `index.html` içindeki tüm `<script>` ve `<link>` yolları `./assets/...` biçiminde olmalıdır.
   - Frontend içindeki tüm `fetch` istekleri göreceli `./api/...` olmalıdır (`/api/...` kullanımı yasaktır).
   - `window.location.pathname` kök (`/`) varsayan istemci yönlendiricisi (client-side router) kullanılmaz.
2. **Subpath-toleranslı Backend Router:**
   - Go HTTP katmanı hem kök dizinden (`/api/...`, `/assets/...`, `/`) hem de prefix kırpmayan bir Go ReverseProxy arkasından (`/explorer/<id>/api/...`, `/explorer/<id>/assets/...`, `/explorer/<id>/`) gelen istekleri karşılamalıdır.
   - Yol içinde `/api/` segmenti varsa ilk `/api/` konumundan itibaren normalize edilerek API router'ına yönlendirilir.
   - Yol içinde `/assets/` segmenti varsa gömülü `dist/assets/...` dosyası uygun `Content-Type` ve `Cache-Control: public, max-age=31536000, immutable` başlığıyla sunulur.
   - Uzantısı olmayan sayfa istekleri ve `/index.html` istekleri `http.FileServer`'ın `301` yönlendirmesi tetiklenmeden doğrudan `index.html` (`Content-Type: text/html; charset=utf-8`, `Cache-Control: no-cache`) olarak sunulur.
3. **Iframe başlıkları:**
   - `X-Frame-Options` başlığı **kesinlikle gönderilmez**.
   - `AUTH_TOKEN` varken gömülmeyi engelleyen `Content-Security-Policy` gönderilmez. Yokken yalnızca datacc'nin kendi adresi ve `ALLOWED_HOSTS` gömebilir.
4. **Iframe yerleşimi:**
   - Arayüz `100%` genişlik ve yükseklikte (`100vw` / `100vh`, `overflow: hidden`) tek çerçeveye oturmalıdır.

---

## 5. HTTP API Sözleşmesi

Tüm API yanıtları `Content-Type: application/json; charset=utf-8` döner.

### Standart Hata Şeması
```json
{
  "error": {
    "code": "SQL_ERROR | UNAUTHORIZED | NOT_CONNECTED | QUERY_CANCELLED | ROW_CONFLICT | TRANSACTION_LOST | BAD_REQUEST | SSH_ERROR | SSH_HOST_KEY | INTERNAL_ERROR",
    "message": "İnsan tarafından okunabilir hata mesajı",
    "sqlState": "42P01",
    "detail": "Opsiyonel PostgreSQL detail",
    "hint": "Opsiyonel PostgreSQL hint",
    "position": 15
  }
}
```
(`sqlState`, `detail`, `hint`, `position` alanları yoksa `omitempty` ile gizlenir.)

---

### 5.1 `GET /api/health`
- **Kimlik doğrulama:** Gerekmez.
- **Performans:** `< 5 ms`, veritabanı ping'i ile **bloklanmaz**; mevcut bağlantı bayrağını anlık olarak döner.
- **Yanıt (`200 OK`):**
```json
{
  "status": "ok",
  "dbConnected": true,
  "autoConnected": true,
  "redisConnected": true,
  "redisAutoConnected": true,
  "kafkaConnected": false,
  "kafkaAutoConnected": false,
  "natsConnected": false,
  "natsAutoConnected": false,
  "authRequired": false,
  "defaultTheme": "dark"
}
```

---

### 5.2 `GET /api/session` ve `POST /api/session/connect`
- **Kimlik doğrulama:** `AUTH_TOKEN` tanımlıysa zorunludur.
- **`GET /api/session` (`200 OK`):**
```json
{
  "connected": true,
  "autoConnected": true,
  "defaultTheme": "dark",
  "host": "postgres",
  "port": 5432,
  "database": "appdb",
  "user": "postgres",
  "sslMode": "disable",
  "serverVersion": "16.4",
  "limits": { "statementTimeoutSec": 30, "lockTimeoutSec": 5, "idleTxTimeoutSec": 300, "maxConnections": 10, "maxQueries": 3, "readOnly": false, "giveWay": true, "live": false }
}
```
  `PG_HOST` verilmişse `autoConnected: true` döner ve frontend login ekranını atlar.
  `DEFAULT_ENGINE` geçerli bir değerse yanıtta `"defaultEngine": "redis"` gibi yer alır, değilse alan hiç dönmez.
- **`POST /api/session/connect`:**
  `PG_HOST` ENV ile verilmediği senaryoda yalnızca bellekte geçici bağlantı açmak içindir (diske kaydedilmez).
  İstek gövdesi:
  ```json
  {
    "host": "127.0.0.1",
    "port": 5432,
    "user": "postgres",
    "password": "secret",
    "database": "postgres",
    "sslMode": "disable"
  }
  ```
  Başarılı yanıtta (`200 OK`) güncel `GET /api/session` şemasını döner. Bağlantı hatasında `400 Bad Request` ile standart hata şeması döner.
  İsteğe bağlı `limits` nesnesi sınırları bu bağlantı için değiştirir; verilmeyen alan ENV değerini alır.

#### Sınırlar (`limits`)
datacc, bağlandığı sunucuya yük olmamalıdır:
- Süre sınırları her bağlantıda `SET` ile kurulur. Sunucunun, veritabanının ya da rolün daha sıkı sınırı gevşetilmez. Kullanıcı kendi konsolunda `SET statement_timeout` ile değiştirebilir. Dışa ve içe aktarmanın ifade sınırı 10 dakikadır.
- `maxConnections` dolunca boş havuz bağlantısı, yoksa en uzun süredir kullanılmayan ve açık transaction'ı olmayan konsol bağlantısı kapatılır. Konsollar 2 bağlantıyı diğer işlere bırakır. 4 saniyede yer açılmazsa `503` ve `CONNECTION_LIMIT` döner.
- `maxQueries` kadar sorgu aynı anda çalışır, fazlası geliş sırasıyla bekler. Tek bir okuma ifadesi, yer yoksa ek bir **hızlı şeritte** 1 saniye denenir (önce en yeni gelen); yetmezse sıraya girer. Yalnızca `COMMIT` / `ROLLBACK` sıraya girmez.
- Aynı anda en çok 2 dışa ya da içe aktarma çalışır.
- Konsolda çalışan ifade yokken açık duran bir transaction, başkalarını `lockTimeoutSec` kadar bekletirse geri alınır; konsolun sonraki isteği nedenini söyleyen `TRANSACTION_LOST` alır.
- Sorgular paralel işçi kullanmaz (`max_parallel_workers_per_gather = 0`); kullanıcı konsolunda açabilir.
- `giveWay` (**yol verme**): datacc bir şey çalıştırdığı sürece başkalarının açık transaction'ları (`pg_locks`) 0,4 saniyede bir sayılır ve datacc başlamadan önceki durumla (en çok 30 saniyelik) karşılaştırılır. Sayıları art arda iki kez en az iki katına ve 6 fazlasına çıkarsa, ya da zaten dolu bir sunucuda (en az 8 açık transaction) hızları en az %12 düşerse sunucu yoğun sayılır. O anda 0,7 saniyeden uzun süredir çalışan sorgular durdurulur: `503`, `SERVER_BUSY`; aynı SQL 30 saniye boyunca yeniden çalıştırılmaz. Zaten dolu bir sunucuda sorgular aynı anda değil, birbirinden en az 1,2 saniye arayla başlar; önceki bitince sıradaki hemen başlar. Son yoğun ölçümden sonraki 10 saniye boyunca her sorgudan sonra o sorgunun süresinin 4 katı (en çok 5 saniye) ara verilir ve aynı anda tek sorgu çalışır. Dışa ve içe aktarma da aynı kurala uyar (durdurulan içe aktarma hiçbir satır yazmaz). Yavaşlatmak daha kötüdür: uzun süren transaction sunucunun temizliğini engeller.
- `readOnly`: her bağlantıda `default_transaction_read_only = on`; sonuçlar düzenlenemez, yazan ifade `25006` hatası alır. Kazaya karşıdır, yetki sınırı değildir: kullanıcı konsolunda açıkça kapatabilir.
- `live` (**canlı veritabanı modu**): verilmeyen alanların varsayılanı sıkılaşır (10 sn, 2 sn, 60 sn, 5 bağlantı, 1 sorgu, salt okunur). Arayüz üst çubukta `LIVE` gösterir; satır saymadan, tüm tabloyu okuyan ya da tabloyu kilitleyen ifadeden önce onay ister.

---

### 5.2.1 SSH tüneli
PostgreSQL, Redis, Kafka ve NATS'in `session/connect` ve `session/test` istekleri şu alanları da alır; `sshHost` boşsa tünel yoktur:
- `sshHost`, `sshPort` (varsayılan 22), `sshUser`, `sshAuth` (`password` ya da `key`), `sshPassword` veya `sshKey` (OpenSSH/PEM metni) ile `sshPassphrase`.
- `useCurrentSsh`: eksik gizli değerleri, aynı SSH sunucusuna aynı kullanıcıyla açılmış önceki bağlantıdan alır.
- `sshHostKey`: kullanıcının az önce onayladığı sunucu anahtarı.

Kurallar:
- **Sunucunun kimliği:** Tanınmayan ya da anahtarı değişen sunucuya giriş bilgisi gönderilmez. Yanıt `400 SSH_HOST_KEY` ve `hostKey: { "host": "bastion:22", "key": "ssh-ed25519 SHA256:…", "before": "…" }` olur (`before` yalnız anahtar değiştiyse). Arayüz sorar, onay gelirse isteği `sshHostKey` ile yeniden gönderir. Onaylanan anahtarlar bellekte, `cmd/app`'te şifreli dosyada durur.
- **SSH hataları** `400 SSH_ERROR` ile, arkadaki sunucunun hatalarından ayrı döner.
- **Adresler SSH sunucusunda çözülür.** Kafka broker'larının bildirdiği adreslere ve Schema Registry'ye de aynı tünelden gidilir.
- **Aynı adres, tünelin arkasında başka bir sunucudur:** hatırlanan parolalar tünelle birlikte eşleşir.
- Oturum yanıtları yalnız `sshHost`, `sshPort`, `sshUser`, `sshAuth` döner; gizli değer dönmez.
- Bir SSH bağlantısını aynı ayarlı bütün bağlantılar paylaşır. Son kullanan kapandıktan bir dakika sonra biter, koparsa ilk istekte yeniden açılır.
- Bilgisayarda yeni bir port açılmaz. Ortam değişkeni, ara sunucu zinciri (ProxyJump), SSH agent ve `known_hosts` desteği yoktur.

---

### 5.3 `GET /api/schema`
- **Kimlik doğrulama:** `AUTH_TOKEN` tanımlıysa zorunludur.
- **Query parametreleri:** `includeSystem=true|false` (varsayılan `false`), `database` (varsayılan: bağlı veritabanı).
- **Davranış:**
  - N+1 sorgu yapmadan `pg_catalog` üzerinden toplu sorgularla **veritabanı → şema → tablo → kolon/tip/primaryKey/indeks** ağacını oluşturur.
  - `pg_toast*` ve `pg_temp*` şemaları her zaman hariç tutulur.
  - `includeSystem=false` iken `pg_catalog` ve `information_schema` gizlenir; `includeSystem=true` iken `isSystem: true` olarak dahil edilir.
  - Sistem dışı şemalar önce gelir; `public` şeması mevcutsa ilk sıradadır.
  - `kind` alanı: `"table" | "view" | "matview" | "foreign_table"` (`r`/`p` → `table`, `v` → `view`, `m` → `matview`, `f` → `foreign_table`).
  - Bir bağlantının özel kilit (`ACCESS EXCLUSIVE`) tuttuğu ya da beklediği tablo ağacı bekletmez: `locked: true` ile gelir, kolon varsayılanları `null`, indeks tanımları `""` olur (bunları okumak kilidi bekler).
  - Boş diziler `null` yerine `[]` olarak serileştirilir (`schemas`, `tables`, `primaryKey`, `columns`, `indexes`).
  - `databases`: sunucunun şablon olmayan tüm veritabanları; `connectable: false`, kullanıcının bağlanamadığı veritabanıdır.
  - **Diğer veritabanları:** `GET /api/schema`, `GET /api/table/ddl` (`?database=`) ile `POST /api/query`, `/api/data/mutate`, `/api/export` (gövdede `"database"`) aynı sunucudaki başka bir veritabanında çalışabilir. Her veritabanı ilk kullanımda mevcut kimlik bilgileriyle kendi havuzunu açar; yeni bağlantıda hepsi kapanır. Alan boşsa bağlı veritabanı kullanılır.
- **Yanıt (`200 OK`):**
```json
{
  "database": "appdb",
  "serverVersion": "16.4",
  "totalDatabases": 2,
  "databases": [
    { "name": "appdb", "connectable": true },
    { "name": "orders", "connectable": true }
  ],
  "schemas": [
    {
      "name": "public",
      "isSystem": false,
      "tables": [
        {
          "name": "users",
          "kind": "table",
          "estimatedRows": 120,
          "primaryKey": ["id"],
          "columns": [
            {
              "name": "id",
              "type": "uuid",
              "nullable": false,
              "default": "gen_random_uuid()",
              "isPrimaryKey": true
            }
          ],
          "indexes": [
            {
              "name": "users_pkey",
              "primary": true,
              "unique": true,
              "method": "btree",
              "columns": ["id"],
              "definition": "CREATE UNIQUE INDEX users_pkey ON public.users USING btree (id)"
            }
          ]
        }
      ]
    }
  ]
}
```
  - Şemada `routines` (`oid`, `name`, `kind`: `function|procedure|aggregate`, `arguments`, `returns`) ve `types` (`name`, `kind`: `enum|domain|range|composite`, `definition`), tabloda `triggers` (`name`, `enabled`, `definition`) bulunur; boşsa alan yazılmaz. Fonksiyonun kaynağı ağaçta gelmez, açılınca `pg_get_functiondef(oid)` ile okunur. Yabancı anahtarların kendi trigger'ları ve aralık tiplerinin kurucu fonksiyonları listelenmez.

  (`estimatedRows` istatistik yoksa (`reltuples < 0`) `null`; `default` yoksa `null`.)

---

### 5.4 `POST /api/query`
- **Kimlik doğrulama:** `AUTH_TOKEN` tanımlıysa zorunludur.
- **İstek gövdesi:**
```json
{
  "sql": "SELECT NULL, '', NOW(), '{\"a\":1}'::jsonb",
  "queryId": "550e8400-e29b-41d4-a716-446655440000",
  "limit": 500
}
```
  - `sql`: Boş veya sadece whitespace ise `400 Bad Request` (`BAD_REQUEST`).
  - `queryId`: İstemci tarafından üretilen benzersiz kimlik; boşsa sunucu UUIDv4 üretir.
  - `limit`: Belirtilmezse veya `<= 0` ise varsayılan **`500`**; üst sınır **`10000`**.
  - **Satır limiti kuralı:** Kullanıcı SQL metnine string birleştirme ile `LIMIT` **eklenmez** (noktalı virgül, mevcut `LIMIT`, `CTE`, `EXPLAIN`, DDL/DML ifadelerini bozmamak için). Satır sınırı `pgx.Rows` okunurken uygulanır: en fazla `limit` satır toplanır, ardından `limit + 1`. satırın var olup olmadığı kontrol edilerek `truncated: true|false` belirlenir.
  - `offset`: Her sonucun başından atlanacak satır sayısı (varsayılan `0`). Konsol sonuçlarının sayfaları için: SQL metni değişmez, atlanan satırlar okunurken geçilir.
  - **Sınırda durma:** Sınıra ulaşınca kalan satırlar okunmaz: 5 ms içinde bitmeyen ifadeye iptal isteği gönderilir. Bu yalnızca tek bir okuma ifadesi için ve transaction henüz bir şey yazmamışsa yapılır (`backend_xid IS NULL`); açık transaction bir `SAVEPOINT` ile korunur. Diğer durumlarda kalan satırlar okunup atılır.
  - **Boyut sınırı:** Bir çalıştırmanın satırları bellekte en çok yaklaşık 32 MB tutar. Aşılınca satırlar kesilir: `truncated: true`, `sizeCapped: true` ve `notices` içinde bir açıklama.
  - **Sorgu yürütme modu:** Basit/esnek çoklu ifade ve tip güvenliği için `pgx.QueryExecModeSimpleProtocol` (veya metin formatında `RawValues()` güvenle alınabilen mod) tercih edilebilir; ancak `pgx.FieldDescription` üzerinden `DataTypeOID` ve `RawValues()` ile Bölüm 6'daki tip dönüşüm kurallarının %100 kayıpsız uygulanması zorunludur.
- **Yanıt (`200 OK`):**
```json
{
  "queryId": "550e8400-e29b-41d4-a716-446655440000",
  "columns": [
    { "name": "?column?", "dataType": "text", "typeOid": 25, "editable": false },
    { "name": "?column?", "dataType": "text", "typeOid": 25, "editable": false },
    { "name": "now", "dataType": "timestamptz", "typeOid": 1184, "editable": false },
    { "name": "jsonb", "dataType": "jsonb", "typeOid": 3802, "editable": false }
  ],
  "table": null,
  "rows": [
    [null, "", "2026-12-19T01:55:12.345678+03:00", {"a": 1}]
  ],
  "rowCount": 1,
  "truncated": false,
  "limit": 500,
  "commandTag": "SELECT 1",
  "affectedRows": null,
  "durationMs": 1.84,
  "notices": []
}
```
  - Sırada beklemişse `queuedMs` bekleme süresidir; `durationMs` onu içermez.
  - **JOIN sonuçları (`tables` & `columns[].source`):** Kolonlar birden çok tablodan geliyorsa `table` `null`, `tables` ise bu tabloların (en fazla 10) meta verisidir. `columns[].source` = `{"table": <tables içindeki sıra>, "column": <gerçek kolon adı>}`; takma adlı kolonda da gerçek adı verir, ifadelerde yoktur. Her tablo kendi PK'sı sonuçta varsa düzenlenebilir. Aynı tabloyu iki kez okuyan sorgu (self-join) salt okunurdur, çünkü PostgreSQL değerin hangi satırdan geldiğini bildirmez.
  - **Faz 2 Düzenlenebilirlik Meta Verisi (`table` & `columns[].editable`):**
    PostgreSQL `RowDescription` (`FieldDescription.TableOID` ve `TableAttributeNumber`) kullanılarak sonucun tek bir temel tabloya (`relkind IN ('r', 'p')`) ait olup olmadığı otomatik tespit edilir:
    ```json
    "table": {
      "schema": "public",
      "name": "users",
      "editable": true,
      "readOnlyReason": null,
      "primaryKey": ["id"],
      "columns": [
        {
          "name": "id",
          "type": "uuid",
          "nullable": false,
          "hasDefault": true,
          "default": "gen_random_uuid()",
          "isPrimaryKey": true
        }
      ],
      "foreignKeys": [
        { "name": "users_org_fkey", "columns": ["org_id"], "schema": "public", "table": "orgs", "otherColumns": ["id"] }
      ],
      "referencedBy": [
        { "name": "orders_user_fkey", "columns": ["id"], "schema": "public", "table": "orders", "otherColumns": ["user_id"] }
      ]
    }
    ```
    - `foreignKeys` tablonun yabancı anahtarları, `referencedBy` ona işaret eden tablolardır. `columns` bu tablonun, `otherColumns` öbür tablonun kolonlarıdır ve sıraları eşleşir. PostgreSQL'in her bölüm (partition) için tuttuğu kopyalar listelenmez.
    - Birden fazla farklı `TableOID` (JOIN) varsa veya hiç `TableOID != 0` kolon yoksa: `table: null`, tüm kolonlar `editable: false`.
    - Tek `TableOID` bir `view`, `matview` veya `foreign_table` ise: `editable: false`, `readOnlyReason: "Views and foreign tables are read-only"`.
    - Tek temel tablo fakat Primary Key tanımlı değilse: `editable: false`, `readOnlyReason: "Table has no primary key"`.
    - Tek temel tablo ve Primary Key var fakat sonuç kolonları tüm PK kolonlarını içermiyorsa (veya aynı PK/kolon birden fazla kez seçilmişse): `editable: false`, `readOnlyReason: "Query result must include all primary key columns"`.
    - Tüm koşullar sağlanıyorsa: `editable: true`, `readOnlyReason: null`; `fd.TableOID == targetTableOID && fd.TableAttributeNumber > 0` olan kolonlarda `editable: true`, hesaplanmış ifadelerde `editable: false`.
  - `columns`, `rows`, `notices` boş olsa bile `[]` olarak döner.
  - DDL veya `RETURNING` içermeyen DML ifadelerinde `columns: []`, `rows: []`, `rowCount: 0`, `affectedRows: <int64>` (örn. `INSERT 0 3` → `3`) döner.
  - `SELECT` / `RETURNING` gibi satır üreten sorgularda `affectedRows: null` döner.
  - PostgreSQL SQL hatasında HTTP `400 Bad Request` ve `error.code = "SQL_ERROR"` (`sqlState`, `detail`, `hint`, `position` dolu) döner.
  - İptal edilen sorgularda HTTP `499` ve `error.code = "QUERY_CANCELLED"` döner.

---

#### Konsol bağlantısı (`consoleId`)
- `POST /api/query`, `/api/data/mutate` ve `/api/export` gövdesinde isteğe bağlı `consoleId` alanı alır. Her konsolun **kendi PostgreSQL bağlantısı** vardır: açık transaction, `SET` değerleri ve geçici tablolar çalıştırmalar arasında korunur, başka sekmelere sızmaz.
- `consoleId` yoksa istek havuzdaki bir bağlantıda çalışır; bağlantı bırakılırken `RESET ALL`, `RESET SESSION AUTHORIZATION` ve `DISCARD TEMP` ile sıfırlanır.
- Yanıt ve hata nesnesi (`error.txStatus`) konsolun son durumunu taşır: `txStatus: "idle" | "active" | "failed"`.
- `inTransaction: true`, istemcinin açık bir transaction olduğunu varsaydığını bildirir. Transaction bağlantısıyla birlikte kapanmışsa ifade çalıştırılmaz, `409` ve `TRANSACTION_LOST` döner.
- Konsolun açık transaction'ı içindeki `/api/data/mutate` bir `SAVEPOINT` kullanır; `COMMIT` kullanıcıya aittir.
- Kullanılmayan konsol bağlantısı `10` dakika, transaction açıksa `idleTxTimeoutSec` sonra kapatılır (`ROLLBACK`).
- `POST /api/console/{consoleId}/close` bağlantıyı kapatır (`204`); sekme kapanırken çağrılır.
- Birden çok ifade gönderildiğinde herhangi birinin hatası isteğin hatasıdır.
- `manualTx: true` (sorgu ve `mutate`), açık transaction yoksa önce `BEGIN` çalıştırır; ifade zaten `BEGIN`, `COMMIT`, `ROLLBACK` gibi bir komutla başlıyorsa çalıştırmaz.

#### Birden çok sonuç (`moreResults`)
- Yanıtın üst düzey alanları ilk ifadenin sonucudur. Sonraki ifadelerinki sırayla `moreResults` dizisindedir; her biri `columns`, `table`, `rows`, `rowCount`, `truncated`, `commandTag` ve `affectedRows` alanlarını taşır. `limit` her sonuca ayrı uygulanır.
- En fazla `100` sonuç döner; fazlası çalıştırılır, sayısı `notices` içinde bildirilir.

#### `/api/workspace?window={id}`
- Açık sekmelerin (SQL metni, filtreler, bağlı olduğu veritabanı) yalnızca **sunucu belleğinde** tutulan JSON kopyasıdır; her pencerenin kendi kopyası vardır (en çok 20). Diske ya da tarayıcı deposuna yazılmaz, sunucu yeniden başlayınca silinir. Sonuçlar ve bağlantı bilgileri içinde yoktur.
- `POST`: `{"window": "<id>", "workspace": {...} | null}`. Yenilenen pencere kendi sekmelerini, yeni pencere en son kapatılan pencereninkileri alır; kapatılan yoksa `null`. Hâlâ açık bir pencerenin kimliğiyle gelen (kopyalanmış tarayıcı sekmesi) yeni kimlikle bir kopya alır. İstemci kimliği `window.name` içinde tutar.
- `PUT` kaydeder, `DELETE` pencerenin kapandığını bildirir; ikisi de `204` döner.

---

- **Sayfalama sırası:** Arayüz tablo sayfalarını, kullanıcının `ORDER BY` metninin sonuna birincil anahtarı ekleyerek okur; sırasız sayfalarda satır atlanıp tekrarlanabilir. Birincil anahtarı olmayan tabloda bu garanti yoktur.

### 5.5 `POST /api/query/{queryId}/cancel`
- **Kimlik doğrulama:** `AUTH_TOKEN` tanımlıysa zorunludur.
- **Davranış:**
  1. Aktif sorgu kaydından `queryId` aranır.
  2. Bulunursa önce `pgConn.CancelRequest` gönderilir; başarısız olursa havuz üzerinden `SELECT pg_cancel_backend($1)` çağrılır.
  3. Ardından ilgili sorgunun `context.CancelFunc`'ı çağrılır.
- **Yanıt (`200 OK`):**
```json
{
  "queryId": "550e8400-e29b-41d4-a716-446655440000",
  "cancelled": true
}
```
  Sorgu zaten tamamlanmış veya bulunamamışsa hata fırlatmak yerine `200 OK` ve `{"queryId": "...", "cancelled": false}` döner.

  Sırada bekleyen sorgu da iptal edilir ve hiç çalışmaz.

#### `GET /api/query/{queryId}`
- `{"state": "queued", "position": 2}`, `{"state": "running"}` veya `{"state": "unknown"}`. Arayüz, bekleyen sorgunun yerini bununla gösterir.

---

### 5.5.1 `GET /api/activity`, `POST /api/activity/stop` ve `GET /api/sizes` (PostgreSQL sunucusu)
- `GET /api/activity` — Bütün sunucunun bağlantıları (soran bağlantı hariç): `user`, `hidden`, `connections`, `maxConnections`, `prepared` ve `backends` (`pid`, `started`, `queryStarted`, `user`, `database`, `app`, `client`, `kind`, `state`, `waitType`, `wait`, `query`, `queryCut`, `hidden`, `queryMs`, `txMs`, `stateMs`, `blockedBy`, `lockMode`, `lockOn`, `lockRow`, `mayStop`). `started` ve `queryStarted` mikrosaniyedir. `blockedBy` içinde `0`, iki aşamalı (prepared) bir transaction'dır. Sıradan bir kullanıcı başkalarının yalnızca varlığını görür (`hidden: true`); kimin kimi beklettiğini `pg_locks`'tan yine görür. `lockOn` yalnızca bağlı olunan veritabanındaki tablolar için doludur. En az PostgreSQL 10.
- `POST /api/activity/stop` — `{ "pid": 217, "started": 1798490316289622, "queryStarted": 1798490316291847, "how": "cancel" }`. `cancel` sorguyu durdurur, `terminate` bağlantıyı kapatır. `started` (`cancel` için `queryStarted` da) gösterilenle aynı değilse hiçbir şey durdurulmaz ve `{"stopped": false}` döner: aynı `pid`'i alan yeni bir bağlantı ya da sıradaki sorgu etkilenmez. Yetki yoksa `400 SQL_ERROR` (`42501`).
- `GET /api/sizes?database=shop` — Bir veritabanının `tables` ve `indexes` boyutları ile kullanım sayıları; `countedSince` sayımın ne zaman sıfırlandığıdır (`null`: hiç), `replica` sunucunun kopya olduğudur. Index'te `needed` (`primary`, `unique`, `constraint`, `replica`, `partition`), hiçbir sorgu okumasa da neden gerektiğini söyler. **Kilit koruması:** boyut fonksiyonları tabloda kilit bekler. Birinin `ACCESS EXCLUSIVE` kilitlediği ya da kilitlemek için beklediği tabloya dokunulmaz; boyutu son sayılan sayfalardan hesaplanır (`estimated: true`).
- Arayüz etkinliği yalnızca ekran açık ve görünürken okur: 2 saniyede bir, sunucu yavaş cevap veriyorsa okuma süresinin 10 katı arayla. Durdurma düğmeleri ikinci bir tıklama ister. `Drop…` yalnızca `DROP INDEX CONCURRENTLY` betiğini konsola yazar.

---

### 5.6 `POST /api/data/mutate` (Faz 2 — Atomik Transaction ile Toplu CRUD)
- **Kimlik doğrulama:** `AUTH_TOKEN` tanımlıysa zorunludur (`X-Auth-Token` veya `?token=`). Subpath (`/explorer/<id>/api/data/mutate`) desteklidir.
- **İstek gövdesi:**
```json
{
  "schema": "public",
  "table": "users",
  "inserts": [
    {
      "values": {
        "email": "new@example.com",
        "nickname": "",
        "balance": "42.50"
      }
    }
  ],
  "updates": [
    {
      "pk": { "id": "ce3d1746-04dd-4078-8fcb-5acf6e7cb03c" },
      "changes": {
        "nickname": null,
        "balance": "150.000000"
      },
      "defaults": ["created_at"]
    }
  ],
  "deletes": [
    {
      "pk": { "id": "b8e2b956-e184-49d7-ac32-5777ea06dd74" }
    }
  ]
}
```
- **Güvenlik ve İşlem Kuralları:**
  0. `updates[].defaults` isteğe bağlıdır: adı geçen kolonlar `DEFAULT` değerine alınır.
  1. JSON gövdesi `json.Decoder` + `UseNumber()` ile okunur (64-bit tam sayı ve ondalık hassasiyet kaybı yaşanmaz).
  2. Tüm işlemler tek PostgreSQL transaction'ı (`BEGIN ... COMMIT`) içinde çalışır; herhangi bir hata olursa `ROLLBACK` yapılır.
  3. Hedef `(schema, table)` `pg_catalog` üzerinden doğrulanır (`relkind IN ('r', 'p')`), gerçek Primary Key listesi ve kolon `pg_type` bilgileri (`typcategory`, `typname`, `typdelim`) okunur. Tüm tanımlayıcılar çift tırnak (`"..."`) ile kaçırılır; tüm değerler **parametreli (`$1, $2, ...`)** gönderilir (**SQL injection sıfır**).
  4. `updates` ve `deletes` için tabloda Primary Key tanımlı olması ve `pk` nesnesinin tablonun **tüm** PK kolonlarını (tekli veya bileşik) eksiksiz içermesi zorunludur; aksi halde `400 BAD_REQUEST`.
  5. Yürütme sırası: **`deletes` → `updates` → `inserts`** (benzersiz indeks çakışmalarını önlemek için).
  6. Her tekil `DELETE` ve `UPDATE` ifadesinde `RowsAffected()` kontrol edilir:
     - `0` ise HTTP `409 Conflict` (`error.code = "ROW_CONFLICT"`, `"target row no longer matches primary key"`) döner ve transaction `ROLLBACK` edilir.
     - `> 1` ise güvenlik hatası verilip `ROLLBACK` edilir.
  7. `inserts` içinde `values` nesnesinde yer almayan kolonlar `INSERT` kolon listesine eklenmez (`DEFAULT` değerler korunur). `values` boşsa (`{}`) `INSERT INTO "schema"."table" DEFAULT VALUES` çalıştırılır.
  8. `also`: başka tabloların değişiklikleri (`[{schema, table, inserts, updates, deletes}]`), aynı transaction içinde ana tablodan sonra uygulanır; biri başarısız olursa hiçbiri kalmaz. Yanıttaki sayılar toplamdır.
  9. Değer serileştirme kuralları:
     - JSON `null` → SQL `NULL` (`nil` parametre).
     - JSON `""` → boş string `""` (`NULL` ile kesinlikle karışmaz).
     - `json.Number` / `bool` / `string` → metin temsili.
     - Hedef kolon `json` veya `jsonb` ise: JSON nesne/dizi/değer ham JSON metni olarak gönderilir (`null` → SQL `NULL`).
     - Hedef kolon PostgreSQL `ARRAY` (`typcategory == 'A'`) ise: JSON dizisi kanonik kaçışlı PostgreSQL dizi literaline (`{"a","",NULL}`) dönüştürülür; doğrudan `{...}` string verildiyse olduğu gibi iletilir.
- **Yanıt (`200 OK`):**
```json
{
  "inserted": 1,
  "updated": 1,
  "deleted": 1,
  "durationMs": 2.14
}
```

---

### 5.7 `POST /api/export` (Faz 2 — Akışlı CSV & JSON Dışa Aktarma)
- **Kimlik doğrulama:** `AUTH_TOKEN` tanımlıysa zorunludur (`X-Auth-Token` veya `?token=`). Subpath (`/explorer/<id>/api/export`) desteklidir.
- **İstek gövdesi:**
```json
{
  "sql": "SELECT * FROM \"public\".\"big_items\"",
  "format": "csv",
  "limit": 50000,
  "filename": "big_items"
}
```
  - `format`: `"csv"`, `"json"` veya `"xlsx"` (aksi halde `400 BAD_REQUEST`).
  - `limit`: Belirtilmezse veya `<= 0` ise varsayılan `50000`, üst sınır `100000`.
  - `filename`: İsteğe bağlı dosya adı kökü (güvenli karakterlere temizlenir, `.csv`, `.json` veya `.xlsx` uzantısı eklenir).
- **Davranış:**
  - Sorgu hatası varsa yanıt başlığı yazılmadan önce standart JSON hata şeması (`400 SQL_ERROR`, vb.) döner.
  - Sorgu başarılıysa satırlar bellekte biriktirilmeden doğrudan `http.ResponseWriter` üzerine akıtılır:
    - **`csv`:** `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="<name>.csv"`. İlk satır başlıklar (RFC 4180 `encoding/csv`). SQL `NULL` → boş alan, `''` → tırnaklı boş alan (`""`; içe aktarma ikisini ayırır), `JSON`/`JSONB`/`ARRAY` → kompakt JSON metni, diğer tipler kayıpsız string.
    - **`json`:** `Content-Type: application/json; charset=utf-8`, `Content-Disposition: attachment; filename="<name>.json"`. Her satır `{ "<colName>": <losslessValue>, ... }` nesnesi olarak JSON dizisi şeklinde yazılır (tekrarlı kolon adları `col`, `col_2` olarak tekilleştirilir; `NULL` → `null`, `""` → `""`, `JSONB` → yapısal JSON, `ARRAY` → yapısal dizi, `NUMERIC` → tam string).
    - **`xlsx`:** Tek sayfalı Excel dosyası (`internal/xlsx`), ilk satır sabit başlık. Sayılar, `date`, `timestamp` ve `bool` kendi türünde yazılır; 15 basamaktan uzun sayılar ve saat dilimli zamanlar metindir, çünkü Excel onları değiştirir. `NULL` → boş hücre. 32.767 karakterden uzun metin kesilir ve sonuçta `cutCells` ile sayılır.

---

- **Sonuç:** Durum kodu satırlardan önce gider. Bu yüzden dışa aktarma yarıda kalırsa bağlantı kesilir (gövde eksik biter) ve istemci dosyayı kaydetmez. İsteğe bağlı `queryId` ile `GET /api/query/{queryId}` sonucu verir: `{"state": "done", "export": {"rows": 100000, "truncated": true}}`; hata varsa `export.error`. `truncated`, sınırdan fazla satır olduğunu söyler ve arayüz bunu bildirir. Son 100 dışa aktarma hatırlanır.
- `queryId` ile iptal edilebilir. İstemci 30 saniye hiç veri almazsa dışa aktarma bırakılır. Yeni bağlantı ve kapanış süren dışa aktarmaları iptal eder, beklemez.

### 5.7.1 `POST /api/import`
- **İstek gövdesi:** İlk satır (en çok 1 MB) JSON'dur, satırlar onun ardından gelir ve bellekte biriktirilmeden `COPY ... FROM STDIN (FORMAT csv)` ile yazılır (en çok 1 GB). Tırnaksız boş alan `NULL`, tırnaklı boş alan boş metindir.
```
{"database":"","schema":"public","table":"orders","columns":["id","note"],"createSql":""}
1,"a, b"
2,
```
  - `createSql` doluysa tablo aynı transaction içinde önce oluşturulur. Hata olursa hiçbir satır ve yeni tablo kalmaz; hatanın `detail` alanı satırı ve kolonu söyler.
- **Yanıt (`200 OK`):** `{ "rows": 2, "durationMs": 3.1 }`

### 5.7.2 `POST /api/xlsx`
- Tabloda görünen satırlardan (kaydedilmemiş değişiklikleriyle) Excel dosyası yapar: `{ "columns": [{ "name": "id", "type": "int4" }], "rows": [[1], [null]] }` (en çok 128 MB). Yanıt dosyadır; kesilen metin sayısı `X-Cut-Cells` başlığındadır.

### 5.8 Faz 3 — Redis API Uç Noktaları (`/api/redis/*`)
Tüm `/api/redis/*` uç noktaları `AUTH_TOKEN` doğrulaması ve subpath (`/explorer/<id>/api/redis/...`) kurallarına tabidir.
- `GET /api/redis/session` — Mevcut Redis bağlantı durumu, sürüm, `dbSize`, `usedMemoryHuman`, `databases`.
- `POST /api/redis/session/connect` — Bellek-içi Redis bağlantısı (`host`, `port`, `username`, `password`, `db`, `tls`; TLS için PEM metni olarak `tlsCa`, `tlsCert`, `tlsKey` ve `tlsServerName`). `useCurrentPassword` / `useCurrentTls`, eksik gizli değerleri aynı sunucu ve kullanıcıyla kurulmuş önceki bağlantıdan alır; öyle bir bağlantı yoksa eklemez. Oturum yanıtı sertifikaları göstermez, yalnızca verilip verilmediklerini söyler (`tlsCustomCa`, `tlsClientCert`).
- `POST /api/redis/db` — Bir mantıksal veritabanını doğrular ve oradan görünen oturumu döner (`{ "db": 1 }`). Sunucuda seçim tutulmaz.
- **Pencereler:** İstekler `X-Redis-DB` başlığıyla mantıksal veritabanını, `X-Window-Id` ile pencereyi söyler; bir pencerenin seçimi diğerlerini etkilemez. Başlık yoksa bağlantının veritabanı geçerlidir. Her pencerenin konsolu kendi bağlantısını kullanır (en çok 8, 5 dakika boşta kalınca kapanır), bu yüzden bekleyen bir komut (`BLPOP`) ya da `MULTI` başkasını etkilemez.
- **Boyut sınırları:** Metin değerinin ilk 1 MB'ı okunur (`truncated: true`, `size` tam boyut; arayüzde salt okunur). 32 MB'tan büyük yanıt okunmaz, `REDIS_ERROR` döner. 100.000'den çok anahtar varken `KEYS` çalıştırılmaz.
- `GET /api/redis/keys?pattern=*&cursor=0&count=200` — `SCAN` + pipeline `TYPE`/`TTL` (asla `KEYS *` değil). Desen `*` değilse `count` kadar anahtar bulunana, tarama bitene (`cursor` `"0"`) ya da 200 ms dolana kadar okumaya devam eder; `scanned` yaklaşık olarak kaç anahtara bakıldığını söyler. Ekran, eşleşme bulunana kadar aynı imleçle yeniden ister.
- `GET /api/redis/find?text=...&cursor=0` — Arama kutusu için: adında `text` geçen anahtarlar (ASCII harflerde büyük/küçük ayrımı yok, `*` her şeyin yerine geçer). Tam adı yazılan anahtar, kaç anahtar olursa olsun, ilk yanıtta ve başta gelir. **Yük koruması:** bir istek en çok 100 ms `SCAN` yapar ya da 50 anahtarda durur; ardından tüm pencereler için ortak bir ara verilir (sürenin 3 katı). Ekran son tuştan 180 ms sonra, en az 2 karakterle sorar, 10 istekten sonra durup "Look further" sunar; bilinen sonuçların içinde daraltma Redis'e sorulmaz.
- `GET /api/redis/key?key=...` — Tipine göre anahtar detayı (`string`, `hash`, `list`, `set`, `zset`, `stream`).
- `PUT /api/redis/key` — Anahtar oluşturma/güncelleme, TTL (`set_ttl`), yeniden adlandırma (`rename`) ve koleksiyon mutasyonları (`hset`, `hdel`, `rpush`, `lpush`, `lset`, `lrem_index`, `sadd`, `srem`, `zadd`, `zrem`, `xadd`, `xdel`). Bir hash alanının değeri değişince alanın kendi süresi (Redis 7.4+, `HEXPIRE`) korunur; kullanıcının bu süreyi okuma yetkisi yoksa (`NOPERM`) hiçbir şey yazılmaz.
  - Yeni stream: `op: "set"`, `type: "stream"`, ilk kaydın alanları `hashEntries`, istenirse kimliği `field` (boşsa `*`). `xadd` da aynı alanları kullanır.
  - **Çakışma denetimi:** `expected` alanı, değiştirenin gördüğü durumu söyler: `type` (anahtarın tipi; `"none"` = anahtar yoktu), `value` (değişen ya da silinen metin, hash alanı, liste öğesi ya da zset puanı) ve `absent: true` (eklenen alan/üye yoktu). Denetim ve yazma tek `WATCH`/`MULTI`/`EXEC` işlemidir. Durum farklıysa hiçbir şey yazılmaz, `409 CONFLICT` döner: `"conflict": { "reason": "changed", "current": "..." }`. Nedenler: `key_gone`, `key_exists`, `type`, `changed`, `element_gone`, `element_exists`, `busy`. Böylece süresi dolmuş ya da silinmiş anahtar geri gelmez. `expected` yoksa denetim yapılmaz; arayüz her zaman gönderir.
- `DELETE /api/redis/key` — Tek veya çoklu anahtar silme (`?key=...` veya JSON gövdede `{ "keys": [...] }`).
- `POST /api/redis/command` — Ham Redis komutu çalıştırma (`{ "command": "PING" }` veya `{ "args": ["GET", "foo"] }`).
- Hata kodları: `NOT_CONNECTED` (`503`), `KEY_NOT_FOUND` (`404`), `BAD_REQUEST` (`400`), `REDIS_ERROR` (`400`), `CONFLICT` (`409`).
- **Faz 4 Eklemeleri (PostgreSQL + Redis):**
  - `GET /api/table/ddl?schema=...&table=...` — Tablo/view/materialized view için `CREATE TABLE` / `CREATE VIEW` / kısıt ve ikincil indeks DDL üretimi.
  - `GET /api/redis/info` — Ayrıştırılmış Redis `INFO` bölümleri ve ham çıktı.
  - `GET /api/redis/memory?pattern=*&cursor=0` — Bellek analizinin bir sayfası: `SCAN` (200) ve her anahtar için `TYPE`, `TTL`, `MEMORY USAGE`. Yanıt: `cursor` (`"0"` = bitti), `dbSize`, `scanned`, `keys` (`key`, `type`, `ttl`, `bytes`) ve ilk sayfada `server` (`INFO memory`). **Yük koruması:** komutlar 50 anahtarlık gruplar halinde gider, aralarında başka istekler çalışır. Her sayfadan sonra tüm pencereler için ortak bir ara verilir: sayfanın sürdüğü zamanın 3 katı, en az 10 ms, en çok 2 sn; Redis meşgulse sayfa uzar, ara da uzar. Anahtarların son kullanım zamanı değişmez. Toplama tarayıcıda yapılır; arayüz 50.000 anahtarda durup tahmin gösterir.
  - `POST /api/redis/monitor` (`{ "seconds": 60 }`, en çok 300; boşsa 60) — Redis'in çalıştırdığı komutları (`MONITOR`) kendi bağlantısıyla izler; yanıt Pub/Sub'daki gibi `text/event-stream`. Paket: `{ "commands": [{ "time", "db", "client", "name", "args", "truncated" }], "dropped": 3 }`; ilk paket boştur, süre dolunca son pakette `"done": true` olur. **Yük koruması** (ölçüm: saniyede 5.000 küçük komutta bir çekirdeğin yaklaşık %3'ü, saniyede 10 MB değerde yaklaşık %40'ı): aynı anda tek izleyen olur; Redis saniyede 5.000 komuttan ya da 2 MB'tan fazlasıyla meşgulse (`INFO stats`) hiç başlamaz; izlerken bir saniyede bu sınır aşılırsa hemen biter. Komutun ilk 1 KB'ı gönderilir.
  - `POST /api/redis/pubsub/subscribe` (`{ "channels": ["news"], "patterns": ["user:*"] }`) — Kendi Redis bağlantısıyla dinler; yanıt `text/event-stream`. Her olay bir pakettir: `{ "messages": [...], "dropped": 3 }`; ilk boş paket aboneliğin başladığını, sonraki boş paketler (20 sn) bağlantının yaşadığını söyler. Sonda `{ "error": ... }` gelebilir. İstek kapanınca bağlantı da kapanır. **Yük koruması:** gelen mesaj Redis'te bekletilmez, hemen okunur; tarayıcı yetişemezse (paket başına 500 mesaj / 2 MB) fazlası atılıp `dropped` ile sayılır. Mesajın ilk 16 KB'ı gönderilir. Saniyede 5.000 mesajı ya da 10 MB'ı geçen abonelik sonlandırılır. En çok 8 abonelik.
  - `POST /api/redis/pubsub/publish` (`channel`, `message`; yanıt `receivers`) ve `GET /api/redis/pubsub/channels` (dinlenen kanallar, en çok 500; `total`, `patterns`).
  - `GET /api/redis/slowlog?count=128` — Yavaş komutlar (`entries`: `id`, `time`, `durationUs`, `args`, `client`, `clientName`; yeniden eskiye, en çok 1000), `total`, `slowerThanUs`, `maxLen`. Sunucu `CONFIG`'e izin vermiyorsa son ikisi `null`. `PUT { "slowerThanUs": 10000 }` eşiği değiştirir (`-1` kapatır; Redis yeniden başlayana kadar geçerli), `DELETE` listeyi siler; ikisi de güncel listeyi döner.
  - `PUT /api/redis/key` için `op: "xadd"` ve `op: "xdel"` (Redis Stream ekleme/silme).
  - UI: Görsel `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` yürütme planı ağacı, bellek-içi Query History, sunucu tarafı tablo sayfalama (`LIMIT`/`OFFSET`), Redis inline `Rename`, Stream `XADD`/`XDEL`, canlı `INFO` modalı ve çalışma zamanında ikinci motor bağlama modalı.

---

### 5.9 Faz 5 — Kafka API Uç Noktaları (`/api/kafka/*`)
Aynı `AUTH_TOKEN` ve subpath kuralları geçerlidir.
- `GET /api/kafka/session` — Bağlantı (`connected`, `autoConnected`, `brokers`, `tls`, `customCa`, `clientCert`, `mechanism`, `username`, `registry`, `registryUser`, `manage`). Parola ve sertifika dönmez.
- `POST /api/kafka/session/connect` — `brokers`, `tls`, `ca`, `cert`, `key` (PEM metni), `mechanism`, `username`, `password`, `registry`, `registryUser`, `registryPassword`, `registryCa`, `manage`. Yalnızca `application/json` kabul eder. Yeni bağlantı bir broker'dan yanıt almadan eskisinin yerine geçmez. `keepSecrets`, boş bırakılan gizli değerleri aynı broker (registry) ve kullanıcıyla kurulmuş şu anki bağlantıdan alır; `noClientCert` istemci sertifikasını bırakır.
- `GET topics` — Arama kutusu için yalnızca adlar ve partition sayıları: `[{name, partitions}]`. Ekran listeyi 30 sn saklar.
- `GET cluster | groups | records | counts | listeners | lag | members | stats | health` ve `POST manage` — Kafka ekranının istekleri. Hatalar düz metindir. Aynı anda 2 okuma (`429`), istek başına 12 sn; bir sayfa en çok 50 kayıt. `manage`, `KAFKA_MANAGE`/`manage` açık değilse ve `X-Datacc-Change: confirm` başlığı yoksa `403` döner; değişiklikler tek tek uygulanır.
- `records`: `partition` bir numara ya da `all`; `offset` `first`, `last`, bir offset ya da `partition:offset,…` (sayfa sınırları). `back=1` o yerden geriye okur. Yanıtta `Records` hep eskiden yeniye, `Spans` her partition için `Start`, `End`, `Prev`, `Next`; `Prev` geriye, `Next` ileriye okunacak sonraki sayfanın sınırıdır. Okunamayan partition `Unread` içindedir. Partition'lar arasında sıra zamana göredir ve hiçbir kayıt atlanmaz.
- `counts`: `Totals` topic başına offset farkı (bütün partition'ları yanıtlamayan topic yoktur), `Partitions` istenen `topic`'inkiler. `listeners`: `topic`'i okuyan gruplar, üyeleri ve gecikmeleri; `Unread` okunamayanlar. `stats?view=settings`: topic ayarları, `Source` `topic`, `broker` ya da `default`.
- **Ekran:** `web/public/panels/kafka` altında paketleyicisiz ayrı bir sayfadır, `iframe` içinde açılır. Aynı kökenden olduğu için erişim anahtarını dıştaki sayfadan alır. Dil, tema ve renkler adresin `#` sonrasındadır (`lang=tr`, `theme`, `bg`, …); datacc kendi adresinde aldıklarını aktarır. Favoriler ve filtreler bellektedir; datacc bir `iframe` içindeyse `kafka-load` / `kafka-save` mesajlarıyla dıştaki sayfaya da bildirilir.
- **Aramada bulunan:** datacc `kafka-open {name}` iletisiyle (NATS'ta `nats-open {name}`) `iframe`'deki sayfaya topic'i ya da stream'i açtırır; listede olmayan için liste bir kez yeniden okunur. Aramada bulunan şey datacc'nin kendi bağlantısındadır, bu yüzden `engines=host` olsa da datacc'nin içinde açılır.

### 5.10 Faz 6 — NATS API Uç Noktaları (`/api/nats/*`)
Aynı `AUTH_TOKEN` ve subpath kuralları geçerlidir. `GET session` ve `GET streams` dışındakiler `POST`'tur ve yalnızca `application/json` (`upload`: `application/octet-stream`) kabul eder. Hatada `message` tek bir sözcüktür (`auth`, `timeout`, `changed`, `backup-required`, `uncertain` …); cümlesini ekran kurar.
- `GET session` — `connected`, `autoConnected`, adres, TLS ve giriş biçimi. Gizli değer dönmez. Sunucuya bağlanmaz.
- `session/connect` — Form: `host`, `port`, `domain`, `login` (`user`, `token`, `creds` ya da `""`) ve ona ait alanlar, `tls`, `first`, `ca`, `cert`, `key`, `write`, `keepSecrets` (boş gizli değerleri aynı sunucu ve kullanıcının önceki bağlantısından alır).
- `session/open` — Açık bağlantıyı (`id`) döndürür; yoksa ya da `write` farklıysa yeniden kurar. `session/disconnect` yazılmış girişi unutur, ortam değişkenlerindekini unutmaz.
- `GET streams` — Arama kutusu için stream adları (`KV_` ve `OBJ_` olanlar dahil, en çok 10.000 civarı): `{streams}`. Ekranın işlemlerinden ayrıdır: `busy` olmaz, onay bekleyen önizlemeyi ve süren işlemi bozmaz, kopmuş bağlantıyı yeniden kurmaz.
- `run` — `{id, command}`. Okumalar hemen yanıtlanır; bir değişiklik önce `challenge` ile önizlenir, `op: "commit"` ile onaylanır. Plan 90 sn geçerlidir ve sunucudadır; hedef arada değiştiyse uygulanmaz. Aynı anda tek işlem (`busy`), 12 sn (snapshot ve onay 60 sn).
- `text`, `payload` — Ekrandaki yanıtın tamamı ve kaydın baytları. `archive` son snapshot'ı verir; sayfa hepsini alınca `archive/saved` der. Dosya tabanlı bir stream ancak bundan sonra silinebilir. `upload?id=` geri yüklenecek arşivi alır. Arşivler (en çok 64 MiB) bellektedir, bağlantı kapanınca silinir.
- **Stream silme:** önce stream yazanlara kapatılır (`_RIHTIM_HOLD.<rastgele>` konusu), yeniden karşılaştırılır, sonra silinir ya da eski ayarı geri konur. NATS core yayınları saklamadan onayladığı için "bak, sonra sil" mesaj kaybettirir.
- **Ekran:** `web/public/panels/nats`, Kafka'nınki gibi ayrı bir sayfa. datacc bir `iframe` içindeyse yapılan değişikliğin türü (`nats-done`) ve gizli değer içermeyen sunucu listesi (`nats-endpoints-load` / `-save`, yanıtı `nats-endpoints`) dıştaki sayfaya bildirilir.

### 5.11 Faz 7 — API İstemcisi Uç Noktaları (`/api/http/*`)
Aynı `AUTH_TOKEN` ve subpath kuralları geçerlidir; yalnızca `application/json` kabul edilir. `GET /api/session` yanıtındaki `httpClient` ekranın açık olup olmadığını söyler.
- `POST send` — `{method, url, headers: [{name, value}], text | data (base64) | parts, timeoutMs, noRedirects, skipVerify}`. İsteği datacc'nin kendisi gönderir (CORS yok, Docker ağındaki adlar çalışır). Yanıt: `status`, `proto`, `url`, `redirects`, `headers`, `text` ya da `data`, `size`, `durationMs`, eksikse `cut` (`size`, `time`, `connection`). Cevabın en çok 10 MiB'ı alınır, süre en çok 300 sn'dir. Tarayıcı vazgeçerse istek de kesilir. Link-local adresler (bulut sunucularının kimlik servisi) reddedilir.
- `GET | PUT store` — Koleksiyonlar, ortamlar, geçmiş ve açık sekmeler; yalnızca bellekte, en çok 8 MiB, son yazan geçerlidir. Dosya içerikleri buraya yazılmaz.
- datacc bir `iframe` içindeyse dıştaki sayfaya `http-load` ve `http-save {store}` gönderir, yanıtı `http-store {store}`'dur (kayıt yoksa `store` `null`). Dıştaki sayfa `http-store`'u sonradan da gönderebilir (aynı sayfadaki başka bir datacc'de yapılan değişiklik): koleksiyonlar, ortamlar ve geçmiş onunkiyle değişir, açık sekmeler ve burada bilinen gizli değerler kalır, geri gönderilmez. Gönderilen kopyada parola, token ve gizli değişken yoktur; adresler ve gövdeler olduğu gibidir.
- Bir isteğin adresindeki `?` sonrası `params` içindedir: adreste yazılan satırın yazılı hali `raw`'dadır ve olduğu gibi gönderilir, tabloda yazılan satır kaçışlanır. `note` açıklamadır, gönderilmez. `folder` koleksiyondaki klasördür (`Orders / Old`). Eski kayıtlarda klasör adın içindeydi, sorgu da adresteydi; okurken ayrılır. `beside` (cevap yanda) ve `code` (kod paneli dili) ekranın görünümüdür.
- Adresin yolundaki `{ad}` değerini `path` satırlarından alır ve kaçışlanır; değeri boşsa istek gönderilmez.
- Bir servisin OpenAPI belgesinden yapılan koleksiyonda `source` servisin adıdır, isteklerindeki `made {key, print}` belgedeki yerini (`POST /orders`) ve o günkü halinin özetini tutar. Belge yeniden gelince özeti tutan (kişinin değiştirmediği) istekler yenilenir ya da belgede yoksa silinir, ötekiler olduğu gibi kalır. Belge OpenAPI 3.x ya da Swagger 2.0'dır, yalnızca JSON.

### 5.12 `iframe` içinde: dıştaki programla anlaşma (Rıhtım)
Dosya kaydetme ve `.creds` listesi dışındaki iletiler 5.9 – 5.11'dedir. Dışarıda yanıt veren yoksa datacc tek başına çalıştığı gibi davranır.
- **Dosyalar:** Adresin `#` kısmında `save=./<yol>` varsa indirilecek her dosya `POST ./<yol>?name=<ad>` ile (gövde: dosyanın baytları) dıştaki programa verilir, tarayıcı indirmesi yapılmaz: bazı pencereler indirmeyi sessizce yutar. Yalnızca datacc'nin kendi adresinin altındaki bir yol kabul edilir. 2xx dışındaki yanıt "kaydedilmedi" demektir; bir NATS snapshot'ı o durumda alınmış sayılmaz ve stream silinemez.
- **`.creds` dosyaları:** NATS formu `nats-creds-load` gönderir, yanıtı `nats-creds {files: [{id, name, user, system, expired}]}`'dir. İçerik ancak kullanıcı birini seçince istenir: `nats-creds-read {id}`, yanıtı `nats-creds-text {id, text}`.
- **Servisler arası geçiş:** Adresin `#` kısmında `engines=host` varsa soldaki şeritten (ve aramadan) başka bir motora geçiş önce dıştaki programa sorulur: `engine-open {engine, host}`. `host`, datacc'nin o motorda bağlı olduğu sunucunun adıdır (portsuz), bağlı değilse `""`. Program o servisi kendi sayfasında açar ve yanıt vermez; açmayacaksa `engine-stay {engine}` der, datacc motoru kendi içinde gösterir. `engines=host` yoksa geçiş hep datacc'nin içindedir.
- **SQL açma:** Dıştaki program `sql-open {id, sql, database, run}` gönderirse SQL yeni bir konsola yazılır (`database` boşsa bağlı olunan veritabanı). `run: true` ise ve SQL yalnızca okuyorsa hemen çalışır; yazan SQL hiçbir zaman kendiliğinden çalışmaz. datacc PostgreSQL'e bağlanınca `sql-opened {id, ran}` der; program yanıt gelene kadar aynı `id` ile yineleyebilir, SQL bir kez açılır. Yanıt gelmiyorsa datacc bunu bilmeyen eski bir sürümdür.
- **Servisin istekleri:** Dıştaki program `http-open {id, source, name, base, document, login}` gönderirse datacc API istemcisini açar ve belgeden `source` için bir koleksiyon yapar ya da olanı yeniler (5.11). `base` servisin datacc'den erişilen adresidir (`http://orders:8080`); belgenin sunucu adresinin yalnızca yolu kullanılır. `login` (`{token}` ya da `{user, password}`, boş olabilir) seçili ortama gizli değişken olarak yazılır. Hiçbir istek kendiliğinden gönderilmez. Yanıt `http-opened {id, requests, added, updated, removed, kept, fresh}`, olmuyorsa `http-opened {id, error}`'dır (`document`: belge okunamadı, `off`: istemci kapalı). Program yanıt gelene kadar aynı `id` ile yineleyebilir; yanıt gelmiyorsa datacc bunu bilmeyen eski bir sürümdür. Koleksiyonun menüsündeki "Update from the service" `http-refresh {source}` gönderir, program yeni bir `http-open` ile yanıtlar. Hepsi yalnızca `engines=host` varken geçerlidir.
- **Renk teması:** Adresin `#` kısmındaki `palette` koyu temanın renklerini seçer (`iskele`, `yosun`, `aksam-sisi`, `derin-su`, `dalgakiran`; yoksa datacc'nin kendi renkleri). Tema datacc açıkken değişirse dıştaki program `look {look}` gönderir; `look`, `theme=dark&palette=…&bg=…` biçimindedir ve sayfa yenilenmeden uygulanır.
- **Yazı boyutu:** Adresin `#` kısmındaki `code` (ve `look` içindeki) kod editörlerinin (SQL, DDL, JSON) yazı boyutudur, piksel (6 – 40; yoksa 13). `fs` yalnızca Kafka ve NATS sayfalarının yazı oranıdır. Tüm sayfayı büyütmek isteyen program `iframe`'e CSS `zoom` verir, `fs=1` gönderir (Rıhtım Chromium'da böyle yapar).

### 5.13 Kişinin kendi bilgisayarında (`cmd/app`): saklanan bağlantılar
Yalnızca `cmd/app` bir saklama yeri verir; Docker imajında (`cmd/server`) bu uç noktalar 404 döner ve hiçbir şey diske yazılmaz. `GET /api/session` yanıtındaki `keeps` saklamanın, `canQuit` kapatma düğmesinin olup olmadığını söyler. Çalışma alanı (5.4) ve API istemcisinin deposu (5.11) da saklanır.
- `GET /api/keep` — `{connections: [{id, engine, name, at, data, secrets}], problem}`. `secrets` yalnızca saklanan gizli alanların adlarıdır, değerleri sayfaya hiç gönderilmez. `problem` doluysa bu açılışta diske yazılamıyordur (ör. parola kasası yok), her şey bellekte kalır.
- `PUT | DELETE /api/keep/connections/{id}` — Bağlantıyı yazar ya da unutur; `PUT` gövdesi `{engine, name, data, keep, from, used}`. `keep`, değeri gönderilmeden korunacak gizli alanlar; `from`, bunların alınacağı kayıttır (kopyalarken). `PUT /api/keep/theme` temayı saklar.
- Bağlanma ve deneme isteklerine `keptId` ve `keptSecrets` eklenebilir: adı geçen boş gizli alanlar o kayıttan doldurulur, ama yalnızca sunucu, port ve kullanıcı kayıttakiyle aynıysa.
- `POST /api/app/quit` — Programı kapatır.
- **Adres:** Program yalnızca `127.0.0.1`'i dinler; yolun başındaki rastgele gizli bölüm olmadan her istek 404 alır, `Host` ve `Origin` denetlenir. Tarayıcı, 60 saniye geçerli tek kullanımlık bir adresle açılır.

## 6. PostgreSQL Tip Dönüşüm Kuralları (Kayıpsız & Bozulmasız)

Backend, her hücreyi `rows.RawValues()[i]` ve sütunun `pg_type` bilgisi (`OID`, `typname`, `typcategory`, `typelem`) üzerinden dönüştürür:

| PostgreSQL Tipi | JSON Çıktı Kuralı | Örnek |
|---|---|---|
| SQL `NULL` (herhangi bir tip) | JSON `null` (`raw == nil`) | `null` |
| Boş metin `''` (`TEXT`, `VARCHAR`, `BPCHAR`) | JSON boş string `""` (`null` ile kesinlikle karışmaz) | `""` |
| `BOOL` | JSON boolean | `true`, `false` |
| `INT2`, `INT4` | JSON number | `42` |
| `INT8` (`BIGINT`) | `\|v\| <= 9007199254740991` (`Number.MAX_SAFE_INTEGER`) ise JSON number; aşarsa hassasiyet kaybını önlemek için JSON string | `105` veya `"9223372036854775807"` |
| `FLOAT4`, `FLOAT8` | Sonlu ise JSON number; `NaN`, `+Inf`, `-Inf` ise JSON string (`encoding/json` hatasını önler) | `3.14`, `"NaN"`, `"Infinity"` |
| `NUMERIC`, `DECIMAL`, `MONEY` | Tam ondalık **string** (asla `float64`'a çevrilmez, `pgtype.Numeric` struct alanları sızdırılmaz) | `"12345678901234567890.123456789"` |
| `UUID` | Kanonik küçük harf tireli UUID **string** (`[16]byte` dizisi olarak serileştirilmez) | `"550e8400-e29b-41d4-a716-446655440000"` |
| `TIMESTAMPTZ` | Mikro-saniye duyarlıklı ISO-8601 / RFC3339 **string** | `"2026-12-19T01:55:12.345678+03:00"` |
| `TIMESTAMP`, `DATE`, `TIME`, `TIMETZ`, `INTERVAL` | Biçimlendirilmiş **string** (`2006-01-02 15:04:05.999999`, `2006-01-02`, `15:04:05`, vb.) | `"2026-12-19 01:55:12.345678"` |
| `JSON`, `JSONB` | `RawValues()` ham baytlarından `json.RawMessage` (büyük sayılar `float64` yuvarlamasına uğramadan korunur). **Özel durum:** SQL `NULL::jsonb` → JSON `null`; fakat JSONB literal `'null'::jsonb` → string `"null"` (böylece `cell === null` **yalnızca** SQL `NULL` anlamına gelir). | `{"a": 1}` |
| `ARRAY` (`_int4`, `_text`, `_uuid`, `_numeric`, `_jsonb`, vb.) | Yapısal JSON dizisi (`[]`); dizi içindeki her eleman aynı tip dönüşüm kurallarından özyinelemeli geçer (`ARRAY[NULL, '', 'x']` → `[null, "", "x"]`). | `["a", "", null]` |
| `BYTEA` | PostgreSQL standart hex formatlı **string** (`"\x" + hex`, boş bytea `"\x"`) | `"\\xdeadbeef"` |
| Diğer (`ENUM`, `INET`, `CIDR`, `MACADDR`, `XML`, `TSVECTOR`, domain/composite) | PostgreSQL metin temsili (**string**), asla ham Go struct sızdırılmaz | `"192.168.1.1/24"` |

---

## 7. Frontend (DataGrip-Lite IDE) Kabul Kriterleri (Kapı 3 — Faz 1 & Faz 2)

- **Teknoloji:** TypeScript + React + Vite (`base: './'`), **CodeMirror 6**, **TanStack Table + TanStack Virtual**, **`react-resizable-panels`**.
- **Tema & Çerçeve:** `100vw x 100vh`, `overflow: hidden`. `?theme=dark|light` > `defaultTheme` (`./api/health` veya `./api/session`); araç çubuğunda tema değiştirme düğmesi.
- **Auth & Bağlantı:** `?token=...` bellekte tutulup URL'den temizlenir; cookie/`localStorage`/`sessionStorage` kullanılmaz. `autoConnected: true` iken login ekranı atlanır. `401` durumunda minimal bellek-içi token ekranı gösterilir.
- **Sol Panel:** Veritabanı → Şema → Tablo/View → Kolon (`tip`, `PK` ikonu, `nullable`) ve İndeks ağacı; arama/filtre ve yenileme. Tabloya tıklanınca yeni sekmede `SELECT * FROM "<schema>"."<table>" LIMIT 500;` çalıştırılır.
- **Üst Panel:** Çoklu SQL konsolu sekmeleri (her sekmenin editör içeriği, `queryId`, çalışma durumu, süresi, sonucu/hatası ve **Faz 2 bekleyen inline CRUD değişiklikleri** bağımsız). CodeMirror 6 PostgreSQL renklendirme ve şema/tablo/kolon otomatik tamamlama. `Ctrl+Enter` / `Cmd+Enter` ile seçili veya imlecin bulunduğu ifadeyi çalıştırma. Sorgu çalışırken **Cancel** butonu (`POST ./api/query/{queryId}/cancel`).
- **Alt Panel:** TanStack Table + Virtual ile sanal kaydırmalı veri tablosu (40 kolondan genişse kolonlar da yalnız göründükçe çizilir), sabit başlık (kolon adı + veri tipi), satır numarası kolonu. `cell === null` olan hücreler soluk ve *italik* `NULL` etiketiyle; `""` hücreler boş metin olarak; `JSONB` / `ARRAY` hücreler okunaklı JSON metni olarak (`[object Object]` olmadan) gösterilir. Alt durum çubuğunda satır sayısı, `truncated` uyarısı, `durationMs` ve `commandTag` yer alır.
- **Faz 2 Görsel/Inline CRUD & Export:**
  - Grid araç çubuğu: düzenlenemeyen tabloda `Read-only` ve nedeni (`readOnlyReason`); **`+ Row`**, çoğaltma, silme; yan yana `Grid` / `Record` / `Transpose` / `Chart`; yalnız değişiklik varsa **`Save N changes`** (`Ctrl+S` / `Cmd+S`) + **`Revert`** + **`Preview SQL`**; sağda **`Copy as ▾`** (`Ctrl+C` biçimi, seçili kalır) ve dışa aktarma düğmesi (biçim + seçili / görünen / tüm satırlar; tümü via `fetch('./api/export')` + `X-Auth-Token` + `Blob`).
  - Inline düzenleme: çift tık / `Enter` / `Edit`; `bool` hızlı seçim; `[NULL]` ve yeni satırlarda `[DEFAULT]` düğmeleri; `JSONB`/`ARRAY` sözdizimi doğrulaması; `UPDATE`/`DELETE` için daima **orijinal** PK değerleri; hata durumunda bekleyen değişikliklerin korunması.
- **Faz 2.5 DataGrip New UI (Islands Dark & Light) Standartları:**
  - **IDE Kabuğu:** Üst ana bar (`38px`, logo + bağlantı + ortada arama kutusu), sol dikey şerit (`58px`, motorların ikonu ve adı; altta gezgini gizle/göster), alt durum çubuğu (`26px`; yalnız açık sekmeyle ilgili bilgi: veritabanı › şema › tablo, konsolda `Ln, Col` + sorgu özeti; bağlantı adresi yalnız üstte).
  - **Veritabanı Gezgini:** Dikey ağaç kılavuz çizgileri, veri tipine duyarlı renkli kolon ikonları (`PK`, `#`, `T`, `{}`, `[]`, tarih/saat, `bool`, `01`, `uuid`), tek tıkla açılıp kapanan satırlar (tabloda ve görünümde tek tık yalnızca seçer, kolonları soldaki ok açar, çift tık veriyi açar; etkin olmayan bağlantıya çift tık ya da `Connect` ile geçilir), hover mikro aksiyonu ve ekran sınırına duyarlı sağ tık bağlam menüsü (`Open Data`, `SELECT columns`, `INSERT template`, `Copy Quoted Name`).
  - **SQL Konsolu:** Tablo vs konsol sekme ikonları, orta tıkla sekme kapatma, DataGrip imzalı yeşil `Execute` düğmesi, güvenli hafif `Format SQL` (literal/yorum/`$$` bloklarını bozmadan) ve CodeMirror 6 imleç/seçim bildirimi.
  - **Gezinme ve kısayollar:** `Shift Shift` her yerde arama (sekme, tablo, kolon, eylem), `Ctrl+E` son bakılan sekmeler (kapatılmış tablolar dahil), `Ctrl+Alt+E` sorgu geçmişi. Ağaçta, konsolda (imlecin altındaki ad, takma adlar çözülerek) ve tabloda `F4` veriyi açar (tabloda yabancı anahtara gider), `Ctrl+B` DDL'i açar (tablo sekmesinde veri ile DDL arasında gider gelir), `Ctrl+Q` tablo/kolon bilgisini gösterir. Konsolda `Ctrl+W` ya da `Shift+Alt+Sağ` seçimi genişletir, `Shift+Alt+Sol` daraltır (tarayıcı sekmesinde `Ctrl+W` sekmeyi kapatır); ifadeler ve çok satırlı parantezler katlanır.
  - **Yapı değişiklikleri:** Ağaçta sağ tıkla tablo oluşturma ve değiştirme (kolon ekleme, silme, adlandırma, tip, `DEFAULT`, `NOT NULL`, birincil anahtar), her nesnede adlandırma ve silme (`cascade` seçeneğiyle). Pencere çalışacak SQL'i gösterir; hepsi tek istekte, ya hep ya hiç çalışır. Konsoldaki `CREATE`/`ALTER`/`DROP` da ağacı yeniler. Fonksiyon, tip ve trigger çift tıkla konsolda açılır.
  - **Dosyadan içe aktarma:** Ağaçta tabloya ya da (yeni tablo için) şemaya sağ tıkla CSV, TSV ve JSON (nesne listesi ya da satır başına nesne; en çok 200 MB). Ayraç, kodlama (UTF-8, UTF-16, Windows-1254) ve yeni tablonun tipleri tahmin edilir, kolonlar ada göre eşlenir; hepsi değiştirilebilir. `.sql` dosyası konsolda açılır.
  - **Sorgu parametreleri:** `:ad`, `$1` ve `${ad}` için çalıştırmadan önce değer sorulur (tırnaklı değer, olduğu gibi SQL ya da `NULL`); son değerler sayfa açık kaldıkça hatırlanır. Tip dönüşümü (`::`), dizi dilimi, metin, yorum ve fonksiyon tanımları parametre sayılmaz.
  - **Sekmeler:** Sağ tıkta kapatma seçenekleri ve sabitleme. Sabit sekmeler başta durur, toplu kapatmada kalır ve sayfa yenilenince sabit gelir. Toplu kapatmada kaybı olmayan sekmeler hemen kapanır, öbürleri tek tek sorulur. Sabitlenen sonuç sekmesi yeni çalıştırmada silinmez.
  - **Ağaç:** Kolon, anahtar, indeks, sequence, şema ve veritabanında da sağ tık menüsü; kolonlarda yabancı anahtar, indeks ve `NN` işareti. Bağlantının rengi üst çubukta ve sekme çubuğunda da görünür.
  - **Tablo diyagramı:** Ağaçta şemaya ya da tabloya sağ tıklayıp `Show Diagram`: tablolar kutu, yabancı anahtarlar çizgi olarak çizilir. Tablo diyagramında kaç anahtar uzağa bakılacağı seçilir. Kutular sürüklenir, tekerlekle yakınlaşılır, `Keys only` yalnız anahtar kolonlarını gösterir, çift tık veriyi açar, SVG olarak kaydedilir. Yalnız görünen kutular çizilir; uzaktan bakınca çok sayıda tablonun kolonları gizlenir (kaydedilen SVG her şeyi içerir). Yerleşim istemcide hesaplanır; yabancı anahtarların hedefi `GET /api/schema` yanıtındaki `keys[].references` (`schema`, `table`, `columns`) alanından gelir.
  - **Karşılaştırma (`Compare With…`):** Ağaçta şemaya ya da tabloya sağ tıklanır; iki taraf aynı sunucudaki herhangi bir veritabanından seçilir. Yapı: tablolar, kolonlar, anahtarlar ve indeksler (check, identity, trigger ve view kapsam dışı). Veri: satırlar birincil anahtarla eşleşir, değerler metin olarak karşılaştırılır; her taraf 10.000 satırlık sayfalarla (anahtar üzerinden) okunur, üst sınır 200.000 satırdır, `WHERE` ile daraltılır. İkisi de sağ tarafı sola eşitleyen, transaction içinde bir betik üretir; betik konsolda açılır, kendiliğinden çalışmaz.
  - **Grafik:** Sonuç araç çubuğundaki grafik düğmesi, gridde görünen satırlardan (filtre ve sıralama dahil) çubuk, çizgi ya da nokta grafiği çizer. X ve Y kolonları, toplama biçimi (her satır, toplam, ortalama, en düşük, en yüksek, sayı) ve seriye ayıran kolon seçilir. En çok 8 seri (noktada 3) ve 100 çubuk gösterilir, sığmayan ekranda yazar. İmleç ya da ok tuşları değerleri okur; SVG olarak kaydedilir.
  - **Data Editor Grid & Sağ `Value Editor`:** Sürüklenebilir sütun boyutlandırma, başlıktaki ok ile sıralama (`ASC`/`DESC`; `Alt`+tık öbür kolonları korur), başlığa tıklayınca kolon seçimi, başlığı sürükleyerek kolon taşıma, sağ tıkta kolon sabitleme ve gizleme, JOIN sonuçlarında hücre düzenleme (satır ekleme/silme yok; dış birleşimde karşılığı olmayan satırın hücreleri kapalı), tüm satırları gösteren ve düzenlenebilen `Transpose` görünümü, tek satır için `Record view` (`Ctrl+Shift+Enter`), seçili değerlerin toplamı/ortalaması/en küçüğü/en büyüğü/sayısı, `Ctrl+Alt+N` ile `NULL`, `Ctrl+Alt+D` ile `DEFAULT`, `Ctrl+Alt+Yukarı/Aşağı` ile sayfa değiştirme, anlık `Filter rows...` araması (`row.index` orijinal satır eşlemesiyle güvenli CRUD), DataGrip tarzı seçim (satır numarasına tıklayınca satır, başlığa tıklayınca sütun, `Ctrl`/`Shift`+tık, sürükleme, `Shift`+oklar, `Ctrl+A`; seçim filtrelenmiş satırları ve gizli sütunları kapsamaz), `Ctrl+C` ile seçili hücreleri sekmeyle ayrılmış kopyalama, seçili satırları `SQL INSERT` (tekli/çoklu), `UPDATE`, `DELETE`, `CSV`, `TSV`, `JSON`, `Markdown` olarak kopyalama ya da dosyaya aktarma, toplu silme/çoğaltma/`Set NULL`, klavye ok tuşları ve `Tab` ile gezinme, seçili hücrede yazmaya başlayınca düzenleme, `Ctrl+F5` ile sayfayı yeniden yükleme, sağ tıkta `Filter By` (hücre değerinden `WHERE` koşulu), yabancı anahtar hücresinden (`F4` ya da ok düğmesi) ilişkili satıra ve satırdan ona işaret eden satırlara geçiş, tarihlerin `2026-12-22 08:08:51.43 +00:00` biçiminde gösterimi (kopyalama ve düzenleme ham değerle), **doğrudan `<td>` hücre-içi düzenleme** (`Tab`/`Shift+Tab`, `Enter`, `Escape`, `Space`, sağ-üst kehribar dirty üçgeni) ve sağ kenarda açılıp kapanabilen **`Value Editor`** (`Format JSON` / `Minify`, `Apply Cell`, `Set NULL`, `Set DEFAULT`).
- **Faz 3 Redis IDE Kabul Kriterleri:**
  - `ConnectScreen` üzerinde **PostgreSQL | Redis** motor sekmeleri; her iki motor bağlıysa sol dikey rayda motor geçiş düğmeleri.
  - Redis anahtar gezgini: `db0..dbN` seçici, pattern filtresi (`*`, `user:*`), `:` ayırıcılı ağaç / düz görünüm geçişi, tip rozetleri (`STR`, `HASH`, `LIST`, `SET`, `ZSET`, `STRM`), kalan süre (`3h 21m`), içinde tek anahtar olan klasör anahtarla birleşik, `Load More` (`SCAN` cursor) ve sağ tık bağlam menüsü.
  - Tip duyarlı görüntüleyici/editör (`string` JSON formatlama, `hash`/`list`/`set`/`zset` satır ekle/düzenle/sil, `stream` okuma), satır içi TTL düzenleme ve `+ New Key` modalı.
  - Kapalıyken yalnız sekmeleri görünen, tıklayınca açılan alt panelde komut geçmişli (`ArrowUp`/`ArrowDown`) etkileşimli Redis CLI konsolu.

---

## 8. Docker Kabul Kriterleri (Kapı 4)

- Multi-stage `Dockerfile`:
  1. `node:22-alpine`: `web/` bağımlılıkları + `npm run build`.
  2. `golang:1.26-alpine`: `ca-certificates` + `web/dist` → `internal/api/dist` + `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o /out/datacc ./cmd/server`.
  3. `FROM scratch`: `/etc/ssl/certs/ca-certificates.crt`, `/datacc`, `USER 65532:65532`, `EXPOSE 8080`, `HEALTHCHECK CMD ["/datacc", "-healthcheck"]`, `ENTRYPOINT ["/datacc"]`.
- Final imaj boyutu **20 MB (`20971520` bayt) altında** olmalıdır.
