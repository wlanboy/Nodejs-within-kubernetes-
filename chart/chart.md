# Helm-Chart nodejs-hello-world

Diese Datei erklärt das Helm-Chart in `chart/`, das den Node.js-Service mit zwei Replicas und
optional mit Istio-Gateway deployt. Sie geht `Chart.yaml`, `values.yaml` und jedes Template durch,
beschreibt Probes, Ressourcen und das PodDisruptionBudget und listet die Befehle für Install,
Upgrade und Rollback.

Die Begründungen für Node-Flags und Shutdown stehen in der [readme](../readme.md). Der Aufbau dieser
Datei folgt `chart/chart.md` im Java-Referenzprojekt.

## Dateien im Überblick

| Datei | Inhalt |
|---|---|
| [Chart.yaml](Chart.yaml) | Name, Typ und Versionen des Charts |
| [values.yaml](values.yaml) | alle einstellbaren Werte, inklusive Umgebung, Node-Flags und Istio |
| [templates/_helpers.tpl](templates/_helpers.tpl) | Namens- und Label-Helfer |
| [templates/deployment.yaml](templates/deployment.yaml) | Deployment mit Probes, Security-Context, Ressourcen und `/tmp`-Volume |
| [templates/service.yaml](templates/service.yaml) | `ClusterIP`-Service auf den App-Port |
| [templates/gateway.yaml](templates/gateway.yaml) | Istio `Gateway`, abschaltbar |
| [templates/virtualservice.yaml](templates/virtualservice.yaml) | Istio `VirtualService`, abschaltbar |
| [templates/poddisruptionbudget.yaml](templates/poddisruptionbudget.yaml) | PodDisruptionBudget, abschaltbar |
| [templates/podmonitor.yaml](templates/podmonitor.yaml) | Prometheus-Operator-`PodMonitor`, standardmäßig aus |
| [templates/NOTES.txt](templates/NOTES.txt) | Ausgabe nach `helm install` und `helm upgrade` |
| [.helmignore](.helmignore) | schließt `.git/`, `.gitignore` und Editor-Backups vom Paket aus |

Eine ConfigMap gibt es nicht. Die App liest ihre Konfiguration aus Umgebungsvariablen, und das
Chart setzt sie direkt im Deployment.

## Chart.yaml

Das Chart heißt `nodejs-hello-world`, hat `type: application` und `apiVersion: v2` (Helm 3). Die
Chart-Version ist `0.1.0`, die `appVersion` ist `"1.0.0"`. Kein Template verwendet die
`appVersion`. Den Image-Tag bestimmt `image.tag`.

## values.yaml

### Name und Replicas

| Wert | Default | Wirkung |
|---|---|---|
| `nameOverride` | `""` | ersetzt den Chart-Namen im Ressourcennamen |
| `fullnameOverride` | `""` | ersetzt den kompletten Ressourcennamen |
| `replicaCount` | `2` | Anzahl der Pods |

Ohne Override heißen alle Ressourcen `nodejs-hello-world`. Der Release-Name geht nicht in den
Namen ein. Zwei Releases dieses Charts im selben Namespace kollidieren deshalb.

### Image

| Wert | Default |
|---|---|
| `image.repository` | `wlanboy/nodejs-hello-world` |
| `image.tag` | `latest` |
| `image.pullPolicy` | `Always` |

