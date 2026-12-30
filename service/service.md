# Node.js-Service

Diese Datei erklärt den Node.js-Service in `service/`. Sie beschreibt Code und Abhängigkeiten, geht
beide Dockerfiles Schritt für Schritt durch und zeigt, wo die Node-Einstellungen gesetzt werden und
wie das Image gebaut wird.

Die Optimierungen mit Messwerten, den Graceful Shutdown und das Node-/V8-Tuning beschreibt die
[readme](../readme.md). Der Aufbau dieser Datei folgt `service/service.md` im Java-Referenzprojekt.

## Dateien im Überblick

| Datei | Inhalt |
|---|---|
| [package.json](package.json) | Paketname, ES-Module, Node ab 22 und zehn Produktions-Abhängigkeiten |
| [package-lock.json](package-lock.json) | exakte Versionen für `npm ci` |
| [Dockerfile-Distroless](Dockerfile-Distroless) | Variante mit `node:24-slim` als Builder und Distroless als Runtime |
| [Dockerfile](Dockerfile) | Variante mit Red Hat UBI 10 als Builder und Runtime |
| [.dockerignore](.dockerignore) | Allowlist für den Build-Context |
| [src/server.js](src/server.js) | App- und Management-Server, Health-Checks, Request-Logging, Shutdown |
| [src/hello.js](src/hello.js) | Routen `/hello` und `/cpu` mit Zähler und Idempotency-Store |
| [src/logger.js](src/logger.js) | JSON-Logger mit pino |
| [src/tracing.js](src/tracing.js) | OpenTelemetry-Tracing, wird per `--import` vor `server.js` geladen |
| [src/llms.txt](src/llms.txt) | Projektbeschreibung für LLMs, ausgeliefert unter `GET /llms.txt` |

## Anwendung

Die App nutzt nur das eingebaute Modul `node:http` und kein Web-Framework. Sie startet zwei
HTTP-Server in einem Prozess.

| Modul | Aufgabe |
|---|---|
| `server.js` | liest die Ports und Timeouts aus der Umgebung, startet App- und Management-Server, registriert die Default-Metriken mit dem Präfix `nodejs_hello_world_` und behandelt Signale |
| `hello.js` | bedient `/hello` und `/cpu`, gibt `false` zurück, wenn die Route nicht passt, dann antwortet `server.js` mit 404 |
| `logger.js` | pino mit ISO-Zeitstempeln, Level aus `LOG_LEVEL`, Default `info` |
| `tracing.js` | lädt die OTel-Pakete nur, wenn `OTEL_SDK_DISABLED` nicht `true` ist, und exportiert sonst `null` |

| Endpoint | Port | Antwort |
|---|---|---|
| `GET /hello` | 8080 | erhöht Zähler und Metrik `nodejs_hello_world_hello_requests_total`, liefert `{"message": "Hello, World!", "count": n}` |
| `GET /cpu?key=...` | 8080 | Idempotency-Key-Pattern. Derselbe `key` liefert immer denselben, beim ersten Aufruf vergebenen Wert als `{"key": ..., "value": n}`. Ohne `key` oder mit einem `key` über 128 Zeichen antwortet die App mit 400. Sind schon `IDEMPOTENCY_MAX_KEYS` Keys gespeichert, antwortet sie auf neue Keys mit 429, bekannte Keys liefern weiter ihren Wert. Der Name `/cpu` ist historisch, der Endpoint erzeugt keine CPU-Last. |
| `GET /llms.txt` | 8080 | Projektbeschreibung für LLMs aus `src/llms.txt` als `text/plain`, beim Start einmal gelesen |
| `GET /health/liveness` | 8081 | immer 200 mit `{"status": "UP"}`, solange der Event-Loop läuft, auch während des Shutdowns |
| `GET /health/readiness` | 8081 | 200 mit `status` und `components`, wenn alle registrierten Health-Checks `UP` melden, sonst 503 |
| `GET /metrics` | 8081 | Prometheus-Textformat aus `@prometheus-io/client` |

Jeder andere Pfad liefert 404 mit `{"error": "not found"}`. Zähler und Map liegen im Speicher des
Prozesses. Jeder Pod zählt für sich, und nach einem Neustart beginnt der Zähler wieder bei 1.
Node verarbeitet JavaScript pro Prozess in einem Thread, deshalb braucht der Zähler kein Locking.

