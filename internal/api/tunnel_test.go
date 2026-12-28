package api

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"datacc/internal/db"
	"datacc/internal/kafka"
	"datacc/internal/natsstudio"
	"datacc/internal/redis"
	"datacc/internal/sshtunnel"
	"datacc/internal/sshtunnel/sshtest"
)

// sshFields are those of a connect request, to be followed by others.
func sshFields(s *sshtest.Server, more string) string {
	return fmt.Sprintf(`"sshHost":%q,"sshPort":%d,"sshUser":"ada","sshAuth":"password","sshPassword":%q%s,`, s.Host, s.Port, s.Password, more)
}

func hostKeyAsked(t *testing.T, w *httptest.ResponseRecorder) *sshtunnel.HostKeyError {
	t.Helper()
	var body ErrorResponse
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || w.Code != 400 || body.Error.Code != "SSH_HOST_KEY" || body.Error.HostKey == nil {
		t.Fatalf("not asked about the host key: %d %s", w.Code, w.Body)
	}
	return body.Error.HostKey
}

// An SSH server that is not known is asked about before anything is connected to, and known in the next run.
func TestSSHHostKeyIsAsked(t *testing.T) {
	ssh := sshtest.Start(t, &sshtest.Server{Password: "ssh-pw"})
	k := fakeKeeper{}
	s := keepServer(t, &fakeDB{}, k)
	for _, path := range []string{"/api/session/test", "/api/session/connect"} {
		if asked := hostKeyAsked(t, ask(s, "POST", path, `{`+sshFields(ssh, "")+`"host":"db"}`)); asked.Key != ssh.HostKey() || asked.Before != "" {
			t.Errorf("%s: %+v", path, asked)
		}
	}
	if w := ask(s, "POST", "/api/session/test", `{`+sshFields(ssh, `,"sshHostKey":"`+ssh.HostKey()+`"`)+`"host":"db"}`); w.Code != 200 {
		t.Fatalf("accepted: %d %s", w.Code, w.Body)
	}
	if !strings.Contains(string(k[keptHostKeys]), ssh.HostKey()) {
		t.Errorf("not kept: %s", k[keptHostKeys])
	}
	first := ssh.HostKey()
	ssh.NewHostKey()
	ssh.Drop()
	for end := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) { // until the drop is noticed
		w := ask(s, "POST", "/api/session/test", `{`+sshFields(ssh, "")+`"host":"db"}`)
		if w.Code == 200 && time.Now().Before(end) {
			continue
		}
		if asked := hostKeyAsked(t, w); asked.Before != first {
			t.Errorf("another key: %+v", asked)
		}
		break
	}
	if w := ask(s, "POST", "/api/session/connect", `{"sshHost":"bastion","host":"db"}`); w.Code != 400 || !strings.Contains(w.Body.String(), "SSH_ERROR") {
		t.Errorf("no user: %d %s", w.Code, w.Body)
	}
}

