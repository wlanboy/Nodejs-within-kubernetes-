# Node.js Hello World in Kubernetes

Minimaler Node.js-REST-Service mit `GET /hello` und `GET /cpu?key=...`.
Liveness, Readiness und Prometheus-Metriken laufen auf einem eigenen
Management-Port. Ziel sind wenig Speicher, wenig CPU und ein schneller Start
in Kubernetes. Der Service laeuft hinter einem Istio-Sidecar, aber genauso
lokal.

## Deploy

```bash
kubectl create namespace nodejs-hello-world
kubectl label namespace nodejs-hello-world istio-injection=enabled

docker build -t wlanboy/nodejs-hello-world:latest service/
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
Versions-Bumps lokal bauen und testen kann. In Produktion gehoert ein
gepinnter Tag wie `1.0.0` oder ein Image-Digest hin. Dann sind Rollouts
reproduzierbar, Nodes haengen nicht an einem alten gecachten `latest`, und
`helm upgrade` mit neuem Tag loest den Rollout selbst aus. Der
`rollout restart` oben entfaellt dann.

---

## Docker-Image

Es gibt zwei Dockerfiles. Beide laufen als `USER 1000:1000`, exponieren
dieselben Ports und starten Node mit denselben Argumenten. Sie unterscheiden
sich im Basis-Image und damit im `WORKDIR`.

| Datei | Basis-Image der Runtime-Stage | Wann verwenden |
|---|---|---|
| [`service/Dockerfile`](service/Dockerfile), der Default. `docker build service/` und die CI in [dockerpublish.yml](.github/workflows/dockerpublish.yml) bauen dieses. | Red Hat UBI10, `registry.access.redhat.com/ubi10/nodejs-24-minimal` | Fuer OpenShift, bei bestehendem RHEL-Support-Vertrag oder wenn CVE-Patching durch Red Hat und Compliance-Nachweise mehr zaehlen als Image-Groesse. Hat `bash` und Coreutils an Bord. |
| [`service/Dockerfile-Distroless`](service/Dockerfile-Distroless), gebaut mit `docker build -f service/Dockerfile-Distroless -t ... service/` | [Google Distroless](https://github.com/GoogleContainerTools/distroless), `gcr.io/distroless/nodejs24-debian13:nonroot` | Wenn kleine Angriffsflaeche und Image-Groesse Vorrang haben und kein RHEL-Support noetig ist. Das Image hat keine Shell, `kubectl exec ... sh` geht also nicht. |

Beide bauen zweistufig. Eine Builder-Stage fuehrt `npm ci` aus, die
Runtime-Stage kopiert nur `node_modules`, `package.json` und `src` und
erzeugt danach den V8-Compile-Cache.

### `service/Dockerfile` (UBI10, Default)

| Entscheidung | Begruendung |
|---|---|
| Zweistufiger Build, `deps` und Runtime | `npm ci --omit=dev` laeuft in einer eigenen Stage. Solange sich `package.json` und `package-lock.json` nicht aendern, greift das Layer-Caching, und eine Aenderung am Quellcode loest kein neues `npm ci` aus. |
| `registry.access.redhat.com/ubi10/nodejs-24` als Builder-Stage `deps` | Volles Builder-Image mit `npm` und Build-Toolchain auf RHEL 10 mit glibc. `--mount=type=cache,target=/opt/app-root/src/.npm,uid=1001,gid=0` legt den npm-Cache in einen BuildKit-Cache-Mount, passend zum Default-User UID 1001 dieses Images. |
| `registry.access.redhat.com/ubi10/nodejs-24-minimal` als Runtime-Stage | Dieselbe RHEL-10-Basis wie der Builder, aber ohne die s2i- und Build-Tools. `bash` und Coreutils sind noch da. Die Angriffsflaeche ist groesser als bei `Dockerfile-Distroless`, dafuer kann man per `kubectl exec ... bash` debuggen, und Red Hat patcht die Basis-Libraries. |
| `WORKDIR /opt/app-root/src` statt `/app` | Der Default-User des Images hat UID 1001 und nach OpenShift-"arbitrary uid"-Konvention GID 0. Er koennte `/app` nicht anlegen, weil `/` nicht gruppen-beschreibbar ist. `/opt/app-root/src` ist im Image schon fuer GID 0 beschreibbar. |
| `COPY --chown=1000:1000 ...` | Das Image nutzt UID 1001 und GID 0. Der Build setzt den Besitz auf 1000:1000, passend zu `runAsUser` und `fsGroup` im Pod-SecurityContext in [chart/values.yaml](chart/values.yaml). |
| `USER 1000:1000`, numerisch | Ueberschreibt den Default-User UID 1001 aus demselben Grund. |
| Eigenes `ENTRYPOINT` statt des s2i-Wrappers `container-entrypoint` | Der Wrapper im Basis-Image reicht nur per `exec` durch. Das stoert PID 1 und Signal-Handling nicht, ist fuer einen Build ohne s2i aber ueberfluessig. `ENTRYPOINT ["node", "--import", "./src/tracing.js", "src/server.js"]` sagt direkt, was laeuft. `--import` laedt `tracing.js` vor `server.js`, damit die OTel-HTTP-Instrumentation das `http`-Modul patcht, bevor `server.js` es importiert. |
| `EXPOSE 8080 8081` | Application-Port 8080 und Management-Port 8081 sind getrennt, siehe unten. |

### `service/Dockerfile-Distroless` (Alternative)

| Entscheidung | Begruendung |
|---|---|
| `node:24-slim` als Builder-Stage `deps` statt `node:24-alpine` | Alpine nutzt musl statt glibc, und native npm-Addons machen damit gern Aerger. `slim` basiert auf Debian mit glibc und ist trotzdem deutlich kleiner als das volle `node:24`-Image, weil Build-Toolchain und Doku fehlen. |
| `gcr.io/distroless/nodejs24-debian13:nonroot` als Runtime-Stage | Enthaelt nur die Node-Runtime und die noetigen System-Libraries. Keine Shell, kein Paketmanager, keine Coreutils. Gemessene Basis-Groessen: ~214 MB Distroless, ~332 MB `node:24-slim`, ~343 MB `ubi10/nodejs-24-minimal`. Der Preis ist, dass `kubectl exec ... sh` nicht mehr geht. Zum Debuggen lokal kurz auf den Tag `:debug-nonroot` wechseln oder `kubectl debug` mit einem Ephemeral-Container nutzen. |
| `COPY --chown=1000:1000 ...` statt `RUN chown -R node:node /app` | Ohne Shell gibt es im finalen Image kein `chown`. BuildKit setzt den Besitz per `--chown` direkt beim `COPY`. |
| `USER 1000:1000`, numerisch | Das Distroless-Image nutzt den User `nonroot` mit UID und GID 65532. 1000:1000 passt zu `runAsUser` und `fsGroup` im Pod-SecurityContext in [chart/values.yaml](chart/values.yaml) und zum Besitz aus `COPY --chown`. Numerisch klappt das auch ohne Eintrag in `/etc/passwd`. |
| `CMD` statt eigenem `ENTRYPOINT` | Das Distroless-Image setzt `ENTRYPOINT` schon auf die eingebettete Node-Binary. Node laeuft damit direkt als PID 1 und bekommt `SIGTERM` ohne Shell-Wrapper. `CMD ["--import", "./src/tracing.js", "src/server.js"]` liefert nur die Argumente. |

Ich habe beide Varianten lokal gebaut und getestet: mit
`readOnlyRootFilesystem` via `docker run --read-only --tmpfs /tmp`, gegen
`/health/readiness`, als `USER 1000:1000` und auf sauberen
`SIGTERM`-Shutdown mit Exit-Code 0.

---

## Application- vs. Management-Port (`src/server.js`)

Wie im Java-Referenzprojekt laufen Health und Metrics auf einem eigenen Port,
8081. Der Kubernetes-`Service` in
[chart/templates/service.yaml](chart/templates/service.yaml) exponiert ihn
nicht. Probes und Prometheus erreichen ihn direkt an der Pod-IP, Prometheus
findet ihn ueber die Annotation `prometheus.io/port`.

| Endpoint | Port | Zweck |
|---|---|---|
| `GET /hello` | 8080 | Zaehlt einen Counter hoch, analog `HelloController#hello` |
| `GET /cpu?key=...` | 8080 | Idempotency-Key-Pattern. Derselbe `key` liefert immer denselben, einmal vergebenen Wert. |
| `GET /health/liveness` | 8081 | Immer `200`, solange der Event-Loop laeuft. Bleibt auch waehrend des Shutdowns `UP`, sonst wuerde Kubernetes einen Pod per Liveness-Kill beenden, der ohnehin gerade herunterfaehrt. |
| `GET /health/readiness` | 8081 | `200`, sobald beide Server lauschen. Wechselt auf `503`, sobald `SIGTERM` oder `SIGINT` ankommt. Der Endpoint-Controller schickt dann keinen neuen Traffic mehr. |
| `GET /metrics` | 8081 | Prometheus-Textformat via `prom-client`, Default-Node-Metriken plus `nodejs_hello_world_hello_requests_total` |

