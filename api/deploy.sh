#!/usr/bin/env bash
set -euo pipefail
umask 077

config="$HOME/.config/year-tracker-api"
root="$HOME/year-tracker-api"
if [[ -f "$config/deploy-env" ]]; then
  source "$config/deploy-env"
fi
test -r "$config/.env"
command -v node npm pm2 curl >/dev/null
mkdir -p "$root/releases"
exec 9>"$root/deploy.lock"
flock -x 9

source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
revision="$(cat "$source_dir/REVISION")"
[[ "$revision" =~ ^[0-9a-f]{40}$ ]]
release="$(mktemp -d "$root/releases/$revision.XXXXXXXX")"
cp "$source_dir"/{app.mjs,server.mjs,ecosystem.config.cjs,package.json,package-lock.json,REVISION} "$release/"
npm --prefix "$release" ci --omit=dev --no-audit --no-fund

previous="$(readlink "$root/current" || true)"
switch_release() {
  ln -sfn -- "$1" "$root/next"
  mv -Tf -- "$root/next" "$root/current"
}
restart() {
  pm2 startOrRestart "$root/current/ecosystem.config.cjs" --update-env
}
port="$(node --env-file="$config/.env" -p 'process.env.PORT || 5012')"
[[ "$port" =~ ^[0-9]+$ ]]
switch_release "$release"

if restart; then
  for attempt in {1..30}; do
    if curl --silent --fail --max-time 2 "http://127.0.0.1:$port/health" |
      node -e 'let s=""; process.stdin.on("data", c => s+=c); process.stdin.on("end", () => { try { process.exitCode = JSON.parse(s).revision === process.argv[1] ? 0 : 1; } catch { process.exitCode = 1; } });' "$revision"; then
      pm2 save
      exit 0
    fi
    sleep 2
  done
fi

if [[ -n "$previous" ]]; then
  switch_release "$previous"
  restart
else
  pm2 delete year-tracker-api || true
  rm -- "$root/current"
fi
echo "Year Tracker API failed its health check." >&2
exit 1
