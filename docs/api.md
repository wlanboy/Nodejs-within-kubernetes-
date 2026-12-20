# API

Der Service hat zwei Endpunkte auf dem Application-Port (Default 8080). Beide antworten mit JSON. Der Code steht in [hello.js](../service/src/hello.js), das Routing in [server.js](../service/src/server.js).

## GET /hello

Zählt bei jedem Aufruf hoch.

```bash
curl http://localhost:8080/hello
# {"message":"Hello, World!","count":1}
```

Dazu erhöht der Aufruf den Prometheus-Zähler `nodejs_hello_world_hello_requests_total`.

## GET /cpu?key=...

Trotz des Namens erzeugt der Endpunkt keine CPU-Last. Der Pfad blieb aus Kompatibilitätsgründen. Er setzt das Idempotency-Key-Pattern um: Derselbe `key` liefert immer denselben Wert, der beim ersten Aufruf vergeben wurde.

```bash
curl 'http://localhost:8080/cpu?key=abc'
# {"key":"abc","value":2}
curl 'http://localhost:8080/cpu?key=abc'
# {"key":"abc","value":2}
```

| Status | Fall |
|---|---|
| 200 | Key neu angelegt oder bereits bekannt |
| 400 | `key` fehlt oder ist länger als 128 Zeichen |
| 429 | Der Store ist voll. Neue Keys werden abgelehnt, bekannte antworten weiter |

Der Store ist eine `Map` im Prozessspeicher. Die Obergrenze steht in `IDEMPOTENCY_MAX_KEYS` (Default 10000). Eviction gibt es bewusst nicht, denn ein verdrängter Key bekäme einen neuen Wert und bräche die Idempotenz.

Der Zustand gilt pro Pod. Mit mehreren Replicas und ohne Session-Affinität liefern zwei Pods für denselben Key unterschiedliche Werte. Ein Neustart leert den Store.

## Weitere Pfade

Alles andere antwortet mit `404 {"error":"not found"}`. Health und Metrics liegen auf dem Management-Port, siehe [health-und-shutdown.md](health-und-shutdown.md) und [observability.md](observability.md).
