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
// Bewusst TracerProvider statt @opentelemetry/sdk-node: NodeSDK zieht
// Metrics-, Logs-, gRPC-, Protobuf-, Zipkin- und Prometheus-Exporter mit, die
// hier keiner nutzt. Die Resource-Detektoren unten entsprechen den
// NodeSDK-Defaults. @opentelemetry/sdk-trace liest selbst keine OTEL_*-Env-Vars,
// Sampler und Batch-Parameter werden deshalb hier ausgewertet.
async function startTracing() {
  const [
    { context, propagation, trace },
    { AsyncLocalStorageContextManager },
    { CompositePropagator, W3CBaggagePropagator, W3CTraceContextPropagator, getNumberFromEnv, getStringFromEnv },
    { TracerProvider, BatchSpanProcessor, AlwaysOnSampler, AlwaysOffSampler, TraceIdRatioBasedSampler, ParentBasedSampler },
    { registerInstrumentations },
    { HttpInstrumentation },
    { OTLPTraceExporter },
    { defaultResource, detectResources, envDetector, hostDetector, osDetector, processDetector, resourceFromAttributes },
    { ATTR_SERVICE_NAME },
  ] = await Promise.all([
    import('@opentelemetry/api'),
    import('@opentelemetry/context-async-hooks'),
    import('@opentelemetry/core'),
    import('@opentelemetry/sdk-trace'),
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

  // OTEL_TRACES_SAMPLER, Default wie in der Spezifikation parentbased_always_on
  const samplerName = getStringFromEnv('OTEL_TRACES_SAMPLER') ?? 'parentbased_always_on';
  const rootName = samplerName.replace(/^parentbased_/, '');
  const root =
    rootName === 'always_off'
      ? new AlwaysOffSampler()
      : rootName === 'traceidratio'
        ? new TraceIdRatioBasedSampler(getNumberFromEnv('OTEL_TRACES_SAMPLER_ARG') ?? 1)
        : new AlwaysOnSampler();

  const provider = new TracerProvider({
    resource,
    sampler: samplerName.startsWith('parentbased_') ? new ParentBasedSampler({ root }) : root,
    spanProcessors: [
      new BatchSpanProcessor({
        // liest Endpoint/Headers/Protokoll automatisch aus den Standard-Env-Vars
        // OTEL_EXPORTER_OTLP_ENDPOINT / OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
        exporter: new OTLPTraceExporter(),
        // nicht gesetzte Variablen sind undefined, dann gilt der SDK-Default
        maxExportBatchSize: getNumberFromEnv('OTEL_BSP_MAX_EXPORT_BATCH_SIZE'),
        maxQueueSize: getNumberFromEnv('OTEL_BSP_MAX_QUEUE_SIZE'),
        scheduledDelayMillis: getNumberFromEnv('OTEL_BSP_SCHEDULE_DELAY'),
        exportTimeoutMillis: getNumberFromEnv('OTEL_BSP_EXPORT_TIMEOUT'),
      }),
    ],
  });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(
    new CompositePropagator({ propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()] }),
  );
  trace.setGlobalTracerProvider(provider);
  registerInstrumentations({ instrumentations: [new HttpInstrumentation()] });
  return provider;
}

// null bei deaktiviertem SDK - server.js ruft shutdown() daher optional auf
export const sdk = process.env.OTEL_SDK_DISABLED === 'true' ? null : await startTracing();