### Health-Checks

`server.js` hält die Health-Checks in einer `Map`. Registriert ist ein Check `app`, der `UP` meldet,
sobald der Management-Server lauscht und solange kein Shutdown läuft. Künftige Abhängigkeiten wie
eine Datenbank sollen sich dort mit `registerHealthCheck` eintragen. Wirft ein Check eine Exception,
zählt er als `DOWN`.

### Request-Logging

Der App-Server loggt jeden Request nach Abschluss mit Methode, Pfad, Status und Dauer in
Millisekunden. Die Request-ID übernimmt er aus dem Header `x-request-id`, den Istio setzt, sonst
erzeugt er eine UUID. Er schickt sie im Response-Header `x-request-id` zurück. Bei aktivem Tracing
kommen `traceId` und `spanId` des aktuellen Spans dazu. Requests an den Management-Server loggt die
App nicht.

### Umgebungsvariablen der App

| Variable | Default im Code | Wirkung |
|---|---|---|
| `PORT` | `8080` | Port des App-Servers |
| `MANAGEMENT_PORT` | `8081` | Port des Management-Servers |
| `SHUTDOWN_TIMEOUT_MS` | `10000` | Zeit bis zum erzwungenen `process.exit(1)` beim Shutdown |
| `KEEP_ALIVE_TIMEOUT_MS` | `65000` | `keepAliveTimeout` beider Server, muss über dem Idle-Timeout des Envoy-Sidecars liegen |
| `HEADERS_TIMEOUT_MS` | `66000` | `headersTimeout` beider Server, muss über `keepAliveTimeout` liegen |
| `LOG_LEVEL` | `info` | Log-Level von pino |
| `IDEMPOTENCY_MAX_KEYS` | `10000` | Obergrenze für gespeicherte Keys von `/cpu`, schützt den Heap |
| `OTEL_SDK_DISABLED` | nicht gesetzt, Tracing also an | bei `true` lädt `tracing.js` keine OTel-Pakete |
| `OTEL_SERVICE_NAME` | `nodejs-hello-world` | `service.name` der Spans |

`OTEL_EXPORTER_OTLP_ENDPOINT` und die übrigen `OTEL_*`-Variablen liest der OTLP-Exporter selbst.

### Shutdown und Fehler

