#!/usr/bin/env bash
# Waits until the test Samba container answers a real encrypted SMB3 session, listing the test share.
# The published port accepts connections before smbd runs, so only a negotiation proves it is ready.
set -euo pipefail

host="${1:-127.0.0.1}"
share="${SMB_TEST_SHARE:-nutest}"
username="${SMB_TEST_USERNAME:-nutest}"
password="${SMB_TEST_PASSWORD:-nutest-password}"

if ! command -v smbclient >/dev/null; then
  sudo apt-get update
  sudo apt-get install -y --no-install-recommends smbclient
fi

timeout 90 bash -c '
  until smbclient "//$0/$1" -U "$2%$3" -m SMB3 --client-protection=encrypt -c "ls" >/dev/null 2>&1; do sleep 1; done
' "$host" "$share" "$username" "$password" || {
  echo "::error::Samba did not accept an SMB3 session within 90 seconds" >&2
  smbclient "//$host/$share" -U "$username%$password" -m SMB3 --client-protection=encrypt -c "ls" || true
  exit 1
}
