# Node.js Hello World in Kubernetes

Minimaler Node.js-REST-Service mit `GET /hello` und `GET /cpu?key=...`.
Liveness, Readiness und Prometheus-Metriken laufen auf einem eigenen
Management-Port. Ziel sind wenig Speicher, wenig CPU und ein schneller Start
in Kubernetes. Der Service läuft hinter einem Istio-Sidecar, aber genauso
lokal.

Die Verzeichnisse haben eigene Erklärungen:

| Datei | Inhalt |
|---|---|
| [service/service.md](service/service.md) | Node.js-Service, Endpunkte, beide Dockerfiles Schritt für Schritt, Verteilung der Node-Einstellungen, Build |
| [chart/chart.md](chart/chart.md) | Helm-Chart mit allen Values und Templates, Probes, Ressourcen, PDB, Istio-Zugriff, Helm-Befehle |
| [docs/api.md](docs/api.md) | Endpunkte `/hello` und `/cpu`, Statuscodes, Idempotency-Store |
| [docs/health-und-shutdown.md](docs/health-und-shutdown.md) | Management-Port, Probes, Graceful Shutdown, Keep-Alive |
| [docs/observability.md](docs/observability.md) | Logging, Prometheus-Metriken, OpenTelemetry-Tracing |
| [docs/docker-image.md](docs/docker-image.md) | UBI- und Distroless-Image, Härtung, Startzeit |
| [docs/node-tuning.md](docs/node-tuning.md) | Heap-Limit, Thread-Pool, Compile-Cache |
| [docs/sicherheit.md](docs/sicherheit.md) | Security-Context, Image, Netzwerk, bekannte Lücken |
| [docs/istio-und-netzwerk.md](docs/istio-und-netzwerk.md) | Ports, Sidecar, Gateway, VirtualService |
| [docs/ci-cd.md](docs/ci-cd.md) | GitHub-Workflow, Deployment, Image-Updates |

## Deploy

```bash
kubectl create namespace nodejs-hello-world
kubectl label namespace nodejs-hello-world istio-injection=enabled

docker build -f service/Dockerfile -t wlanboy/nodejs-hello-world:latest service/
helm install nodejs-hello-world chart/ --namespace nodejs-hello-world

helm status nodejs-hello-world --namespace nodejs-hello-world

helm upgrade nodejs-hello-world chart/ --namespace nodejs-hello-world

# Neues Image nachladen. Bei unveraendertem ":latest"-Tag rendert Helm nach
# einem "docker push" dasselbe Manifest wie vorher. "helm upgrade" sieht
# keine Aenderung und startet keinen Rollout, obwohl in der Registry ein
# neues Image liegt. Der Rollout-Restart erzwingt neue Pods, und die ziehen
# dank "imagePullPolicy: Always" das frische Image.
kubectl rollout restart deployment/nodejs-hello-world --namespace nodejs-hello-world
kubectl rollout status deployment/nodejs-hello-world --namespace nodejs-hello-world
```

[values.yaml](chart/values.yaml) nutzt `:latest` mit
`imagePullPolicy: Always`, damit man in diesem Beispiel-Repo ohne
Versions-Bumps lokal bauen und testen kann. In Produktion gehört ein
gepinnter Tag wie `1.0.0` oder ein Image-Digest hin. Dann sind Rollouts
reproduzierbar, Nodes hängen nicht an einem alten gecachten `latest`, und
`helm upgrade` mit neuem Tag löst den Rollout selbst aus. Der
`rollout restart` oben entfällt dann.

---

## Docker-Image

Es gibt zwei Dockerfiles. Beide laufen als `USER 1000:1000`, exponieren
dieselben Ports und starten Node mit denselben Argumenten. Sie unterscheiden
sich im Basis-Image und damit im `WORKDIR`.

