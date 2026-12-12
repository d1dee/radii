# syntax=docker/dockerfile:1
# Build from the repository root: docker build -f deploy/Dockerfile -t radii .
# PostgreSQL runs externally. Supply API environment variables at runtime.
# Mount the complete configured FreeRADIUS tree at /etc/raddb (read-only)
# and a server configuration at /etc/wireguard/wg0.conf (read-only).
# Mount persistent backup storage at /var/lib/radii/backups (read-write).
# FreeRADIUS REST must use http://127.0.0.1:8080/api/radius/rest and the same
# RADIUS_REST_API_KEY as the API. Preserve the SQL queries and tenant policies.
# Run with --cap-add=NET_ADMIN; the host kernel must support WireGuard.
# Put the reverse proxy on the same Docker network: API 8080, admin 8081,
# hotspot 8082, PPPoE 8083, optional affiliate portal 8084.
# Set PPPOE_PORTAL_URL to the public canonical PPPoE URL (including scheme).
# Set AFFILIATE_PORTAL_URL to start the optional affiliate portal.
FROM fedora:44 AS base

ARG BUN_VERSION=1.4.5

RUN dnf install -y --setopt=install_weak_deps=False \
        bash ca-certificates curl unzip tini \
        freeradius freeradius-postgresql freeradius-rest postgresql \
        wireguard-tools iproute iptables \
    && dnf clean all \
    && curl --fail --show-error --silent --location https://bun.com/install -o /tmp/install-bun \
    && BUN_INSTALL=/usr/local bash /tmp/install-bun "bun-v${BUN_VERSION}" \
    && rm /tmp/install-bun \
    && bun --version

# FreeRADIUS depends on make and OpenSSL for its packaged certificate bootstrap.
RUN command -v make openssl pg_dump pg_restore \
    && mkdir -p /usr/share/radii \
    && cp -a /etc/raddb/certs /usr/share/radii/radius-certs

FROM base AS frontend-build

WORKDIR /app

COPY package.json ./
COPY apps/admin/package.json ./apps/admin/package.json
COPY apps/hotspot/package.json ./apps/hotspot/package.json
COPY apps/ppoe/package.json ./apps/ppoe/package.json
COPY apps/affiliates/package.json ./apps/affiliates/package.json
COPY apps/shared/package.json ./apps/shared/package.json
COPY apps/ui/package.json ./apps/ui/package.json

RUN bun install

COPY apps/admin ./apps/admin
COPY apps/hotspot ./apps/hotspot
COPY apps/ppoe ./apps/ppoe
COPY apps/affiliates ./apps/affiliates
COPY apps/shared ./apps/shared
COPY apps/ui ./apps/ui

# Bake the public API URL into all frontends; empty keeps same-origin /api requests.
ARG API_URL=""
ARG VITE_API_URL="${API_URL}"

RUN VITE_API_URL="$VITE_API_URL" VITE_APP_PORT=8081 bun --bun run --cwd apps/admin build \
    && VITE_API_URL="$VITE_API_URL" VITE_APP_PORT=8082 bun --bun run --cwd apps/hotspot build \
    && VITE_API_URL="$VITE_API_URL" VITE_APP_PORT=8083 VITE_PORTAL_URL=http://localhost:8083 \
        bun --bun run --cwd apps/ppoe build \
    && VITE_API_URL="$VITE_API_URL" VITE_APP_PORT=8084 bun --bun run --cwd apps/affiliates build \
    && bun build apps/admin/server.ts --target=bun --outfile=apps/admin/server.js \
    && bun build apps/hotspot/server.ts --target=bun --outfile=apps/hotspot/server.js \
    && bun build apps/ppoe/server.ts --target=bun --outfile=apps/ppoe/server.js \
    && bun build apps/affiliates/server.ts --target=bun --outfile=apps/affiliates/server.js

FROM base AS runtime

WORKDIR /app

COPY package.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/shared/package.json ./apps/shared/package.json

