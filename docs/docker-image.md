# Docker-Image

Details zu jedem Schritt der Dockerfiles stehen in [service.md](../service/service.md#dockerfile-schritt-für-schritt). Diese Seite fasst die Entscheidungen zusammen.

## Zwei Varianten

| Datei | Basis der Runtime-Stage | Typischer Einsatz |
|---|---|---|
| [Dockerfile](../service/Dockerfile) (Default, baut auch die CI) | Red Hat UBI10 `nodejs-24-minimal` | OpenShift, RHEL-Support, Compliance-Nachweise |
| [Dockerfile-Distroless](../service/Dockerfile-Distroless) | `gcr.io/distroless/nodejs24-debian13:nonroot` | kleine Angriffsfläche, ~141 MB kleiner, keine Shell |

Beide laufen als `USER 1000:1000`, exponieren 8080 und 8081 und starten `node --import ./src/tracing.js src/server.js`.

```bash
docker build -f service/Dockerfile -t wlanboy/nodejs-hello-world:latest service/
docker build -f service/Dockerfile-Distroless -t wlanboy/nodejs-hello-world:distroless service/
```

## Aufbau

1. **deps-Stage:** `npm ci --ignore-scripts` installiert nur Produktions-Abhängigkeiten.
2. **Runtime-Stage:** kopiert `node_modules`, `package.json` und `src`, setzt `USER 1000:1000` und führt einen Warm-up-Lauf aus, der den V8-Compile-Cache erzeugt.

## Härtung

| Maßnahme | Grund |
|---|---|
| `.dockerignore` als Allowlist | Keine `.env` oder lokalen Dateien im Build-Context |
| Code gehört `root`, nicht UID 1000 | Ein kompromittierter Prozess kann seinen eigenen Code nicht ändern |
| `--ignore-scripts` | Kompromittierte Pakete führen beim Build keinen Code aus |
| Basis-Images per Digest gepinnt | Reproduzierbarer Build, Updates nur per sichtbarem Diff |
| UBI: `npm`, `npx`, `nodemon` entfernt | Weniger Werkzeuge für einen Angreifer |

Den aktuellen Digest liefert `docker buildx imagetools inspect <image>:<tag> --format '{{.Manifest.Digest}}'`.

## Startzeit

Der Node-Prozess startet in ~70 ms (~131 ms mit OTel). `NODE_COMPILE_CACHE` zeigt auf einen beim Build erzeugten Cache, damit schon der erste Start eines neuen Pods nicht neu kompiliert. Bei einem Node ohne gecachtes Image bestimmt der Image-Pull die Startzeit, nicht Node. Ein esbuild-Bundle war langsamer und kann OTel-Hooks brechen, es ist verworfen. Messwerte stehen in der [readme.md](../readme.md#docker-image).

## Tests ohne Cluster

```bash
docker run --rm --read-only --tmpfs /tmp -p 8080:8080 -p 8081:8081 \
  -e OTEL_SDK_DISABLED=true wlanboy/nodejs-hello-world:latest
curl localhost:8080/hello
curl localhost:8081/health/readiness
```

`--read-only` entspricht `readOnlyRootFilesystem` im Chart. Bei Distroless geht `docker exec ... sh` nicht, dort hilft `docker debug` oder ein Debug-Container in Kubernetes.