| Datei | Basis-Image der Runtime-Stage | Wann verwenden |
|---|---|---|
| [`service/Dockerfile`](service/Dockerfile), der Default. Die CI in [dockerpublish.yml](.github/workflows/dockerpublish.yml) baut dieses, lokal mit `docker build -f service/Dockerfile -t ... service/` | Red Hat UBI10, `registry.access.redhat.com/ubi10/nodejs-24-minimal` | Für OpenShift, bei bestehendem RHEL-Support-Vertrag oder wenn CVE-Patching durch Red Hat und Compliance-Nachweise mehr zählen als Image-Größe. Hat `bash` und Coreutils an Bord. |
| [`service/Dockerfile-Distroless`](service/Dockerfile-Distroless), die Alternative, gebaut mit `docker build -f service/Dockerfile-Distroless -t ... service/` | [Google Distroless](https://github.com/GoogleContainerTools/distroless), `gcr.io/distroless/nodejs24-debian13:nonroot` | Wenn kleine Angriffsfläche und Image-Größe Vorrang haben und kein RHEL-Support nötig ist. Das Image hat keine Shell, `kubectl exec ... sh` geht also nicht. |

Beide bauen zweistufig. Eine Builder-Stage führt `npm ci` aus, die
Runtime-Stage kopiert nur `node_modules`, `package.json` und `src` und
erzeugt danach den V8-Compile-Cache.

### Optimierungen: kein Information Leak, schneller Start

| Maßnahme | Wirkung |
|---|---|
| [`.dockerignore`](service/.dockerignore) als Allowlist | Erst `*` ausschließen, dann nur `package.json`, `package-lock.json` und `src/` freigeben. Eine `.env`, Editor-Ordner oder lokale Logs gehen damit nie in den Build-Context, auch wenn niemand an sie gedacht hat. Mit einer Blocklist reicht eine vergessene Zeile, und eine `.env` unter `src/` landet per `COPY src` im Image. |
| Code und `node_modules` gehören `root`, nicht der App | `COPY` ohne `--chown` und `COPY --from=deps --chown=0:0`. UID 1000 kann den eigenen Code nur lesen. Ein Angreifer mit Codeausführung im Prozess kann die Dateien der App also nicht verändern, auch wenn `readOnlyRootFilesystem` fehlt, etwa bei `docker run`. Nur `.node-compile-cache` gehört 1000, weil der Warm-up-Lauf es füllt. Das Verzeichnis kommt leer aus der Builder-Stage, denn im Distroless-Image gibt es kein `mkdir`. |
| `npm ci --ignore-scripts` | Install-Skripte aus Abhängigkeiten laufen nicht. Ein kompromittiertes Paket kann beim Build keinen Code ausführen. Seit dem OTel-Umbau unten hat keine Produktions-Abhängigkeit mehr ein Install-Skript. |
| Basis-Images per Digest gepinnt | `image:tag@sha256:...` statt `:latest`. Der Build ist reproduzierbar, und ein neues Basis-Image kommt nur über einen sichtbaren Diff ins Repo. Aktualisiert wird von Hand: `docker buildx imagetools inspect <image>:<tag> --format '{{.Manifest.Digest}}'` liefert den aktuellen Multi-Arch-Digest, der kommt hinter das `@sha256:`. |
| UBI: `npm`, `npx` und `nodemon` entfernt | `ubi10/nodejs-24-minimal` bringt die Pakete `nodejs24-npm` und `nodejs-nodemon` mit. Die App braucht zur Laufzeit keins davon. `rpm -e` läuft offline, die alternatives-Symlinks unter `/usr/bin` entfernt ein `rm -f`. Das Image wird dadurch nicht kleiner, der Layer mit der geänderten RPM-Datenbank kostet ~11 MB. Es geht um weniger Werkzeuge für einen Angreifer. |
| `@opentelemetry/sdk-node` durch `sdk-trace-node` ersetzt | `NodeSDK` zieht Metrics-, Logs-, gRPC-, Protobuf-, Zipkin- und Prometheus-Exporter mit, die hier keiner nutzt. [tracing.js](service/src/tracing.js) baut jetzt einen `NodeTracerProvider` mit `BatchSpanProcessor` und OTLP-HTTP-Exporter. Die Resource-Detektoren (env, host, os, process) entsprechen den NodeSDK-Defaults, `OTEL_RESOURCE_ATTRIBUTES` und Sampler-Variablen wirken weiter. Die OTel-Pakete stehen auf der 2.x-Linie (stabil 2.12.2, experimentell 0.223.3), weil die 0.223.3-Pakete `core` exakt auf 2.12.2 pinnen. Mit anderen Versionen läge `core` doppelt im Image. Die Linie 0.303 und 3.x hängt von einem neuen Paket `@opentelemetry/sdk-trace` ab und hat noch keinen passenden `sdk-trace-node`. `@opentelemetry/api` bleibt auf 1.9, weil `resources` 2.12 `api` kleiner als 1.10 verlangt. Beim Bump stets `npm ls @opentelemetry/core` prüfen. |
| Distroless als Alternative | Das Image ist 141 MB kleiner als die UBI-Variante. Auf einem Node ohne gecachtes Image bestimmt der Pull die Startzeit des Pods, der Node-Prozess selbst braucht nur ~70 ms. |

Gemessen vorher und nachher, lokal auf x86_64:

| | vorher | nachher |
|---|---|---|
| Image Distroless | 285 MB | 273 MB |
| Image UBI10 | 414 MB | 414 MB (`node_modules` -12 MB, RPM-Layer +11 MB) |
| `node_modules` im Image | 60 MB, 7048 Dateien | 48 MB, 6762 Dateien |
| Start bis Module geladen, OTel aus | ~66 ms | ~70 ms (Messrauschen) |
| Start bis Module geladen, OTel an | ~137 ms | ~131 ms |

Der Node-Prozess selbst startet in ~70 ms, davon ~20 ms für Node ohne App.
Ein esbuild-Bundle habe ich getestet und
verworfen: Mit OTel aus startet es langsamer (82 statt 66 ms), weil das
3-MB-Bundle auch den nie geladenen OTel-Code parst, und Bundling kann die
Modul-Hooks der OTel-Instrumentierung brechen.

Die einzelnen Schritte beider Dockerfiles, ihre Unterschiede und die Build-Befehle erklärt
[service/service.md](service/service.md#dockerfile-schritt-für-schritt).

Ich habe beide Varianten lokal gebaut und mit `readOnlyRootFilesystem` via
`docker run --read-only --tmpfs /tmp` getestet, als `USER 1000:1000`, gegen
`/hello` und `/health/readiness` und auf sauberen `SIGTERM`-Shutdown mit
Exit-Code 0. Die UBI-Variante lief zusätzlich mit aktiviertem OTel gegen einen
lokalen OTLP-Empfänger. Die Spans kamen mit `service.name`, Host- und
Prozess-Attributen an, und ein eingehender `traceparent` wurde übernommen.

---

## Application- vs. Management-Port (`src/server.js`)

Wie im Java-Referenzprojekt laufen Health und Metrics auf einem eigenen Port,
8081. Der Kubernetes-`Service` in
[chart/templates/service.yaml](chart/templates/service.yaml) exponiert ihn
nicht. Probes und Prometheus erreichen ihn direkt an der Pod-IP, Prometheus
findet ihn über die Annotation `prometheus.io/port`. Mit dem Prometheus Operator übernimmt das ein `PodMonitor` ([podmonitor.yaml](chart/templates/podmonitor.yaml), `monitoring.podMonitor.enabled`).

Alle Endpunkte mit Port und Antwort listet
[service/service.md](service/service.md#anwendung).

`GET /llms.txt` auf dem Application-Port liefert eine Projektbeschreibung für LLMs als `text/plain`.
Die Quelle ist [service/src/llms.txt](service/src/llms.txt).

### Graceful Shutdown

Node läuft pro Prozess single-threaded. Anders als bei Tomcat oder Spring
muss kein Thread-Pool leerlaufen. Bei Pod-Terminierung passiert Folgendes:

1. Kubernetes nimmt den Pod aus den Endpoints und führt `preStop` aus. Das
   ist eine native `sleep`-Action mit `preStopSleepSeconds`, die ab
   Kubernetes 1.30 ohne Shell auskommt und deshalb auch im Distroless-Image
   funktioniert. Die paar Sekunden geben `kube-proxy` und Istio Zeit, den
   Wegfall des Pods zu verteilen, bevor er keinen Traffic mehr annimmt.
2. Kubernetes sendet `SIGTERM`. Der Handler in `src/server.js` setzt
   `readiness` sofort auf `DOWN` und ruft `server.close()` auf beiden
   HTTP-Servern auf. Neue Verbindungen lehnt Node ab, laufende Requests
   laufen zu Ende.
3. Hängt das Draining, erzwingt ein Timer nach `SHUTDOWN_TIMEOUT_MS`,
   Default 10 s, `process.exit(1)`. Der Wert muss unter
   `terminationGracePeriodSeconds` im Deployment liegen. Sonst schickt
   Kubernetes `SIGKILL`, bevor der Shutdown fertig ist.

---

## Node-/V8-Tuning (`nodeOptions`/`env` in `chart/values.yaml`)

| Einstellung | Begründung |
|---|---|
| `--max-old-space-size-percentage=60` | Entspricht `-XX:MaxRAMPercentage` der JVM. Node rechnet das Heap-Limit relativ zum cgroup-Memory-Limit, 60 % von 256Mi sind ~156 MB. Ändert sich `resources.limits.memory`, zieht der Heap mit. Mit dem früheren Absolutwert `--max-old-space-size=160` musste man beide Werte von Hand abgleichen, siehe [nodejs/node#57447](https://github.com/nodejs/node/issues/57447). Red Hat empfiehlt, das Heap-Flag ganz wegzulassen, weil V8 den Heap selbst aus dem cgroup-Limit ableitet ([Red Hat Developer](https://developers.redhat.com/articles/2025/10/10/nodejs-20-memory-management-containers)). Bei kleinen Limits geht das schief. Mit Node 24 unter 256Mi setzt V8 ohne Flag ein Heap-Limit von ~259 MB, also mehr als der Container hat. Der OOM-Killer beendet den Container, bevor V8 aufräumt. 60 % und nicht mehr, weil RSS auch Code, Stacks, Buffer und native Allocations außerhalb des V8-Heaps enthält. Prüfen mit `kubectl exec <pod> -- node -e "console.log(require('v8').getHeapStatistics().heap_size_limit/2**20)"`, bei Distroless mit `/nodejs/bin/node` statt `node`. |
| `--max-http-header-size=16384` | Setzt die maximale Größe eingehender HTTP-Header explizit auf den Default von 16 KiB. So ändert ein Node-Update das Verhalten nicht, und Node lehnt zu große Header selbst ab, statt sich auf den Ingress zu verlassen. |
| `UV_THREADPOOL_SIZE=4` | Größe des libuv-Thread-Pools für DNS-Lookups, Dateisystem und Crypto. Der Default ist 4. Explizit gesetzt, damit die Kopplung an `resources.limits.cpu` sichtbar bleibt. Mehr Threads als CPU-Zeit bringen bei diesem I/O-armen Hello-World keinen Durchsatz, nur Kontextwechsel. |
| `NODE_ENV=production` | Schaltet Dev-Verhalten in Node und in vielen npm-Paketen ab, etwa ausführliche Stacktraces und Debug-Logs. |
| `NODE_COMPILE_CACHE`, im Image gesetzt und nicht im Chart | Seit Node 22.1 schreibt Node mit dieser Variable den V8-Code-Cache auf Disk. Der nächste Prozessstart spart sich dann das Parsen und Kompilieren der Module. Der Dockerfile-Build erzeugt den Cache wie bei Spring AOT schon zur Build-Zeit per Warm-up-Lauf in der Runtime-Stage. Damit profitiert auch der erste Start eines neu geschedulten Pods. Lokal gemessen: 74 → 70 ms ohne OTel, 157 → 131 ms mit OTel, bei 2,5 MB mehr Image. Das Verzeichnis `.node-compile-cache` liegt neben `src` und gehört als einziges UID 1000. Der Cache hängt an Node-Version, Architektur, absoluten Pfaden und UID, deshalb läuft der Warm-up nach `USER 1000:1000`. Passt ein Eintrag nicht, verwirft Node ihn ohne Fehlermeldung. Zur Laufzeit ist das Verzeichnis wegen `readOnlyRootFilesystem` schreibgeschützt, Node liest dann nur. Im Chart nicht setzen. Ein Wert dort überschreibt das Image-ENV und zeigt auf einen leeren Cache. |

GC-Tuning wie bei der JVM gibt es hier nicht. Das Java-Referenzprojekt setzt
`-XX:+UseSerialGC`, V8 hat dagegen nur einen generationellen Collector ohne
austauschbare Strategie. Die einzigen Hebel sind das Heap-Limit über
`--max-old-space-size-percentage` und ein passendes
`resources.limits.memory`.

---

## Kubernetes-Chart (`chart/`)

Aufbau und Sicherheits- und Verfügbarkeits-Defaults folgen dem
Java-Referenzprojekt. Für Node weicht der Chart an drei Stellen ab.

- Es gibt keine `ConfigMap` und keine gemountete Config-Datei. Node-Apps
  lesen ihre Konfiguration üblicherweise aus Umgebungsvariablen, deshalb
  gehen alle Einstellungen über `env` und `nodeOptions` in `values.yaml`
  direkt ins Deployment.
- `terminationGracePeriodSeconds` und die Probe-Intervalle sind kürzer.
  Node startet und beendet sich meist in unter einer Sekunde, weil
  Classloading und JIT-Warmup wegfallen.
- `readOnlyRootFilesystem: true` bleibt. Ein `emptyDir` ist nur auf `/tmp`
  gemountet, für Abhängigkeiten, die dort temporäre Dateien schreiben.

Jedes Template, alle Values, die Helm-Befehle und den Zugriff über das Istio-Gateway erklärt
[chart/chart.md](chart/chart.md).
