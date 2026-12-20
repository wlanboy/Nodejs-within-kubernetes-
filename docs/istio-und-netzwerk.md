# Istio und Netzwerk

## Ports

| Name | Container-Port | Service-Port | Zweck |
|---|---|---|---|
| `http` | 8080 | 80 | Anwendung |
| `management` | 8081 | nicht exponiert | Health und Metrics |

Beide Ports sind in `ports` in [values.yaml](../chart/values.yaml) gesetzt. Das Deployment reicht sie als `PORT` und `MANAGEMENT_PORT` an die App weiter, es gibt also keinen zweiten Wert, der auseinanderlaufen könnte.

## Sidecar

Der Namespace braucht das Label `istio-injection=enabled`, dann bekommt jeder Pod den Envoy-Sidecar. Die App läuft auch ohne Sidecar. Zwei Anpassungen betreffen Istio:

- **Keep-Alive:** `KEEP_ALIVE_TIMEOUT_MS` muss über dem Envoy-Idle-Timeout liegen, siehe [health-und-shutdown.md](health-und-shutdown.md#keep-alive-hinter-istio).
- **Request-ID:** Der Header `x-request-id` von Envoy wird übernommen und in die Logs geschrieben.

Beim Beenden gibt `preStopSleepSeconds` dem Mesh Zeit, den Pod aus der Verteilung zu nehmen.

## Eingehender Traffic

Zwei Templates, beide nur aktiv bei `istio.gateway.enabled: true`:

- [gateway.yaml](../chart/templates/gateway.yaml): `Gateway` auf Port 80, HTTP, für den Host `istio.host`. Der `selector` wählt den Ingress-Gateway-Pod, Default `istio: ingressgateway`.
- [virtualservice.yaml](../chart/templates/virtualservice.yaml): routet den Host an den `Service` auf Port 80.

Der Default-Host `nodejs-hello-world.localhost` löst nach RFC 6761 meist auf 127.0.0.1 auf. Für lokale Tests braucht es keinen `/etc/hosts`-Eintrag.

```bash
kubectl port-forward -n istio-ingress svc/istio-ingressgateway 8000:80
curl -H 'Host: nodejs-hello-world.localhost' http://localhost:8000/hello
```

Name und Namespace des Gateway-Service hängen von der Istio-Installation ab. Ohne Istio setzt man `istio.gateway.enabled: false` und nutzt einen anderen Ingress oder `kubectl port-forward` auf den Service.

## Verfügbarkeit im Netz

- `RollingUpdate` mit `maxUnavailable: 0` und `maxSurge: 1`: Ein neuer Pod muss bereit sein, bevor ein alter geht.
- Weiche `podAntiAffinity` verteilt Replicas auf verschiedene Nodes.
- Das PodDisruptionBudget (`minAvailable: 1`) schützt bei Node-Drain. Details in [chart.md](../chart/chart.md#poddisruptionbudget).
