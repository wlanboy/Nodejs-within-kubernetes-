# Observability: Logs, Metriken, Traces

## Logging

[logger.js](../service/src/logger.js) nutzt `pino` und schreibt JSON nach stdout, mit ISO-Zeitstempel. Das Level steuert `LOG_LEVEL` (Default `info`).

Jeder Request auf dem Application-Port bekommt in `server.js` einen Child-Logger mit:

- `requestId`: der Header `x-request-id`, den Istio setzt, sonst eine neue UUID. Die ID geht auch als Response-Header zurück und verknüpft App-Logs mit den Envoy-Access-Logs des Sidecars.
- `traceId`, `spanId`: vom aktiven OTel-Span, falls das Tracing läuft.

Nach jedem Request erscheint eine Zeile `request completed` mit `method`, `path`, `status` und `durationMs`. Die Management-Endpunkte loggen nicht, damit Probes die Logs nicht fluten. Fehler dort erscheinen als `management request failed`.

## Metriken

`GET /metrics` auf Port 8081 liefert das Prometheus-Textformat. Zwei Quellen:

- Die Default-Metriken von `collectDefaultMetrics` mit Präfix `nodejs_hello_world_`: CPU, Heap, Event-Loop-Lag, GC, offene Handles.
- `nodejs_hello_world_hello_requests_total`, ein Zähler für `/hello`.

### Scrape-Konfiguration

| Setup | Einstellung in values.yaml |
|---|---|
| Prometheus ohne Operator | `podAnnotations` mit `prometheus.io/scrape`, `port`, `path` (Default) |
| Prometheus Operator | `monitoring.podMonitor.enabled: true` und `podAnnotations: {}` |

Das [PodMonitor-Template](../chart/templates/podmonitor.yaml) scrapt den benannten Port `management` direkt an der Pod-IP. Ein `ServiceMonitor` ginge nicht, weil der Service den Management-Port nicht exponiert. `monitoring.podMonitor.labels` muss zum `podMonitorSelector` der Prometheus-Instanz passen, etwa `release: kube-prometheus-stack`. Beide Wege gleichzeitig aktiv führen zu doppelten Datenreihen.

## Tracing

[tracing.js](../service/src/tracing.js) wird per `node --import ./src/tracing.js` vor `server.js` geladen. Nur so kann die HTTP-Instrumentierung `node:http` patchen, bevor die App es importiert.

| Variable | Wirkung |
|---|---|
| `OTEL_SDK_DISABLED` | `true` (Default im Chart) lädt keine OTel-Pakete. Das spart Startzeit und Heap |
| `OTEL_SERVICE_NAME` | Service-Name in den Spans |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | OTLP/HTTP-Collector, im Chart `http://otel-collector.observability.svc.cluster.local:4318` |

Aufbau: `TracerProvider` aus `@opentelemetry/sdk-trace` mit `BatchSpanProcessor` und OTLP-HTTP-Exporter, dazu `HttpInstrumentation`. Das ist bewusst nicht `@opentelemetry/sdk-node`, das Metrics-, Logs-, gRPC- und Zipkin-Exporter mitbrächte, die hier keiner nutzt. Das spart ~12 MB in `node_modules`. Ein eingehender `traceparent`-Header wird übernommen. Beim Shutdown flusht `sdk.shutdown()` die offenen Spans.

Ohne Collector im Cluster bleibt `OTEL_SDK_DISABLED` auf `true`, sonst füllen fehlgeschlagene Exporte die Logs.