RUN bun install --production

COPY apps/api/src ./apps/api/src
COPY apps/api/drizzle ./apps/api/drizzle
COPY apps/shared/src ./apps/shared/src
COPY --chmod=755 deploy/radius/create-certificates.sh /usr/local/bin/radii-create-certificates
COPY --from=frontend-build /app/apps/admin/dist ./apps/admin/dist
COPY --from=frontend-build /app/apps/hotspot/dist ./apps/hotspot/dist
COPY --from=frontend-build /app/apps/ppoe/dist ./apps/ppoe/dist
COPY --from=frontend-build /app/apps/affiliates/dist ./apps/affiliates/dist
COPY --from=frontend-build /app/apps/admin/server.js ./apps/admin/server.js
COPY --from=frontend-build /app/apps/hotspot/server.js ./apps/hotspot/server.js
COPY --from=frontend-build /app/apps/ppoe/server.js ./apps/ppoe/server.js
COPY --from=frontend-build /app/apps/affiliates/server.js ./apps/affiliates/server.js

RUN <<'BUILD'

cat > /usr/local/bin/radii-entrypoint <<'SCRIPT'
#!/usr/bin/env bash
set -Eeuo pipefail

api_pid=
radius_pid=
affiliate_pid=
frontend_pids=()
wg_started=false
stage=configuration

log() {
    printf '[radii-entrypoint] [%s] %s\n' "$stage" "$*" >&2
}

# Do not print BASH_COMMAND or enable set -x: commands may contain secrets.
trap 'status=$?; log "ERROR: command failed at entrypoint line $LINENO (exit $status)"; exit "$status"' ERR

cleanup() {
    local status=$?
    trap - EXIT INT TERM ERR
    log "Stopping services (container exit $status)"
    [[ -z "$affiliate_pid" ]] || kill -TERM "$affiliate_pid" 2>/dev/null || true
    for pid in "${frontend_pids[@]}"; do kill -TERM "$pid" 2>/dev/null || true; done
    [[ -z "$radius_pid" ]] || kill -TERM "$radius_pid" 2>/dev/null || true
    [[ -z "$api_pid" ]] || kill -TERM "$api_pid" 2>/dev/null || true
    [[ -z "$radius_pid" ]] || wait "$radius_pid" 2>/dev/null || true
    [[ -z "$api_pid" ]] || wait "$api_pid" 2>/dev/null || true
    [[ -z "$affiliate_pid" ]] || wait "$affiliate_pid" 2>/dev/null || true
    for pid in "${frontend_pids[@]}"; do wait "$pid" 2>/dev/null || true; done
    if [[ "$wg_started" == true ]]; then
        wg-quick down "/etc/wireguard/${WG_IFACE}.conf" || true
    fi
    exit "$status"
}

trap cleanup EXIT
trap 'log "Received shutdown signal"; exit 0' INT TERM

log "Starting production stack; API port ${SERVER_PORT}, admin 8081, hotspot 8082, PPPoE 8083"
missing=false
for name in PPPOE_PORTAL_URL API_URL DATABASE_URL FRONTEND_URLS HOTSPOT_PORTAL_URL \
    BETTER_AUTH_SECRET ADMIN_BETTER_AUTH_SECRET PAYMENT_CALLBACK_HMAC_SECRET \
    RADIUS_REST_API_KEY RADIUS_SERVER; do
    if [[ -z "${!name:-}" ]]; then
        log "ERROR: missing required environment variable $name"
        missing=true
    elif [[ "${RADII_STARTUP_DEBUG:-false}" == true ]]; then
        log "Environment variable $name is set (value hidden)"
    fi
done
if [[ "$missing" == true ]]; then
    log 'Pass runtime variables with --env-file or the deployment dashboard Environment section, then recreate the container'
    exit 1
fi

if [[ ! "$WG_IFACE" =~ ^[a-zA-Z0-9_=+.-]{1,15}$ ]]; then
    printf 'Invalid WG_IFACE: %s\n' "$WG_IFACE" >&2
    exit 1