### Graceful Shutdown

Node laeuft pro Prozess single-threaded. Anders als bei Tomcat oder Spring
muss kein Thread-Pool leerlaufen. Bei Pod-Terminierung passiert Folgendes:

1. Kubernetes nimmt den Pod aus den Endpoints und fuehrt `preStop` aus. Das
   ist eine native `sleep`-Action mit `preStopSleepSeconds`, die ab
   Kubernetes 1.30 ohne Shell auskommt und deshalb auch im Distroless-Image
   funktioniert. Die paar Sekunden geben `kube-proxy` und Istio Zeit, den
   Wegfall des Pods zu verteilen, bevor er keinen Traffic mehr annimmt.
2. Kubernetes sendet `SIGTERM`. Der Handler in `src/server.js` setzt
   `readiness` sofort auf `DOWN` und ruft `server.close()` auf beiden
   HTTP-Servern auf. Neue Verbindungen lehnt Node ab, laufende Requests
   laufen zu Ende.
3. Haengt das Draining, erzwingt ein Timer nach `SHUTDOWN_TIMEOUT_MS`,
   Default 10 s, `process.exit(1)`. Der Wert muss unter
   `terminationGracePeriodSeconds` im Deployment liegen. Sonst schickt
   Kubernetes `SIGKILL`, bevor der Shutdown fertig ist.