Mit `Always` zieht jeder neue Pod das Image aus der Registry. Ein `helm upgrade` mit unverändertem
`latest` rendert aber dasselbe Manifest und startet keinen Rollout. Nach einem neuen Push braucht es
deshalb `kubectl rollout restart`, siehe [Upgrade](#upgrade).

### Pod-Annotations

| Annotation | Wert | Wirkung |
|---|---|---|
| `prometheus.io/scrape` | `"true"` | Prometheus scrapt den Pod |
| `prometheus.io/port` | `"8081"` | Scrape-Port ist der Management-Port |
| `prometheus.io/path` | `/metrics` | Pfad des Metrik-Endpunkts |

Die Annotations gelten für ein Prometheus ohne Operator. Mit dem Prometheus Operator gibt es
stattdessen den [PodMonitor](#podmonitoryaml). Dann `podAnnotations: {}` setzen, sonst scrapen beide.

### Monitoring

| Wert | Default | Wirkung |
|---|---|---|
| `monitoring.podMonitor.enabled` | `false` | rendert einen `PodMonitor`, braucht die CRD `monitoring.coreos.com/v1` |
| `monitoring.podMonitor.interval` | `30s` | Scrape-Intervall |
| `monitoring.podMonitor.scrapeTimeout` | `10s` | Timeout pro Scrape |
| `monitoring.podMonitor.labels` | `{}` | zusätzliche Labels, müssen zum `podMonitorSelector` der Prometheus-Instanz passen, z. B. `release: kube-prometheus-stack` |

Istio-Annotations wie `sidecar.istio.io/nativeSidecar` setzt dieses Chart nicht.

### Pod-Einstellungen und Security-Context

| Wert | Default | Wirkung |
|---|---|---|
| `terminationGracePeriodSeconds` | `15` | Zeit bis SIGKILL. Node muss keinen Thread-Pool leerlaufen lassen. |
| `automountServiceAccountToken` | `false` | kein Kubernetes-API-Token im Pod |
| `podAntiAffinity.enabled` | `true` | verteilt die Replicas auf verschiedene Nodes |
| `podAntiAffinity.weight` | `100` | Gewicht der `preferred`-Regel |
| `podSecurityContext` | `runAsNonRoot`, `runAsUser: 1000`, `fsGroup: 1000`, `seccompProfile: RuntimeDefault` | UID 1000 ist der `USER` aus beiden Dockerfiles |
| `containerSecurityContext` | `allowPrivilegeEscalation: false`, `readOnlyRootFilesystem: true`, `runAsNonRoot: true`, `capabilities.drop: ["ALL"]` | Grundhärtung des Containers |

### Service und Ports

| Wert | Default | Wirkung |
|---|---|---|
| `service.type` | `ClusterIP` | nur clusterintern erreichbar |
| `service.port` | `80` | Port des Service |
| `ports.http` | `8080` | Container-Port der App, als `PORT` an die App übergeben |
| `ports.management` | `8081` | Container-Port für Health und Metriken, als `MANAGEMENT_PORT` übergeben |

Die App liest beide Ports aus der Umgebung, deshalb lassen sie sich hier wirklich ändern. Die
Annotation `prometheus.io/port` steht allerdings fest auf `"8081"` und muss dann mitgeändert werden. Der `PodMonitor` folgt `ports.management` automatisch, weil er den Port über seinen Namen anspricht.

### Istio

| Wert | Default | Wirkung |
|---|---|---|
| `istio.gateway.enabled` | `true` | rendert `Gateway` und `VirtualService` |
| `istio.gateway.selector` | `istio: ingressgateway` | Label der Ingress-Gateway-Pods, an die sich das `Gateway` bindet |
| `istio.host` | `nodejs-hello-world.localhost` | Hostname für `Gateway` und `VirtualService` |

Laut Kommentar in `values.yaml` läuft der Service `istio-ingressgateway` im Namespace
`istio-ingress`. Ohne Istio im Cluster muss `istio.gateway.enabled` auf `false` stehen, sonst scheitert
die Installation an den unbekannten Ressourcentypen.

### Umgebung und Node-Flags

`env` wird im Deployment zu Umgebungsvariablen:

| Variable | Wert | Wirkung |
|---|---|---|
| `TZ` | `Europe/Berlin` | Zeitzone |
| `NODE_ENV` | `production` | schaltet Dev-Verhalten in Node und npm-Paketen ab |
| `UV_THREADPOOL_SIZE` | `4` | libuv-Thread-Pool für DNS, Dateisystem und Crypto, gleich dem Default |
| `LOG_LEVEL` | `info` | Log-Level von pino |
| `KEEP_ALIVE_TIMEOUT_MS` | `65000` | muss über dem Idle-Timeout des Envoy-Sidecars liegen, sonst gibt es sporadische RSTs |
| `HEADERS_TIMEOUT_MS` | `66000` | muss über `KEEP_ALIVE_TIMEOUT_MS` liegen |
| `OTEL_SDK_DISABLED` | `true` | Tracing aus. Ohne otel-collector füllen fehlgeschlagene Exporte sonst die Logs. |
| `OTEL_SERVICE_NAME` | `nodejs-hello-world` | `service.name` der Spans |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://otel-collector.observability.svc.cluster.local:4318` | OTLP/HTTP-Ziel, nur bei `OTEL_SDK_DISABLED=false` relevant |

`NODE_COMPILE_CACHE` fehlt absichtlich. Das Image setzt die Variable auf den Cache, der beim Build
entsteht. Ein Wert hier würde das Image-ENV überschreiben und auf einen leeren Cache zeigen.

`nodeOptions` landet als `NODE_OPTIONS` im Container:

```
--max-old-space-size-percentage=60 --max-http-header-size=16384
```

60 % von 256Mi sind etwa 156 MB Heap. Ändert sich `resources.limits.memory`, zieht der Heap mit.
Ohne das Flag setzt V8 unter 256Mi mit Node 24 ein Heap-Limit von etwa 259 MB, also mehr, als der
Container hat. Die ausführliche Begründung steht in der readme unter
[Node-/V8-Tuning](../readme.md#node-v8-tuning-nodeoptionsenv-in-chartvaluesyaml).

### Ressourcen, Probes und Shutdown

`resources`, `startupProbe`, `readinessProbe` und `livenessProbe` beschreiben die Abschnitte
[Probes](#probes) und [Ressourcen](#ressourcen). Dazu kommt `preStopSleepSeconds: 3`, die Wartezeit
vor SIGTERM. Eine Grenze für `/tmp` wie `tmpSizeLimit` im Java-Chart gibt es nicht.

### PDB-Werte

`podDisruptionBudget` hat die Felder `enabled: true` und `minAvailable: 1`. Details stehen unter
[PodDisruptionBudget](#poddisruptionbudget).

## Templates

### _helpers.tpl

| Helfer | Ergebnis |
|---|---|
| `nodejs-hello-world.name` | Chart-Name, auf 63 Zeichen gekürzt |
| `nodejs-hello-world.fullname` | `fullnameOverride`, sonst `nameOverride`, sonst der Chart-Name, jeweils auf 63 Zeichen gekürzt |
| `nodejs-hello-world.selectorLabels` | nur `app: <fullname>` |
| `nodejs-hello-world.labels` | identisch mit `selectorLabels` |

Labels und Selector bestehen nur aus `app`. Die Standard-Labels `app.kubernetes.io/*` und
`helm.sh/chart` fehlen.

### deployment.yaml

Das Template baut das Deployment in dieser Reihenfolge auf:

1. `replicas` aus `replicaCount` und die Strategie `RollingUpdate` mit `maxUnavailable: 0` und
   `maxSurge: 1`. Während eines Rollouts fehlt kein Pod, kurzzeitig läuft ein dritter.
2. Im Pod-Template die `podAnnotations`, nur wenn welche gesetzt sind.
3. `terminationGracePeriodSeconds`, `automountServiceAccountToken` und, falls aktiviert, die
   `podAntiAffinity` als `preferredDuringSchedulingIgnoredDuringExecution` mit
   `topologyKey: kubernetes.io/hostname`.
4. Der Pod-Security-Context aus `podSecurityContext`.
5. Ein Container mit dem Namen `nodejs-hello-world` (der `fullname`), Image aus `image.repository`
   und `image.tag`, den Ports `http` und `management` und dem Container-Security-Context.
6. Die Umgebung. Jeder Eintrag aus `env` wird zu einer Variable, danach kommen `PORT` und
   `MANAGEMENT_PORT` aus `ports` und `NODE_OPTIONS` mit dem getrimmten Inhalt von `nodeOptions`.
7. Startup-, Readiness- und Liveness-Probe als `httpGet` mit Pfad und Port aus den Values.
8. `lifecycle.preStop.sleep.seconds` aus `preStopSleepSeconds`. Die native Sleep-Action braucht
   keine Shell und funktioniert deshalb auch im Distroless-Image.
9. `resources` aus den Values.
10. Ein Volume `tmp` als `emptyDir` ohne Größenlimit unter `/tmp`.

`/tmp` ist wegen `readOnlyRootFilesystem` das einzige beschreibbare Verzeichnis. Es ist für
Abhängigkeiten gedacht, die dort temporäre Dateien schreiben.

Eine Checksum-Annotation braucht das Chart nicht. Jede Änderung an `env` oder `nodeOptions` ändert
das Pod-Template direkt, und `helm upgrade` rollt neue Pods aus.

### service.yaml

Ein Service vom Typ `service.type` mit dem Selector `app: nodejs-hello-world`. Er hat genau einen
Port `http`, der `service.port` (80) auf den benannten Container-Port `http` (8080) weiterleitet. Der
Management-Port 8081 fehlt absichtlich. Health und Metriken sind damit über den Service und über
Istio nicht erreichbar, Probes und Prometheus gehen direkt an die Pod-IP.

### gateway.yaml

Helm rendert das Template nur bei `istio.gateway.enabled: true`. Es erzeugt ein `Gateway` der API
`networking.istio.io/v1` mit dem Selector aus `istio.gateway.selector` und einem Server auf Port 80,
Protokoll `HTTP`, für den Host aus `istio.host`.

### virtualservice.yaml

Auch dieses Template rendert Helm nur bei `istio.gateway.enabled: true`. Der `VirtualService` gilt für `istio.host`, hängt
am `Gateway` mit dem Namen `nodejs-hello-world` und leitet allen HTTP-Traffic an den Service
`nodejs-hello-world` auf Port `service.port` weiter.

### poddisruptionbudget.yaml

Helm rendert das PDB nur bei `podDisruptionBudget.enabled: true`. Es setzt `minAvailable` und den
Selector aus dem Deployment.

### podmonitor.yaml

Helm rendert den `PodMonitor` nur bei `monitoring.podMonitor.enabled: true`. Er wählt die Pods über
die Selector-Labels und scrapt den benannten Container-Port `management` auf `/metrics`. Ein
`ServiceMonitor` käme nicht in Frage, weil der Service den Management-Port nicht exponiert.

### NOTES.txt

Nach `helm install` und `helm upgrade` gibt Helm den Namespace aus, den Befehl für
`kubectl rollout status` und einen Port-Forward auf den Service
(`kubectl port-forward svc/nodejs-hello-world 8080:80`).

## Probes

Alle drei Probes fragen den Management-Port `management` (8081) ab.

| Probe | Pfad | Takt | Timeout | Schwelle |
|---|---|---|---|---|
| `startupProbe` | `/health/readiness` | jede Sekunde | 2 s | 15 Fehlschläge |
| `readinessProbe` | `/health/readiness` | alle 5 s, kein Delay | 2 s | 3 Fehlschläge |
| `livenessProbe` | `/health/liveness` | alle 10 s, kein Delay | 2 s | 3 Fehlschläge |

Die Startup-Probe gibt dem Pod 15 × 1 s = 15 s zum Starten. Node startet laut Kommentar in
`values.yaml` meist in unter einer Sekunde, die kurzen Intervalle bringen den Pod deshalb schnell in
den Traffic. Solange die Startup-Probe nicht erfolgreich war, laufen Readiness und Liveness nicht.

`/health/readiness` antwortet mit 503, sobald die App `SIGTERM` bekommt. Kubernetes nimmt den Pod
dann aus den Endpoints. `/health/liveness` bleibt auch während des Shutdowns bei 200, damit
Kubernetes einen Pod nicht per Liveness-Kill beendet, der ohnehin herunterfährt.

Der Shutdown passt in die Grace Period. `preStopSleepSeconds` (3 s) plus `SHUTDOWN_TIMEOUT_MS` (im
Code 10 s, im Chart nicht gesetzt) ergeben 13 s und liegen unter
`terminationGracePeriodSeconds: 15`.

## Ressourcen

| | Request | Limit |
|---|---|---|
| CPU | `50m` | `250m` |
| Speicher | `96Mi` | `256Mi` |
| `ephemeral-storage` | `64Mi` | `128Mi` |

Der Heap folgt dem Speicher-Limit über `--max-old-space-size-percentage=60`. 60 % und nicht mehr,
weil der RSS auch Code, Stacks, Buffer und native Allocations außerhalb des V8-Heaps enthält.
`UV_THREADPOOL_SIZE` ist explizit gesetzt, damit die Kopplung an `resources.limits.cpu` sichtbar
bleibt. Mehr Threads als CPU-Zeit bringen bei diesem Service keinen Durchsatz.

## PodDisruptionBudget

Das PDB mit `minAvailable: 1` sorgt dafür, dass bei einem Node-Drain, einem Downscale des
Autoscalers oder `kubectl evict` immer mindestens ein Pod läuft. Gegen Crashes und OOM-Kills hilft
es nicht, dafür sorgt die Pod-AntiAffinity über mehrere Nodes.

`minAvailable` muss kleiner als `replicaCount` sein. Bei `replicaCount: 1` und `minAvailable: 1`
blockiert das Budget jede freiwillige Disruption. In diesem Fall gehört
`podDisruptionBudget.enabled` auf `false`, oder es laufen mehr Replicas.

`unhealthyPodEvictionPolicy` setzt dieses Chart nicht, es gilt der Kubernetes-Default.

## Installieren und aktualisieren

Die Beispiele nutzen Release-Name und Namespace `nodejs-hello-world` wie die readme.

### Vorbereitung

```bash
docker build -f service/Dockerfile -t wlanboy/nodejs-hello-world:latest service/

helm lint chart
helm template nodejs-hello-world chart
```

Für den Istio-Sidecar braucht der Namespace das Label `istio-injection=enabled`:

```bash
kubectl create namespace nodejs-hello-world
kubectl label namespace nodejs-hello-world istio-injection=enabled
```

### Install

```bash
helm install nodejs-hello-world chart --namespace nodejs-hello-world
helm status nodejs-hello-world --namespace nodejs-hello-world
```

Einzelne Werte lassen sich per `--set` oder mit einer eigenen Values-Datei ändern:

```bash
helm install nodejs-hello-world chart --namespace nodejs-hello-world \
  --set image.tag=1.0.0 \
  --set istio.gateway.enabled=false

helm install nodejs-hello-world chart --namespace nodejs-hello-world -f my-values.yaml
```

### Upgrade

```bash
helm upgrade nodejs-hello-world chart --namespace nodejs-hello-world
# oder Install und Upgrade in einem Schritt
helm upgrade --install nodejs-hello-world chart --namespace nodejs-hello-world

kubectl rollout status -n nodejs-hello-world deployment/nodejs-hello-world
```

Mit dem Plugin `helm-diff` zeigt `helm diff upgrade nodejs-hello-world chart --namespace nodejs-hello-world`
vorher die Änderungen.

Hat sich nur das Image unter `latest` geändert, sieht `helm upgrade` keinen Unterschied. Neue Pods
erzwingt dann ein Rollout-Restart, und wegen `pullPolicy: Always` ziehen sie das neue Image:

```bash
kubectl rollout restart -n nodejs-hello-world deployment/nodejs-hello-world
kubectl rollout status -n nodejs-hello-world deployment/nodejs-hello-world
```

Mit einem festen Tag wie `1.0.0` oder einem Digest löst `helm upgrade` den Rollout selbst aus, und
der Restart entfällt.

### Zugriff über das Istio-Gateway

Die meisten Resolver lösen die TLD `.localhost` nach RFC 6761 auf `127.0.0.1` auf. Für den
Default-Host `nodejs-hello-world.localhost` braucht es deshalb keinen Eintrag in `/etc/hosts`:

```bash
curl http://nodejs-hello-world.localhost:80/hello
```

Ohne Gateway geht es per Port-Forward auf den Service:

```bash
kubectl port-forward -n nodejs-hello-world svc/nodejs-hello-world 8080:80
curl http://localhost:8080/hello
```

## Status, Rollback und Deinstallation

```bash
helm status nodejs-hello-world --namespace nodejs-hello-world
helm get values nodejs-hello-world --namespace nodejs-hello-world
helm history nodejs-hello-world --namespace nodejs-hello-world
kubectl get pods,deploy,svc,pdb -n nodejs-hello-world -l app=nodejs-hello-world

helm rollback nodejs-hello-world <REVISION> --namespace nodejs-hello-world

helm uninstall nodejs-hello-world --namespace nodejs-hello-world
```

## Unterschiede zum Java-Chart

Aufbau, Strategie, Security-Context und PDB folgen dem Chart im Java-Referenzprojekt. Abweichungen
gibt es an diesen Stellen:

| | Node-Chart | Java-Chart |
|---|---|---|
| Konfiguration | Umgebungsvariablen aus `env` | ConfigMap mit `application.properties`, gemountet nach `/config` |
| Rollout bei Konfigurationsänderung | über das geänderte Pod-Template | über die Annotation `checksum/config` |
| Laufzeit-Flags | `nodeOptions` als `NODE_OPTIONS` | `javaOpts` als `JAVA_TOOL_OPTIONS` |
| UID | 1000 | 185 |
| `terminationGracePeriodSeconds` | `15` | `40` |
| `preStopSleepSeconds` | `3` | `5` |
| Startup-Budget | 15 × 1 s | 30 × 2 s |
| Probe-Timeout | 2 s | 5 s |
| Requests und Limits | `50m`/`96Mi`, `250m`/`256Mi` | `100m`/`160Mi`, `1`/`320Mi` |
| `/tmp` | `emptyDir` ohne `sizeLimit` | `emptyDir` mit `sizeLimit: 64Mi` |
| Istio-Annotations am Pod | keine | `nativeSidecar` und `holdApplicationUntilProxyStarts` |
| Istio-Gateway | `Gateway` und `VirtualService` im Chart | nicht in `chart/`, nur in `chart-hpa/` |
| Labels | nur `app` | `app` plus `app.kubernetes.io/*` und `helm.sh/chart` |
| `revisionHistoryLimit` | nicht gesetzt | `2` |
| PDB `unhealthyPodEvictionPolicy` | nicht gesetzt | `AlwaysAllow` |
| Management-Port änderbar | ja, über `MANAGEMENT_PORT` | nein, wegen Spring AOT fest auf 8081 |