`SIGTERM` und `SIGINT` lösen denselben Ablauf aus. Readiness wechselt auf 503, beide Server rufen
`close()` auf, und nach dem Schließen beider Server beendet die App den Tracer-Provider und sich
selbst mit Exit-Code 0. Hängt das Schließen, beendet ein Timer den Prozess nach
`SHUTDOWN_TIMEOUT_MS` mit Exit-Code 1. `uncaughtException` und `unhandledRejection` loggen den Fehler
als `fatal` und starten denselben Ablauf mit Exit-Code 1. Die Abstimmung mit `preStop` und
`terminationGracePeriodSeconds` beschreibt die readme unter
[Graceful Shutdown](../readme.md#graceful-shutdown).

### Tracing

`tracing.js` baut einen `TracerProvider` mit `BatchSpanProcessor` und OTLP-HTTP-Exporter und
registriert die `HttpInstrumentation`. Die Resource setzt sich aus den Detektoren für env, host, os
und process und aus `OTEL_SERVICE_NAME` zusammen. `tracing.js` registriert den globalen
Tracer-Provider, den Context-Manager und den W3C-Trace-Context-Propagator.

Die Pakete lädt `tracing.js` per dynamischem `import()`. Bei abgeschaltetem SDK parst Node den
OTel-Abhängigkeitsbaum deshalb gar nicht. `--import ./src/tracing.js` lädt die Datei vor
`server.js`, damit die Instrumentation das Modul `http` patcht, bevor `server.js` es importiert.

## Abhängigkeiten

Die [package.json](package.json) setzt `"type": "module"`, `"main": "src/server.js"` und
`"engines": {"node": ">=24"}`. Das Skript `start` führt `node src/server.js` aus, ohne
`--import ./src/tracing.js`.

| Paket | Version | Zweck |
|---|---|---|
| `@prometheus-io/client` | `^0.16.1` | Prometheus-Metriken und Default-Node-Metriken |
| `pino` | `^10.4.0` | JSON-Logging |
| `@opentelemetry/api` | `~1.10.0` | Zugriff auf den aktiven Span |
| `@opentelemetry/sdk-trace`, `resources` | `^3.2.0` | Tracer-Provider, Span-Processor, Sampler, Resource |
| `@opentelemetry/context-async-hooks`, `core` | `^3.2.0` | Context-Manager, W3C-Propagator |
| `@opentelemetry/instrumentation`, `instrumentation-http`, `exporter-trace-otlp-http` | `^0.303.0` | HTTP-Instrumentation und OTLP-HTTP-Export |
| `@opentelemetry/semantic-conventions` | `^1.45.0` | Konstante `ATTR_SERVICE_NAME` |

Es gibt keine Dev-Abhängigkeiten und keine Tests. Warum `sdk-trace` statt `sdk-node`, steht in der readme unter
[Optimierungen](../readme.md#optimierungen-kein-information-leak-schneller-start).

## Dockerfile Schritt für Schritt

Beide Dockerfiles haben zwei Stages und laufen als `USER 1000:1000`.

| Datei | Stage `deps` | Runtime-Stage | `WORKDIR` |
|---|---|---|---|
| [Dockerfile-Distroless](Dockerfile-Distroless) | `node:24-slim` | `gcr.io/distroless/nodejs24-debian13:nonroot` | `/app` |
| [Dockerfile](Dockerfile) | `registry.access.redhat.com/ubi10/nodejs-24` | `registry.access.redhat.com/ubi10/nodejs-24-minimal` | `/opt/app-root/src` |

### Basis-Images und Digests

Beide Dockerfiles haben keine Build-Argumente. Alle Basis-Images sind als `image:tag@sha256:...`
gepinnt. Der Build ist damit reproduzierbar, und ein neues Basis-Image kommt nur über einen
sichtbaren Diff ins Repo. Den aktuellen Digest liefert dieser Befehl:

```bash
docker buildx imagetools inspect <image>:<tag> --format '{{.Manifest.Digest}}'
```

### Stage deps

1. `WORKDIR` setzen und `package.json` und `package-lock.json` kopieren.
2. `npm ci --omit=dev --ignore-scripts` mit einem BuildKit-Cache-Mount für den npm-Cache. Der Layer
   bleibt gecacht, solange sich die beiden Dateien nicht ändern. Eine Änderung am Quellcode löst
   kein neues `npm ci` aus.
3. `mkdir /tmp/empty-compile-cache` legt ein leeres Verzeichnis für den V8-Compile-Cache an.

| Maßnahme | Begründung |
|---|---|
| `--omit=dev` | Nur Produktions-Abhängigkeiten landen in `node_modules`. |
| `--ignore-scripts` | Install-Skripte aus Abhängigkeiten laufen nicht. Ein kompromittiertes Paket kann beim Build keinen Code ausführen. Keine der Produktions-Abhängigkeiten braucht ein Install-Skript. |
| Cache-Mount | Distroless-Variante auf `/root/.npm`. UBI-Variante auf `/opt/app-root/src/.npm` mit `uid=1001,gid=0`, passend zum Default-User des Builder-Images. |
| leeres Cache-Verzeichnis aus der Builder-Stage | Im Distroless-Image gibt es kein `mkdir`. Bei UBI heißt das Verzeichnis `/tmp/empty-compile-cache`, weil das Builder-Image unter `/tmp/node-compile-cache` schon den Compile-Cache von npm ablegt, und der darf nicht ins Runtime-Image. |

### Runtime-Stage

1. Nur bei UBI. `USER 0` und `rpm -e nodejs24-npm nodejs-nodemon`, danach `rm -f /usr/bin/npm /usr/bin/npx`
   für die Symlinks aus dem alternatives-Mechanismus.
2. `WORKDIR` setzen.
3. `node_modules` mit `--chown=0:0` aus `deps` kopieren, `package.json` und `src` ohne `--chown`.
   Code und Abhängigkeiten gehören damit root.
4. Das leere Cache-Verzeichnis mit `--chown=1000:1000` als `.node-compile-cache` kopieren.
5. `USER 1000:1000`, `EXPOSE 8080 8081`, `ENV NODE_ENV=production`.
6. `ENV NODE_COMPILE_CACHE` auf `.node-compile-cache` im `WORKDIR` und der Warm-up-Lauf.
7. Startbefehl. UBI setzt `ENTRYPOINT ["node", "--import", "./src/tracing.js", "src/server.js"]`,
   Distroless nur `CMD ["--import", "./src/tracing.js", "src/server.js"]`, weil das Image den
   `ENTRYPOINT` schon auf die eingebettete Node-Binary setzt.

| Maßnahme | Begründung |
|---|---|
| Code und `node_modules` gehören root | UID 1000 kann den eigenen Code nur lesen. Die App kann sich nicht selbst verändern, auch ohne `readOnlyRootFilesystem`, etwa bei `docker run`. |
| `COPY --chown` statt `RUN chown` | Im Distroless-Image gibt es kein `chown`. BuildKit setzt den Besitz beim `COPY`. |
| `USER 1000:1000`, numerisch | Überschreibt den Default-User des Basis-Images, bei Distroless `nonroot` mit UID 65532, bei UBI UID 1001. 1000 passt zu `runAsUser` und `fsGroup` im Chart und zum Besitzer des Cache-Verzeichnisses. Numerisch funktioniert das ohne Eintrag in `/etc/passwd`. |
| `npm`, `npx` und `nodemon` entfernt (UBI) | Die App braucht sie zur Laufzeit nicht. Ein Angreifer hat damit weniger Werkzeuge im Container. |
| `WORKDIR /opt/app-root/src` (UBI) | Der Default-User mit UID 1001 und GID 0 könnte `/app` nicht anlegen. `/opt/app-root/src` ist im Image schon für GID 0 beschreibbar. |
| Node direkt als PID 1 | Node bekommt `SIGTERM` ohne Shell-Wrapper. Bei UBI ersetzt das eigene `ENTRYPOINT` den s2i-Wrapper `container-entrypoint`. |
| `--import ./src/tracing.js` | lädt `tracing.js` vor `server.js`, damit die HTTP-Instrumentation greift |

### Warm-up-Lauf für den Compile-Cache

```dockerfile
RUN ["node", "--input-type=module", "-e", "process.env.OTEL_SDK_DISABLED = 'false'; await import('./src/tracing.js'); await import('./src/server.js'); process.kill(process.pid, 'SIGTERM');"]
```

Der Lauf lädt `tracing.js` mit aktiviertem OTel und danach `server.js`, schickt sich selbst
`SIGTERM` und beendet sich über den regulären Shutdown. Beim Beenden schreibt Node den V8-Code-Cache
nach `NODE_COMPILE_CACHE`. Weil OTel dabei aktiv ist, liegen auch die OTel-Module im Cache. In der
Distroless-Variante steht `/nodejs/bin/node` statt `node`, weil das Image Node nicht im `PATH` hat.

Der Cache hängt an Node-Version, Architektur, absoluten Pfaden und UID. Deshalb läuft der Warm-up in
der Runtime-Stage nach `USER 1000:1000` und mit derselben Node-Binary, die den Cache später liest.
Passt ein Eintrag nicht, verwirft Node ihn ohne Fehlermeldung. Zur Laufzeit ist das Verzeichnis
wegen `readOnlyRootFilesystem` schreibgeschützt, und Node liest nur. Die Messwerte stehen in der
readme unter [Node-/V8-Tuning](../readme.md#node-v8-tuning-nodeoptionsenv-in-chartvaluesyaml).

### Unterschiede der beiden Dockerfiles

| | `Dockerfile-Distroless` | `Dockerfile` (UBI 10) |
|---|---|---|
| Builder | `node:24-slim`, Debian mit glibc, ca. 332 MB. Alpine mit musl macht mit nativen npm-Addons gern Ärger. `slim` ist kleiner als das volle `node:24`, weil Build-Toolchain und Doku fehlen. | `ubi10/nodejs-24` mit `npm` und Build-Toolchain auf RHEL 10 |
| Runtime | nur Node-Runtime und System-Libraries, keine Shell, kein Paketmanager, keine Coreutils | dieselbe RHEL-10-Basis ohne s2i- und Build-Tools, mit `bash` und Coreutils |
| Basis-Größe | ca. 214 MB | ca. 343 MB |
| Debugging | kein `kubectl exec ... sh`. Lokal hilft der Tag `:debug-nonroot`, im Cluster `kubectl debug` mit Ephemeral Container. | `kubectl exec ... bash` |
| Startbefehl | `CMD` mit Argumenten | eigenes `ENTRYPOINT` |
| Node-Pfad im Warm-up | `/nodejs/bin/node` | `node` |

Distroless hat die kleinere Angriffsfläche. UBI passt für OpenShift, bei RHEL-Support oder wenn das
CVE-Patching durch Red Hat zählt. Die Auswahlkriterien und Image-Größen stehen in der readme unter
[Docker-Image](../readme.md#docker-image).

## .dockerignore

Die [.dockerignore](.dockerignore) ist eine Allowlist. Sie schließt mit `*` alles aus und gibt nur
`package.json`, `package-lock.json` und `src/` frei. Eine `.env`, Editor-Ordner oder lokale Logs
kommen damit nie in den Build-Context, auch neue Dateien nicht, an die niemand gedacht hat.
`node_modules/` bleibt ebenfalls draußen, `npm ci` baut es im Image neu.

## Node-Einstellungen

Die Einstellungen kommen aus drei Quellen.

| Ort | Einstellungen | Warum dort |
|---|---|---|
| `ENV` im Dockerfile | `NODE_ENV=production`, `NODE_COMPILE_CACHE` | `NODE_COMPILE_CACHE` gehört zum Image, weil der Cache beim Build entsteht. |
| `env` in `chart/values.yaml` | `TZ`, `NODE_ENV`, `UV_THREADPOOL_SIZE`, `LOG_LEVEL`, `KEEP_ALIVE_TIMEOUT_MS`, `HEADERS_TIMEOUT_MS`, `OTEL_SDK_DISABLED`, `OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT` | Betriebswerte, die pro Deployment passen müssen |
| Template `deployment.yaml` | `PORT` und `MANAGEMENT_PORT` aus `ports`, `NODE_OPTIONS` aus `nodeOptions` | Ports und Heap-Grenze müssen zu Pod-Spec und Ressourcen passen. |

`nodeOptions` setzt `--max-old-space-size-percentage=60` und `--max-http-header-size=16384`. Das
Image setzt kein `NODE_OPTIONS`. Ein nacktes `docker run` startet deshalb ohne Heap-Grenze aus dem
Chart. Fehlt eine Variable ganz, gilt der Default im Code aus der Tabelle unter
[Umgebungsvariablen der App](#umgebungsvariablen-der-app).

`NODE_COMPILE_CACHE` gehört nicht in die Chart-Values. Ein Wert dort überschreibt das Image-ENV und
zeigt auf einen leeren Cache. Die Begründung jeder Einstellung steht in der readme unter
[Node-/V8-Tuning](../readme.md#node-v8-tuning-nodeoptionsenv-in-chartvaluesyaml).

## Build

Aus dem Hauptverzeichnis des Repos:

```bash
# UBI 10 (Default, baut auch die CI)
docker build -f service/Dockerfile -t wlanboy/nodejs-hello-world:latest service/

# Distroless
docker build -f service/Dockerfile-Distroless -t wlanboy/nodejs-hello-world:latest service/
```

Lokal ohne Container, mit Node ab Version 24:

```bash
cd service
npm ci
node --import ./src/tracing.js src/server.js
```

Ohne laufenden OTel-Collector gehört `OTEL_SDK_DISABLED=true` in die Umgebung, sonst füllen
fehlgeschlagene Export-Versuche das Log. `npm start` startet ohne `--import ./src/tracing.js`.

Den geladenen Heap-Grenzwert im Pod zeigt dieser Befehl, bei Distroless mit `/nodejs/bin/node`
statt `node`:

```bash
kubectl exec <pod> -- node -e "console.log(require('v8').getHeapStatistics().heap_size_limit/2**20)"
```

Der Workflow [.github/workflows/dockerpublish.yml](../.github/workflows/dockerpublish.yml) baut bei
Tags auf `*d` oder per `workflow_dispatch` das Image `wlanboy/nodejs-hello-world:latest` und pusht es
nach Docker Hub. Der Build-Befehl im Workflow nutzt `-f service/Dockerfile`, also die UBI-Variante,
die der Default ist. Für Distroless gehört `-f service/Dockerfile-Distroless` in den Befehl.