---

## Node-/V8-Tuning (`nodeOptions`/`env` in `chart/values.yaml`)

| Einstellung | Begruendung |
|---|---|
| `--max-old-space-size-percentage=60` | Entspricht `-XX:MaxRAMPercentage` der JVM. Node rechnet das Heap-Limit relativ zum cgroup-Memory-Limit, 60 % von 256Mi sind ~156 MB. Aendert sich `resources.limits.memory`, zieht der Heap mit. Mit dem frueheren Absolutwert `--max-old-space-size=160` musste man beide Werte von Hand abgleichen, siehe [nodejs/node#57447](https://github.com/nodejs/node/issues/57447). Red Hat empfiehlt, das Heap-Flag ganz wegzulassen, weil V8 den Heap selbst aus dem cgroup-Limit ableitet ([Red Hat Developer](https://developers.redhat.com/articles/2025/10/10/nodejs-20-memory-management-containers)). Bei kleinen Limits geht das schief. Mit Node 24 unter 256Mi setzt V8 ohne Flag ein Heap-Limit von ~259 MB, also mehr als der Container hat. Der OOM-Killer beendet den Container, bevor V8 aufraeumt. 60 % und nicht mehr, weil RSS auch Code, Stacks, Buffer und native Allocations ausserhalb des V8-Heaps enthaelt. Pruefen mit `kubectl exec <pod> -- node -e "console.log(require('v8').getHeapStatistics().heap_size_limit/2**20)"`, bei Distroless mit `/nodejs/bin/node` statt `node`. |
| `--max-http-header-size=16384` | Setzt die maximale Groesse eingehender HTTP-Header explizit auf den Default von 16 KiB. So aendert ein Node-Update das Verhalten nicht, und Node lehnt zu grosse Header selbst ab, statt sich auf den Ingress zu verlassen. |
| `UV_THREADPOOL_SIZE=4` | Groesse des libuv-Thread-Pools fuer DNS-Lookups, Dateisystem und Crypto. Der Default ist 4. Explizit gesetzt, damit die Kopplung an `resources.limits.cpu` sichtbar bleibt. Mehr Threads als CPU-Zeit bringen bei diesem I/O-armen Hello-World keinen Durchsatz, nur Kontextwechsel. |
| `NODE_ENV=production` | Schaltet Dev-Verhalten in Node und in vielen npm-Paketen ab, etwa ausfuehrliche Stacktraces und Debug-Logs. |
| `NODE_COMPILE_CACHE`, im Image gesetzt und nicht im Chart | Seit Node 22.1 schreibt Node mit dieser Variable den V8-Code-Cache auf Disk. Der naechste Prozessstart spart sich dann das Parsen und Kompilieren der Module. Der Dockerfile-Build erzeugt den Cache wie bei Spring AOT schon zur Build-Zeit per Warm-up-Lauf in der Runtime-Stage. Damit profitiert auch der erste Start eines neu geschedulten Pods. Lokal gemessen: 97 → 76 ms ohne OTel, 202 → 173 ms mit OTel, bei 2,5 MB mehr Image. Der Cache haengt an Node-Version, Architektur, absoluten Pfaden und UID, deshalb laeuft der Warm-up nach `USER 1000:1000`. Passt ein Eintrag nicht, verwirft Node ihn ohne Fehlermeldung. Zur Laufzeit ist das Verzeichnis wegen `readOnlyRootFilesystem` schreibgeschuetzt, Node liest dann nur. Im Chart nicht setzen. Ein Wert dort ueberschreibt das Image-ENV und zeigt auf einen leeren Cache. |

GC-Tuning wie bei der JVM gibt es hier nicht. Das Java-Referenzprojekt setzt
`-XX:+UseSerialGC`, V8 hat dagegen nur einen generationellen Collector ohne
austauschbare Strategie. Die einzigen Hebel sind das Heap-Limit ueber
`--max-old-space-size-percentage` und ein passendes
`resources.limits.memory`.

---

## Kubernetes-Chart (`chart/`)

Aufbau und Sicherheits- und Verfuegbarkeits-Defaults folgen dem
Java-Referenzprojekt. Fuer Node weicht der Chart an drei Stellen ab.

- Es gibt keine `ConfigMap` und keine gemountete Config-Datei. Node-Apps
  lesen ihre Konfiguration ueblicherweise aus Umgebungsvariablen, deshalb
  gehen alle Einstellungen ueber `env` und `nodeOptions` in `values.yaml`
  direkt ins Deployment.
- `terminationGracePeriodSeconds` und die Probe-Intervalle sind kuerzer.
  Node startet und beendet sich meist in unter einer Sekunde, weil
  Classloading und JIT-Warmup wegfallen.
- `readOnlyRootFilesystem: true` bleibt. Ein `emptyDir` ist nur auf `/tmp`
  gemountet, fuer Abhaengigkeiten, die dort temporaere Dateien schreiben.

| Ressource | Zweck |
|---|---|
| `templates/deployment.yaml` | Deployment mit RollingUpdate `maxUnavailable: 0`, Pod-AntiAffinity ueber Nodes, non-root `securityContext` fuer Pod und Container, Startup-, Readiness- und Liveness-Probes gegen den Management-Port, `preStop`-Sleep, Requests und Limits. |
| `templates/service.yaml` | `ClusterIP`-Service, der nur den Application-Port 8080 exponiert. Der Management-Port bleibt aussen vor. |
| `templates/poddisruptionbudget.yaml` | Begrenzt gleichzeitige freiwillige Disruptions wie Node-Drain oder Autoscaler-Downscale. Gegen Crashes und OOM-Kills hilft es nicht. |
| `templates/gateway.yaml` | Istio `Gateway`, nur bei `istio.gateway.enabled: true`. Bindet den vorhandenen `istio-ingressgateway`-Service per `spec.selector` an den Hostnamen aus `istio.host`. |
| `templates/virtualservice.yaml` | Istio `VirtualService`, routet Traffic fuer `istio.host` vom Gateway auf den Application-Port des `Service`. |

### Zugriff ueber den Istio Ingress Gateway

`istio.host` steht per Default auf `nodejs-hello-world.localhost`. Die meisten
Resolver loesen diese TLD nach RFC 6761 auf `127.0.0.1` auf, ein Eintrag in
`/etc/hosts` ist nicht noetig:

```bash
curl http://nodejs-hello-world.localhost:80/hello
```
