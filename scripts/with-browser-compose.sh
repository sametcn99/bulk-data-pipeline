#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

bulk_data_browser_id=$(bun -e 'console.log(crypto.randomUUID().slice(0, 8))')
bulk_data_browser_project="bulk-data-browser-$bulk_data_browser_id"
bulk_data_browser_image="$bulk_data_browser_project:local"
bulk_data_browser_dir=$(mktemp -d)

compose() {
  docker compose --env-file .env.example -f compose.yaml \
    -f "$bulk_data_browser_dir/compose.yaml" --project-name "$bulk_data_browser_project" "$@"
}

cleanup() {
  local status=$?
  compose down --volumes || status=1
  docker image rm "$bulk_data_browser_image" >/dev/null 2>&1 || true
  rm -f "$bulk_data_browser_dir/compose.yaml"
  rmdir "$bulk_data_browser_dir"
  exit "$status"
}
trap cleanup EXIT

cat > "$bulk_data_browser_dir/compose.yaml" <<EOF
services:
  api:
    image: $bulk_data_browser_image
  worker:
    image: $bulk_data_browser_image
EOF

API_PORT=$(bun -e '
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  });
  console.log(server.port);
  server.stop();
')
export API_PORT
export POSTGRES_DB=bulk_data_browser
export POSTGRES_USER=bulk_data_browser
export POSTGRES_PASSWORD="browser-db-$bulk_data_browser_id"
export DEMO_AUTH_USERNAME=browser-test
export DEMO_AUTH_PASSWORD="browser-password-$bulk_data_browser_id"
export DEMO_ALLOWED_ORIGINS=''

compose up -d --build --wait --wait-timeout 90 api worker
export BROWSER_TEST_URL="http://127.0.0.1:$API_PORT"
export BROWSER_TEST_WORKER_ID
BROWSER_TEST_WORKER_ID=$(compose ps -q worker)
"$@"
