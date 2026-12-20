# CI/CD und Deployment

## Workflow

[dockerpublish.yml](../.github/workflows/dockerpublish.yml) baut und veröffentlicht das Image.

| Punkt | Wert |
|---|---|
| Auslöser | Tag, der auf `d` endet (`'*d'`), oder manuell (`workflow_dispatch`) |
| Rechte | `contents: read` auf Workflow-Ebene |
| Dockerfile | `service/Dockerfile` (UBI10) |
| Ziel | `wlanboy/nodejs-hello-world:latest` auf Docker Hub |
| Secrets | `DOCKER_USERNAME`, `DOCKER_PASSWORD` |

Schritte: Checkout, Login mit `docker/login-action`, `docker build`, `docker push`. Actions sind per Commit-SHA gepinnt, `persist-credentials` ist aus.

Die Distroless-Variante baut die CI nicht. Dafür im Build-Schritt `-f service/Dockerfile-Distroless` setzen und einen eigenen Tag wählen.

```bash
git tag 1.0.0d && git push origin 1.0.0d
```

## Deployment

Befehle und Reihenfolge stehen in der [readme.md](../readme.md#deploy) und ausführlich in [chart.md](../chart/chart.md#installieren-und-aktualisieren). Kurzform:

```bash
kubectl create namespace nodejs-hello-world
kubectl label namespace nodejs-hello-world istio-injection=enabled
helm install nodejs-hello-world chart/ --namespace nodejs-hello-world
```

## Image-Updates mit `latest`

Bei unverändertem Tag rendert Helm dasselbe Manifest, `helm upgrade` startet keinen Rollout. Nach einem Push erzwingt das ein Neustart, und `imagePullPolicy: Always` zieht das neue Image:

```bash
kubectl rollout restart deployment/nodejs-hello-world --namespace nodejs-hello-world
```

Mit festen Tags entfällt das. `helm upgrade --set image.tag=1.0.1` löst den Rollout selbst aus.

## Vor dem Deploy prüfen

```bash
helm lint chart/
helm template nodejs-hello-world chart/ --set monitoring.podMonitor.enabled=true
```

## Basis-Images aktualisieren

Die Digests in beiden Dockerfiles werden von Hand erneuert, siehe [docker-image.md](docker-image.md#härtung). Danach neu bauen und mit `docker run --read-only` testen.
