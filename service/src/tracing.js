// Wird per `node --import ./src/tracing.js` VOR server.js geladen, damit die
// HTTP-Instrumentation das http-Modul patchen kann, bevor server.js es importiert
// (Patchen nach dem Import von node:http haette keine Wirkung mehr).
//
// Ohne Collector einfach per OTEL_SDK_DISABLED=true (Standard-OTel-Env-Var)
// deaktivieren, statt Fehlermeldungen beim Export-Versuch zu bekommen.
//
// Die OTel-Pakete werden nur bei aktiviertem SDK per dynamischem import()
// geladen. Ein statischer Import wuerde den Abhaengigkeitsbaum auch bei
// deaktiviertem SDK parsen (Startzeit + Heap), und der
// HttpInstrumentation-Konstruktor aktiviert seine Modul-Hooks sofort.
//
// Bewusst NodeTracerProvider statt @opentelemetry/sdk-node: NodeSDK zieht
// Metrics-, Logs-, gRPC-, Protobuf-, Zipkin- und Prometheus-Exporter mit, die
// hier keiner nutzt. Ohne sie schrumpft node_modules im Image von 60 auf
// 48 MB. Die Resource-Detektoren unten entsprechen den NodeSDK-Defaults,
// Sampler und Batch-Parameter liest der Provider weiterhin aus den
// OTEL_*-Env-Vars.
async function startTracing() {
  const [
    { NodeTracerProvider },
    { BatchSpanProcessor },
    { registerInstrumentations },
    { HttpInstrumentation },
    { OTLPTraceExporter },
    { defaultResource, detectResources, envDetector, hostDetector, osDetector, processDetector, resourceFromAttributes },
    { ATTR_SERVICE_NAME },
  ] = await Promise.all([
    import('@opentelemetry/sdk-trace-node'),
    import('@opentelemetry/sdk-trace-base'),
    import('@opentelemetry/instrumentation'),
    import('@opentelemetry/instrumentation-http'),
    import('@opentelemetry/exporter-trace-otlp-http'),
    import('@opentelemetry/resources'),
    import('@opentelemetry/semantic-conventions'),
  ]);

  const resource = defaultResource()
    .merge(detectResources({ detectors: [envDetector, hostDetector, osDetector, processDetector] }))
    .merge(
      resourceFromAttributes({
        [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME ?? 'nodejs-hello-world',
      }),
    );

  const provider = new NodeTracerProvider({
    resource,
    // liest Endpoint/Headers/Protokoll automatisch aus den Standard-Env-Vars
    // OTEL_EXPORTER_OTLP_ENDPOINT / OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
    spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter())],
  });
  // registriert globalen TracerProvider, AsyncLocalStorage-Context-Manager und
  // W3C-Trace-Context-Propagator
  provider.register();
  registerInstrumentations({ instrumentations: [new HttpInstrumentation()] });
  return provider;
}

// null bei deaktiviertem SDK - server.js ruft shutdown() daher optional auf
export const sdk = process.env.OTEL_SDK_DISABLED === 'true' ? null : await startTracing();