func TestKeptSSHSecrets(t *testing.T) {
	k := fakeKeeper{}
	s := keepServer(t, &fakeDB{}, k)
	saved := ask(s, "PUT", "/api/keep/connections/one", `{"engine":"postgres","name":"shop","data":{"host":"db","port":5432,"user":"ann","password":"hunter2",
		"sshHost":"bastion","sshPort":22,"sshUser":"ada","sshAuth":"key","sshKey":"KEY","sshPassphrase":"PHRASE"}}`).Body.String()
	if strings.Contains(saved, "KEY") || strings.Contains(saved, "PHRASE") || !strings.Contains(saved, `"secrets":["password","sshKey","sshPassphrase"]`) || !strings.Contains(saved, `"sshHost":"bastion"`) {
		t.Errorf("the page is told: %s", saved)
	}
	for name, c := range map[string]struct {
		ssh       string
		pw, sshPW bool
	}{
		"the same":              {`,"sshHost":"bastion","sshPort":22,"sshUser":"ada"`, true, true},
		"without the tunnel":    {``, false, false},
		"another SSH server":    {`,"sshHost":"evil","sshPort":22,"sshUser":"ada"`, false, false},
		"another user there":    {`,"sshHost":"bastion","sshPort":22,"sshUser":"bob"`, true, false},
		"another server's port": {`,"sshHost":"bastion","sshPort":23,"sshUser":"ada"`, false, false},
	} {
		r := newRequest("POST", "/", strings.NewReader(`{"keptId":"one","keptSecrets":["password","sshKey","sshPassphrase"],"host":"db","port":5432,"user":"ann","useCurrentSsh":true`+c.ssh+`}`))
		s.withKept("postgres", r)
		var got db.ConnectParams
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Fatal(err)
		}
		if (got.Password == "hunter2") != c.pw || (got.SSHKey == "KEY") != c.sshPW || (got.SSHPassphrase == "PHRASE") != c.sshPW || got.UseCurrentSSH {
			t.Errorf("%s: %+v", name, got)
		}
	}
}

