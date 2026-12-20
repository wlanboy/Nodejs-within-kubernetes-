# Health-Checks und Graceful Shutdown

## Zwei Ports

Wie im Java-Referenzprojekt mit Actuator laufen Health und Metrics auf einem eigenen Management-Port (Default 8081). Der Kubernetes-`Service` exponiert ihn nicht. Probes und Prometheus erreichen ihn direkt an der Pod-IP. Der Port ist von außen also auch über das Istio-Gateway nicht erreichbar.

| Pfad | Port | Antwort |
|---|---|---|
| `/health/liveness` | 8081 | immer `200 {"status":"UP"}`, solange der Prozess Requests annimmt |
| `/health/readiness` | 8081 | `200` bei `UP`, sonst `503`, mit Status je Komponente |
| `/metrics` | 8081 | Prometheus-Text, siehe [observability.md](observability.md) |

## Readiness als Komposition

`server.js` hält eine Map von Health-Checks, ähnlich den `HealthIndicator`-Beans in Spring. Jede Check-Funktion liefert `{ status: 'UP' | 'DOWN' }`. Der Gesamtstatus ist nur `UP`, wenn alle Checks `UP` sind. Wirft ein Check, gilt er als `DOWN`.

Heute gibt es nur den Check `app`. Er ist `UP`, sobald der Management-Server lauscht, und wird beim Shutdown `DOWN`. Eine Datenbank oder ein Downstream-Dienst registriert sich später mit `registerHealthCheck(name, fn)`.

```json
{"status":"UP","components":{"app":{"status":"UP"}}}
```

Liveness hängt bewusst an keinem Check. Fällt eine Abhängigkeit aus, soll Kubernetes den Pod aus dem Traffic nehmen, aber nicht neu starten.

## Probes im Chart

| Probe | Pfad | Takt | Wirkung bei Fehler |
|---|---|---|---|
| startup | readiness | alle 1 s, bis 15 Fehlversuche | Pod startet neu, wenn er nach ~15 s nicht bereit ist |
| readiness | readiness | alle 5 s, 3 Fehlversuche | Pod verlässt die Endpoints |
| liveness | liveness | alle 10 s, 3 Fehlversuche | Container wird neu gestartet |

Die Werte stehen in [values.yaml](../chart/values.yaml). Die kurzen Intervalle passen zum Node-Start von unter einer Sekunde. Mehr dazu in [chart.md](../chart/chart.md#probes).

## Graceful Shutdown

Node läuft pro Prozess single-threaded, ein Thread-Pool muss nicht leerlaufen. Beim Beenden eines Pods:

1. Kubernetes nimmt den Pod aus den Endpoints und führt `preStop` aus. Das ist eine native `sleep`-Action (`preStopSleepSeconds`, Default 3 s, ab Kubernetes 1.30). Sie braucht keine Shell und läuft deshalb auch im Distroless-Image. Die Pause gibt `kube-proxy` und Istio Zeit, den Wegfall zu verteilen.
2. Kubernetes sendet `SIGTERM`. Der Handler setzt die Readiness sofort auf `DOWN` und ruft `server.close()` auf beiden HTTP-Servern. Neue Verbindungen lehnt Node ab, laufende Requests laufen zu Ende.
3. Sind beide Server zu, beendet sich der Prozess nach dem Flush der OTel-Spans mit Exit-Code 0.
4. Hängt das Draining, erzwingt ein Timer nach `SHUTDOWN_TIMEOUT_MS` (Default 10 s) `process.exit(1)`.

Die Zeiten müssen zusammenpassen: `preStopSleepSeconds` + `SHUTDOWN_TIMEOUT_MS` muss unter `terminationGracePeriodSeconds` liegen. Mit 3 s + 10 s gegen 15 s ist das erfüllt. Sonst schickt Kubernetes `SIGKILL`, bevor der Shutdown fertig ist.

## Fehlerfälle

| Ereignis | Verhalten |
|---|---|
| Fehler in einem Management-Handler | nur dieser Request bekommt `500`, der Prozess läuft weiter |
| `uncaughtException`, `unhandledRejection` | loggen, dann derselbe Drain-Pfad mit Exit-Code 1. Kubernetes startet den Pod neu |
| `SIGINT` | wie `SIGTERM`, für lokalen Betrieb mit Ctrl+C |

## Keep-Alive hinter Istio

Node schließt Keep-Alive-Verbindungen per Default nach 5 s. Das ist kürzer als der Idle-Timeout des Envoy-Sidecars. Envoy bekäme dann sporadisch ein `RST` bei der Wiederverwendung. Deshalb stehen `KEEP_ALIVE_TIMEOUT_MS=65000` und `HEADERS_TIMEOUT_MS=66000` im Chart. `headersTimeout` muss größer als `keepAliveTimeout` sein, so verlangt es Node.
