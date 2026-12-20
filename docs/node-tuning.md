# Node- und V8-Tuning

Die Werte stehen in [values.yaml](../chart/values.yaml) unter `nodeOptions` und `env`. Das Deployment reicht `nodeOptions` als `NODE_OPTIONS` durch.

| Einstellung | Wert | Wirkung |
|---|---|---|
| `--max-old-space-size-percentage` | 60 | Heap-Limit relativ zum cgroup-Limit, entspricht `-XX:MaxRAMPercentage` der JVM |
| `--max-http-header-size` | 16384 | Header-Limit explizit auf den heutigen Default gesetzt |
| `UV_THREADPOOL_SIZE` | 4 | libuv-Pool für DNS, Dateisystem, Crypto |
| `NODE_ENV` | production | schaltet Dev-Verhalten in Node und npm-Paketen ab |
| `NODE_COMPILE_CACHE` | im Image | V8-Code-Cache, nicht im Chart setzen |

## Heap und Memory-Limit

Bei 256Mi Limit sind 60 % rund 156 MB Heap. Ohne das Flag setzt V8 unter Node 24 ein Limit von ~259 MB, also mehr als der Container hat. Der OOM-Killer träfe den Container, bevor V8 aufräumt. 60 % und nicht mehr, weil der RSS auch Code, Stacks, Buffer und native Allocations enthält. Ändert sich `resources.limits.memory`, zieht der Heap mit.

Prüfen im Pod:

```bash
kubectl exec <pod> -- node -e "console.log(require('v8').getHeapStatistics().heap_size_limit/2**20)"
```

Bei Distroless `/nodejs/bin/node` statt `node` nehmen.

## CPU und Thread-Pool

JavaScript läuft in einem Thread. Das CPU-Limit von 250m trifft deshalb vor allem den Event-Loop und den GC. Mehr `UV_THREADPOOL_SIZE` als CPU-Zeit bringt bei diesem I/O-armen Service nur Kontextwechsel. Für Parallelität sorgen mehrere Pods (`replicaCount`), nicht `cluster`.

## Garbage Collection

V8 hat einen generationellen Collector ohne austauschbare Strategie. Anders als bei der JVM mit `-XX:+UseSerialGC` gibt es keinen GC-Wahlhebel. Bleiben das Heap-Limit und das Memory-Limit.

## Compile-Cache

Der Cache hängt an Node-Version, Architektur, absoluten Pfaden und UID. Der Warm-up-Lauf im Dockerfile läuft deshalb nach `USER 1000:1000`. Passt ein Eintrag nicht, verwirft Node ihn ohne Fehler. Zur Laufzeit ist das Verzeichnis wegen `readOnlyRootFilesystem` nur lesbar. Ein `NODE_COMPILE_CACHE` im Chart würde das Image-ENV überschreiben und auf einen leeren Cache zeigen.
