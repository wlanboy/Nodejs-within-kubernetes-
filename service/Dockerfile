# syntax=docker/dockerfile:1

# Basis-Images per Digest gepinnt: reproduzierbare Builds, und ein neues
# Basis-Image kommt nur ueber einen sichtbaren Diff ins Repo statt still ueber
# ":latest". Aktuellen Digest holen mit:
#   docker buildx imagetools inspect <image>:<tag> --format '{{.Manifest.Digest}}'

# --- Dependencies (nur Produktions-Deps, cache-freundlich getrennt vom Quellcode) ---
FROM registry.access.redhat.com/ubi10/nodejs-24:latest@sha256:6cd9a91dbfbdba836beb153f2ed6ce46b418487d47b3cd5343511d4fa23a1ac4 AS deps
WORKDIR /opt/app-root/src
COPY package.json package-lock.json ./
# --ignore-scripts: preinstall/postinstall-Skripte aus Abhaengigkeiten laufen
# nicht. Keine der Produktions-Deps braucht eines, und ein kompromittiertes
# Paket kann so beim Build keinen Code ausfuehren.
RUN --mount=type=cache,target=/opt/app-root/src/.npm,uid=1001,gid=0 npm ci --omit=dev --ignore-scripts
# Leeres Verzeichnis fuer den V8-Compile-Cache, wird unten mit Besitzer 1000
# ins Runtime-Image kopiert (siehe dort).
RUN mkdir /tmp/empty-compile-cache

# --- Runtime ---
# Red Hat UBI10 statt node:24-slim/Distroless (siehe Dockerfile-Distroless):
# RHEL-gepatchte glibc/OpenSSL-Basis mit eigenem CVE-Tracking im Red Hat
# Ecosystem Catalog. Anders als Distroless bringt das Image weiterhin
# bash/coreutils mit (kein Attack-Surface-Minimum), dafuer volle
# Debug-Faehigkeit per "kubectl exec ... bash". "-minimal"-Variante spart
# gegenueber dem vollen Builder-Image die s2i-/Build-Tools, die zur Laufzeit
# nicht mehr gebraucht werden.
FROM registry.access.redhat.com/ubi10/nodejs-24-minimal:latest@sha256:8320fe31733c95aef8da1b86e38b21aa67b590af81391f37049a2b04fd190f15

# Das Minimal-Image bringt npm, npx und nodemon mit. Zur Laufzeit braucht die
# App keins davon, sie waeren nur zusaetzliche Werkzeuge fuer einen
# Angreifer im Container. rpm -e arbeitet offline, die Symlinks aus dem
# alternatives-Mechanismus bleiben dabei haengen und werden extra entfernt.
USER 0
RUN rpm -e nodejs24-npm nodejs-nodemon && rm -f /usr/bin/npm /usr/bin/npx

# WORKDIR bewusst /opt/app-root/src statt /app: eigenes Verzeichnis wie /app
# koennte der Default-User (UID 1001, arbitrary-uid-Konvention) nicht
# anlegen, da "/" nicht gruppen-beschreibbar ist - /opt/app-root/src ist im
# Basisimage bereits fuer GID 0 beschreibbar vorbereitet.
WORKDIR /opt/app-root/src
# Code und Abhaengigkeiten gehoeren root und sind fuer UID 1000 nur lesbar.
# Die App kann sich so nicht selbst veraendern, auch ohne
# readOnlyRootFilesystem (z.B. bei "docker run"). Einzige Ausnahme ist das
# Compile-Cache-Verzeichnis, das der Warm-up-Lauf unten als UID 1000 fuellt.
COPY --from=deps --chown=0:0 /opt/app-root/src/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY --from=deps --chown=1000:1000 /tmp/empty-compile-cache ./.node-compile-cache

# Image-Default ist UID 1001/GID 0 (OpenShift-"arbitrary uid"-Konvention).
# Hier stattdessen fest auf UID/GID 1000, passend zu runAsUser/fsGroup in
# chart/values.yaml und zum Besitz des Compile-Cache-Verzeichnisses.
USER 1000:1000
EXPOSE 8080 8081
ENV NODE_ENV=production

# V8-Compile-Cache zur Build-Zeit erzeugen (analog Spring AOT): ein Warm-up-
# Lauf laedt alle Module (inkl. OTel, damit auch der aktivierte Pfad im Cache
# liegt) und beendet sich per SIGTERM ueber den regulaeren Shutdown-Pfad,
# beim Exit schreibt Node den Cache. Laeuft bewusst hier im Runtime-Stage:
# der Cache ist an Node-Version, Architektur, absolute Dateipfade und die UID
# gebunden (Unterverzeichnis z.B. v24.x-x64-<hash>-1000) - daher erst NACH
# "USER 1000:1000" und mit exakt der Node-Binary, die ihn spaeter liest.
# Unpassende Eintraege verwirft Node stillschweigend (kein Fehler, nur kein
# Gewinn). Zur Laufzeit ist das Verzeichnis per readOnlyRootFilesystem
# schreibgeschuetzt - Node liest dann nur und ueberspringt das Schreiben.
ENV NODE_COMPILE_CACHE=/opt/app-root/src/.node-compile-cache
RUN ["node", "--input-type=module", "-e", "process.env.OTEL_SDK_DISABLED = 'false'; await import('./src/tracing.js'); await import('./src/server.js'); process.kill(process.pid, 'SIGTERM');"]

# Eigenes ENTRYPOINT statt des s2i-"container-entrypoint"-Wrappers des
# Basisimages (der ist nur ein exec-Passthrough, aber fuer diesen
# Nicht-s2i-Build ueberfluessig). Node wird dadurch direkt PID 1 und
# erhaelt SIGTERM unmittelbar. --import laedt tracing.js VOR server.js,
# damit die OTel-HTTP-Instrumentation das http-Modul patchen kann, bevor
# server.js es importiert.
ENTRYPOINT ["node", "--import", "./src/tracing.js", "src/server.js"]
