// Wird per `node --import ./src/tracing.js` VOR server.js geladen, damit die
// HTTP-Instrumentation das http-Modul patchen kann, bevor server.js es importiert
// (Patchen nach dem Import von node:http haette keine Wirkung mehr).
//
// Ohne Collector einfach per OTEL_SDK_DISABLED=true (Standard-OTel-Env-Var)
// deaktivieren, statt Fehlermeldungen beim Export-Versuch zu bekommen.
//
// Die OTel-Pakete werden nur bei aktiviertem SDK per dynamischem import()
// geladen: NodeSDK.start() beachtet OTEL_SDK_DISABLED zwar selbst, aber ein
// statischer Import wuerde den kompletten sdk-node-Abhaengigkeitsbaum trotzdem
// parsen (Startzeit + Heap), und der HttpInstrumentation-Konstruktor aktiviert
// seine Modul-Hooks unabhaengig davon, ob das SDK spaeter startet.
async function startSdk() {
  const [{ NodeSDK }, { HttpInstrumentation }, { OTLPTraceExporter }, { resourceFromAttributes }, { ATTR_SERVICE_NAME }] =
    await Promise.all([
      import('@opentelemetry/sdk-node'),
      import('@opentelemetry/instrumentation-http'),
      import('@opentelemetry/exporter-trace-otlp-http'),
      import('@opentelemetry/resources'),
      import('@opentelemetry/semantic-conventions'),
    ]);

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME ?? 'nodejs-hello-world',
    }),
    // liest Endpoint/Headers/Protokoll automatisch aus den Standard-Env-Vars
    // OTEL_EXPORTER_OTLP_ENDPOINT / OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
    traceExporter: new OTLPTraceExporter(),
    instrumentations: [new HttpInstrumentation()],
  });
  sdk.start();
  return sdk;
}

// null bei deaktiviertem SDK - server.js ruft shutdown() daher optional auf
export const sdk = process.env.OTEL_SDK_DISABLED === 'true' ? null : await startSdk();
