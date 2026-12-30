#!/usr/bin/env bash
set -euo pipefail
origin="${WORKER_ORIGIN:?Missing verified WORKER_ORIGIN}"
last_status="000"

# Route propagation can briefly return 404 after version activation. Do not
# call setWebhook until the actual Worker health endpoint answers successfully.
for ((attempt = 1; attempt <= 20; attempt++)); do
  response="$(curl --silent --show-error --connect-timeout 5 --max-time 15 --write-out '\n%{http_code}' --header 'Accept: application/json' "${origin}/healthz" || true)"
  last_status="$(printf '%s\n' "$response" | tail -n 1)"
  body="$(printf '%s\n' "$response" | sed '$d')"
  if [[ "$last_status" == "200" ]] && WORKER_HEALTH_RESPONSE="$body" node --input-type=module -e '
const value = JSON.parse(process.env.WORKER_HEALTH_RESPONSE);
if (value.status !== "ok") throw new Error("Unexpected health response");
' ; then
    printf 'Deployed Worker health check passed (attempt %d).\n' "$attempt"
    exit 0
  fi
  if ((attempt < 20)); then
    printf 'Waiting for Worker route (attempt %d/20, HTTP %s).\n' "$attempt" "$last_status"
    sleep 3
  fi
done

printf 'Worker health check failed after 20 attempts (last HTTP status %s).\n' "$last_status" >&2
exit 1