fi

if [[ ! -r "/etc/wireguard/${WG_IFACE}.conf" ]]; then
    printf 'Mount the WireGuard server config at /etc/wireguard/%s.conf\n' "$WG_IFACE" >&2
    exit 1
fi

if [[ ! -r "$RADIUS_CONFIG_DIR/radiusd.conf" ]]; then
    printf 'Mount a complete configured FreeRADIUS tree at %s\n' "$RADIUS_CONFIG_DIR" >&2
    exit 1
fi

# Do not silently start Fedora's sample server with its default client secrets.
if ! grep -Fq " ${RADIUS_CONFIG_DIR} " /proc/self/mountinfo; then
    printf 'FreeRADIUS configuration must be mounted at %s\n' "$RADIUS_CONFIG_DIR" >&2
    exit 1
fi

# wg-quick would rewrite a read-only mount and persist database-managed peers.
if grep -Eiq '^[[:space:]]*SaveConfig[[:space:]]*=[[:space:]]*true' "/etc/wireguard/${WG_IFACE}.conf"; then
    printf 'Remove SaveConfig=true; WireGuard peers are managed by the API.\n' >&2
    exit 1
fi

log "Configuration files and RADIUS mount found"
stage=database-migrations
log "Checking and applying pending database migrations"
bun run db:migrate
log "Database migrations complete"

stage=wireguard
log "Bringing up $WG_IFACE; requires NET_ADMIN and host kernel WireGuard support"
install -d -o radiusd -g radiusd /run/radiusd /var/log/radius
wg-quick up "/etc/wireguard/${WG_IFACE}.conf"
wg_started=true
WG_SERVER_PUBLIC_KEY="$(wg show "$WG_IFACE" public-key)"
export WG_SERVER_PUBLIC_KEY
log "WireGuard interface is up"

stage=api
log "Starting API; database connection and schema must be available"
bun run src/index.ts &
api_pid=$!
log "API started with PID $api_pid; waiting for /health"

# REST initializes connections during FreeRADIUS startup, so wait for the API.
ready=false
for ((attempt=0; attempt<60; attempt++)); do
    if ! kill -0 "$api_pid" 2>/dev/null; then
        status=0
        wait "$api_pid" || status=$?
        log "ERROR: API exited before becoming ready (exit $status); inspect preceding API logs"
        exit 1
    fi
    if (( attempt % 10 == 0 )); then
        log "Waiting for API health on port ${SERVER_PORT} (attempt $((attempt + 1))/60)"
    fi
    if curl --fail --silent --max-time 1 "http://127.0.0.1:${SERVER_PORT}/health" >/dev/null; then
        ready=true
        break
    fi
    sleep 1
done
if [[ "$ready" != true ]]; then
    printf 'API did not become ready within the startup deadline.\n' >&2
    exit 1
fi
log "API health check passed"

stage=radius-certificates
log "Checking existing certificates or generating local certificates"
/usr/local/bin/radii-create-certificates
stage=radius
log "Validating FreeRADIUS configuration at $RADIUS_CONFIG_DIR"
radiusd -XC -d "$RADIUS_CONFIG_DIR"
log "Configuration validation passed; starting FreeRADIUS"
radiusd -f -l stdout -d "$RADIUS_CONFIG_DIR" &
radius_pid=$!
printf '%s\n' "$radius_pid" > /run/radii-radius.pid
log "FreeRADIUS started with PID $radius_pid"

stage=frontends
log "Starting compiled frontend production servers"
SERVER_ADDRESS=0.0.0.0 SERVER_PORT=8081 bun run --cwd /app/apps/admin server.js &
frontend_pids+=("$!")
SERVER_ADDRESS=0.0.0.0 SERVER_PORT=8082 bun run --cwd /app/apps/hotspot server.js &
frontend_pids+=("$!")
SERVER_ADDRESS=0.0.0.0 SERVER_PORT=8083 SERVER_PUBLIC_URL="$PPPOE_PORTAL_URL" \
    bun run --cwd /app/apps/ppoe server.js &
