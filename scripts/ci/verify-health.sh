#!/usr/bin/env bash
set -euo pipefail
origin="${WORKER_ORIGIN:?Missing verified WORKER_ORIGIN}"
response="$(curl --fail --silent --show-error --max-time 20 --retry 2 --retry-delay 3 --retry-connrefused "${origin}/healthz")"
WORKER_HEALTH_RESPONSE="$response" node --input-type=module -e '
const value=JSON.parse(process.env.WORKER_HEALTH_RESPONSE);
if(value.status!=="ok") throw new Error("Unexpected health response");
console.log("Deployed Worker health check passed.");
'