// Each engine is reached by a name that only the SSH server knows. Which ones, is up to the environment.
func TestEnginesThroughSSH(t *testing.T) {
	names := map[string]string{}
	behind := func(name, port string) string {
		at := net.JoinHostPort("127.0.0.1", port)
		names[name] = at
		return at
	}
	pg, rds, kfk, nts := os.Getenv("DATACC_TEST_PG_PORT"), os.Getenv("DATACC_TEST_REDIS_PORT"), os.Getenv("DATACC_TEST_KAFKA_PORT"), os.Getenv("DATACC_TEST_NATS_PORT")
	behind("pg.internal:5432", pg)
	behind("redis.internal:6379", rds)
	behind("kafka.internal:9092", kfk)
	behind("nats.internal:4222", nts)
	ssh := sshtest.Start(t, &sshtest.Server{Password: "ssh-pw", Names: names})
	database, cache := db.NewManager(t.Context(), db.ConnectParams{}), redis.NewManager(t.Context(), redis.ConnectParams{})
	cluster, _ := kafka.NewManager(kafka.Params{})
	streams := natsstudio.NewService(t.Context(), natsstudio.Profile{}, nil)
	t.Cleanup(func() { database.Close(); cache.Close(); cluster.Close(); streams.Close() })
	s, err := NewServer(database, Config{Redis: cache, Kafka: cluster, NATS: streams})
	if err != nil {
		t.Fatal(err)
	}
	accept := `,"sshHostKey":"` + ssh.HostKey() + `"`
	via := fmt.Sprintf(`"sshHost":%q,"sshPort":%d,"sshUser":"ada","sshAuth":"password"`, ssh.Host, ssh.Port)
	connect := func(t *testing.T, path, rest string) {
		t.Helper()
		if w := ask(s, "POST", path, `{`+sshFields(ssh, accept)+rest+`}`); w.Code != 200 {
			t.Fatalf("connect: %d %s", w.Code, w.Body)
		} else if !strings.Contains(w.Body.String(), via) || strings.Contains(w.Body.String(), "ssh-pw") {
			t.Fatalf("the page is told: %s", w.Body)
		}
	}
	says := func(t *testing.T, path, body, want string) {
		t.Helper()
		method := "POST"
		if body == "" {
			method = "GET"
		}
		if w := ask(s, method, path, body); w.Code != 200 || !strings.Contains(w.Body.String(), want) {
			t.Errorf("%s: %d %s", path, w.Code, w.Body)
		}
	}

	t.Run("PostgreSQL", func(t *testing.T) {
		if os.Getenv("DATACC_TEST_PG_HOST") == "" || pg == "" {
			t.Skip("DATACC_TEST_PG_HOST not set")
		}
		here := `"host":"pg.internal","port":5432,"user":"postgres","database":"postgres"`
		connect(t, "/api/session/connect", here+`,"password":"`+os.Getenv("DATACC_TEST_PG_PASSWORD")+`"`)
		says(t, "/api/session/test", `{`+via+`,"useCurrentSsh":true,"useCurrentPassword":true,`+here+`}`, `"ok":true`)
		says(t, "/api/query", `{"queryId":"a","sql":"select 40+2"}`, "42")
		says(t, "/api/query", `{"queryId":"b","sql":"select repeat('x', 3000000)"}`, "xxx")
		says(t, "/api/query", `{"queryId":"c","database":"template1","sql":"select current_database()"}`, "template1")
		says(t, "/api/query", `{"queryId":"d","consoleId":"one","sql":"select 40+3"}`, "43")

		// The cancel request goes through the tunnel as well.
		done := make(chan time.Duration, 1)
		go func() {
			begin := time.Now()
			ask(s, "POST", "/api/query", `{"queryId":"slow","sql":"select pg_sleep(20)"}`)
			done <- time.Since(begin)
		}()
		time.Sleep(500 * time.Millisecond)
		says(t, "/api/query/slow/cancel", `{}`, `"cancelled":true`)
		if took := <-done; took > 5*time.Second {
			t.Errorf("stopped after %s", took)
		}
		// So does what comes after the SSH connection is lost.
		ssh.Drop()
		time.Sleep(1200 * time.Millisecond) // the pool checks a connection only after a second without use
		says(t, "/api/query", `{"queryId":"e","sql":"select 40+4"}`, "44")
	})
	t.Run("Redis", func(t *testing.T) {
		if _, err := strconv.Atoi(rds); err != nil {
			t.Skip("DATACC_TEST_REDIS_PORT not set")
		}
		connect(t, "/api/redis/session/connect", `"host":"redis.internal","port":6379`)
		says(t, "/api/redis/session/test", `{`+via+`,"useCurrentSsh":true,"host":"redis.internal","port":6379}`, `"ok":true`)
		says(t, "/api/redis/command", `{"command":"ECHO through"}`, "through")
		ssh.Drop()
		time.Sleep(200 * time.Millisecond)
		says(t, "/api/redis/keys?pattern=*", "", `"keys"`)
	})
	t.Run("Kafka", func(t *testing.T) {
		if kfk == "" {
			t.Skip("DATACC_TEST_KAFKA_PORT not set")
		}
		connect(t, "/api/kafka/session/connect", `"brokers":"kafka.internal:9092"`)
		says(t, "/api/kafka/cluster", "", `"topics"`)
	})
	t.Run("NATS", func(t *testing.T) {
		if nts == "" {
			t.Skip("DATACC_TEST_NATS_PORT not set")
		}
		connect(t, "/api/nats/session/connect", `"host":"nats.internal","port":4222`)
		says(t, "/api/nats/session/open", `{}`, `"address":"nats.internal:4222"`)
	})
	if ssh.Logins() == 0 && pg+rds != "" {
		t.Error("nothing went through the SSH server")
	}
}

func TestHTTPStatusOfSSHErrors(t *testing.T) {
	ssh := sshtest.Start(t, &sshtest.Server{Password: "ssh-pw"})
	cache := redis.NewManager(t.Context(), redis.ConnectParams{})
	t.Cleanup(cache.Close)
	s, err := NewServer(&fakeDB{}, Config{Redis: cache})
	if err != nil {
		t.Fatal(err)
	}
	closed, _ := net.Listen("tcp", "127.0.0.1:0")
	port := closed.Addr().(*net.TCPAddr).Port
	closed.Close()
	w := ask(s, http.MethodPost, "/api/redis/session/connect", `{`+sshFields(ssh, `,"sshHostKey":"`+ssh.HostKey()+`"`)+fmt.Sprintf(`"host":"127.0.0.1","port":%d}`, port))
	if w.Code != 400 || !strings.Contains(w.Body.String(), "cannot connect to 127.0.0.1") {
		t.Errorf("a closed port behind it: %d %s", w.Code, w.Body)
	}
}