frontend_pids+=("$!")
printf '%s\n' "${frontend_pids[@]}" > /run/radii-frontends.pid
log "Frontend PIDs: admin=${frontend_pids[0]}, hotspot=${frontend_pids[1]}, PPPoE=${frontend_pids[2]}"

supervised_pids=("$api_pid" "$radius_pid" "${frontend_pids[@]}")
if [[ -n "${AFFILIATE_PORTAL_URL:-}" ]]; then
    SERVER_ADDRESS=0.0.0.0 SERVER_PORT=8084 SERVER_PUBLIC_URL="$AFFILIATE_PORTAL_URL" \
        bun run --cwd /app/apps/affiliates server.js &
    affiliate_pid=$!
    supervised_pids+=("$affiliate_pid")
    log "Optional affiliate portal started on port 8084 with PID $affiliate_pid"
else
    log 'WARNING: AFFILIATE_PORTAL_URL is unset; optional affiliate portal is disabled'
fi

# Only critical service exits stop the container for restart policies.
stage=supervision
log 'All servers launched; Docker healthcheck will verify readiness'
while true; do
    status=0
    exited_pid=
    wait -n -p exited_pid "${supervised_pids[@]}" || status=$?
    if [[ -n "$affiliate_pid" && "${exited_pid:-}" == "$affiliate_pid" ]]; then
        log "WARNING: optional affiliate portal exited (PID $affiliate_pid, exit $status); critical services remain running"
        affiliate_pid=
        supervised_pids=("$api_pid" "$radius_pid" "${frontend_pids[@]}")
        continue
    fi
    service=unknown
    case "${exited_pid:-}" in
        "$api_pid") service=API ;;
        "$radius_pid") service=FreeRADIUS ;;
        "${frontend_pids[0]}") service=admin ;;
        "${frontend_pids[1]}") service=hotspot ;;
        "${frontend_pids[2]}") service=PPPoE ;;
    esac
    log "ERROR: $service exited unexpectedly (PID ${exited_pid:-unknown}, exit $status); inspect preceding service logs"
    if [[ "$status" == 0 ]]; then
        status=1
    fi
    exit "$status"
done
SCRIPT
chmod 755 /usr/local/bin/radii-entrypoint
BUILD

ARG MIGRATION_BACKUP_DIR=/var/lib/radii/backups

ENV NODE_ENV=production \
    SERVER_ADDRESS=0.0.0.0 \
    SERVER_PORT=8080 \
    WG_IFACE=wg0 \
    WG_MANAGE_PEERS=true \
    WG_USE_SUDO=false \
    WG_BIN=/usr/bin/wg \
    RADIUS_CONFIG_DIR=/etc/raddb \
    MIGRATION_BACKUP_DIR=${MIGRATION_BACKUP_DIR:-/var/lib/radii/backups}

WORKDIR /app/apps/api
EXPOSE 8080/tcp 8081/tcp 8082/tcp 8083/tcp 8084/tcp 51820/udp 1812/udp 1813/udp
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
    CMD curl --fail --silent --max-time 3 "http://127.0.0.1:${SERVER_PORT}/health" >/dev/null \
        && wg show "$WG_IFACE" >/dev/null \
        && test -s /run/radii-radius.pid \
        && kill -0 "$(cat /run/radii-radius.pid)" \
        && test -s /run/radii-frontends.pid \
        && while read -r pid; do kill -0 "$pid" || exit 1; done < /run/radii-frontends.pid \
        && curl --fail --silent --max-time 3 http://127.0.0.1:8081/ >/dev/null \
        && curl --fail --silent --max-time 3 http://127.0.0.1:8082/ >/dev/null \
        && curl --fail --silent --max-time 3 http://127.0.0.1:8083/ >/dev/null
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/radii-entrypoint"]
