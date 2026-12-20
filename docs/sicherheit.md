# Sicherheit

## Pod und Container

Aus [values.yaml](../chart/values.yaml):

| Einstellung | Wirkung |
|---|---|
| `runAsNonRoot`, `runAsUser: 1000` | Prozess läuft nie als root |
| `readOnlyRootFilesystem: true` | Schreiben nur auf das `emptyDir` unter `/tmp` |
| `allowPrivilegeEscalation: false` | kein `setuid`-Aufstieg |
| `capabilities.drop: [ALL]` | keine Linux-Capabilities |
| `seccompProfile: RuntimeDefault` | Syscall-Filter der Runtime |
| `automountServiceAccountToken: false` | kein API-Token im Pod, die App braucht keinen Cluster-Zugriff |
| `ephemeral-storage`-Limit | begrenzt Schreiben ins Container-Dateisystem und `/tmp` |

## Image

Code und `node_modules` gehören root, Basis-Images sind per Digest gepinnt, `npm ci` läuft mit `--ignore-scripts`, und die `.dockerignore` ist eine Allowlist. Die Begründungen stehen in [docker-image.md](docker-image.md). Distroless hat zusätzlich keine Shell und kein Paketwerkzeug.

## Netzwerk

- Der Management-Port ist im `Service` nicht gelistet und über das Gateway nicht erreichbar.
- Die HTTP-Header-Größe ist per `--max-http-header-size` begrenzt.
- Das Gateway terminiert nur HTTP auf Port 80. Für Produktion gehört TLS an den Gateway-Server, siehe [istio-und-netzwerk.md](istio-und-netzwerk.md).

## Eingabe und Speicher

Der `key` von `/cpu` ist auf 128 Zeichen begrenzt, der Store auf `IDEMPOTENCY_MAX_KEYS` Einträge. Beides verhindert unbegrenztes Heap-Wachstum durch fremde Eingaben.

## CI

Der Workflow hat `permissions: contents: read`, Actions sind per Commit-SHA gepinnt, `persist-credentials: false` ist gesetzt, und der Login läuft über `docker/login-action`. Siehe [ci-cd.md](ci-cd.md).

## Bekannte Lücken

- `image.tag: latest` und `pullPolicy: Always` sind für das Beispiel bequem, aber nicht reproduzierbar. In Produktion einen festen Tag oder Digest setzen.
- Keine `NetworkPolicy` im Chart.
- Kein Image-Scan und keine Signatur im Workflow.
