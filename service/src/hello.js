import { Counter } from '@prometheus-io/client';

const helloRequestsTotal = new Counter({
  name: 'nodejs_hello_world_hello_requests_total',
  help: 'Total number of /hello requests',
});

// Zaehler + Idempotency-Store: Node ist single-threaded pro Prozess, daher
// reicht ein einfacher Zaehler/Map ohne Locking (kein AtomicLong/ConcurrentHashMap noetig).
let counter = 0;
const idempotencyStore = new Map();

// Obergrenzen gegen unbegrenztes Heap-Wachstum durch beliebig viele Keys.
// Eviction scheidet aus: ein verdraengter Key bekaeme beim naechsten Aufruf
// einen neuen Wert und braeche damit die Idempotenz. Stattdessen lehnt der
// Service neue Keys ab, bekannte Keys antworten weiter.
const MAX_KEYS = Number(process.env.IDEMPOTENCY_MAX_KEYS ?? 10_000);
const MAX_KEY_LENGTH = 128;

// gibt true zurueck, wenn die Route bedient wurde, sonst false (server.js faellt
// dann auf notFound() zurueck) - kein Express-Router noetig fuer zwei Routen.
export function handleHelloRoutes(req, res, url, sendJson) {
  if (req.method === 'GET' && url.pathname === '/hello') {
    counter += 1;
    helloRequestsTotal.inc();
    sendJson(res, 200, { message: 'Hello, World!', count: counter });
    return true;
  }

  // Trotz des Namens keine CPU-Last: nur der Idempotency-Endpunkt (Pfad aus
  // Kompatibilitaetsgruenden unveraendert).
  // gleicher key liefert immer denselben, einmalig berechneten Wert zurueck
  // (Idempotency-Key-Pattern), statt bei jedem Aufruf neu hochzuzaehlen
  if (req.method === 'GET' && url.pathname === '/cpu') {
    const key = url.searchParams.get('key');
    if (!key) {
      sendJson(res, 400, { error: 'missing required query parameter: key' });
      return true;
    }
    if (key.length > MAX_KEY_LENGTH) {
      sendJson(res, 400, { error: `query parameter key longer than ${MAX_KEY_LENGTH} characters` });
      return true;
    }
    if (!idempotencyStore.has(key)) {
      if (idempotencyStore.size >= MAX_KEYS) {
        sendJson(res, 429, { error: 'idempotency store full' });
        return true;
      }
      counter += 1;
      idempotencyStore.set(key, counter);
    }
    sendJson(res, 200, { key, value: idempotencyStore.get(key) });
    return true;
  }

  return false;
}
