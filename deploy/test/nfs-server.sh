#!/bin/bash
# The NFS server of the tests: the kernel's own, on the CI runner itself (Ubuntu), run as root. Used by
# the job `nfs` of the CI workflow and by the Install workflow's propagation tests.
#
#   nfs-server.sh start <uid> <gid>   installs and starts it, with the exports below; the writable
#                                     ones belong to <uid>:<gid>, the service user's
#   nfs-server.sh tls <uid> <gid>     adds an export that takes only NFS over TLS, with a test CA
#   nfs-server.sh block | unblock     drops every packet to and from it, as a server that lost its
#                                     power or network would, and lets them through again
#
# It answers at 192.0.2.10 (nfs.test), an address of this host's loopback interface. A client's address
# there is the one it connects to, so 192.0.2.11, the same server, makes a client no export allows.
set -euo pipefail

readonly EXPORT_ROOT=/srv/nfs-test
readonly EXPORTS_DIR=/etc/exports.d
readonly SERVER_NAME=nfs.test
readonly SERVER_ADDRESS=192.0.2.10
readonly REFUSED_ADDRESS=192.0.2.11
readonly OTHER_CLIENT=192.0.2.99
readonly TLS_DIR=/etc/nfs-test-tls
readonly TLSHD_CONFIG=/etc/tlshd.conf
readonly FIREWALL_TABLE=nfs_test

usage() {
  sed -n '5,9p' "$0" >&2
  exit 2
}

require_ids() {
  [[ "${1:-}" =~ ^[0-9]+$ && "${2:-}" =~ ^[0-9]+$ ]] || usage
}

install_packages() {
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  apt-get install -y -q --no-install-recommends "$@"
}

start() {
  local uid="$1" gid="$2" address
  install_packages nfs-kernel-server nftables

  for address in "$SERVER_ADDRESS" "$REFUSED_ADDRESS"; do
    ip address replace "$address/32" dev lo
  done
  grep -qw "$SERVER_NAME" /etc/hosts || printf '%s %s\n' "$SERVER_ADDRESS" "$SERVER_NAME" >>/etc/hosts

  install -d -m 0755 "$EXPORT_ROOT" "$EXPORT_ROOT/root-owned"
  install -d -m 0750 -o "$uid" -g "$gid" "$EXPORT_ROOT/shared" "$EXPORT_ROOT/read-only" "$EXPORT_ROOT/other-host"
  # root_squash is the default. The AlmaLinux VM reaches the runner through QEMU's user network, so as
  # 127.0.0.1 and from an unprivileged port; every other client must use a reserved one ("secure").
  install -d -m 0755 "$EXPORTS_DIR"
  cat >"$EXPORTS_DIR/nfs-test.exports" <<EXPORTS
$EXPORT_ROOT/shared $SERVER_ADDRESS(rw,sync,no_subtree_check) 127.0.0.1(rw,sync,no_subtree_check,insecure)
$EXPORT_ROOT/read-only $SERVER_ADDRESS(ro,sync,no_subtree_check)
$EXPORT_ROOT/root-owned $SERVER_ADDRESS(rw,sync,no_subtree_check)
$EXPORT_ROOT/other-host $OTHER_CLIENT(rw,sync,no_subtree_check)
EXPORTS

  # Short, so the lease runs out within the test's outage, as the 90-second default would in a longer
  # one, and no test waits for the grace period after a start.
  install -d -m 0755 /etc/nfs.conf.d
  printf '[nfsd]\nlease-time=10\ngrace-time=10\n' >/etc/nfs.conf.d/nfs-test.conf
  systemctl restart nfs-server.service
  exportfs -ra
  exportfs -s
  # shellcheck disable=SC2016 # the inner script expands its own $0.
  timeout 30 bash -c 'until (exec 3<>"/dev/tcp/$0/2049") 2>/dev/null; do sleep 1; done' "$SERVER_ADDRESS" || {
    echo "::error::the NFS server did not start listening within 30 seconds" >&2
    exit 1
  }
}

make_certificates() {
  install -d -m 0700 "$TLS_DIR"
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=NFS test CA" \
    -keyout "$TLS_DIR/ca.key" -out "$TLS_DIR/ca.crt"
  openssl req -new -newkey rsa:2048 -nodes -subj "/CN=$SERVER_NAME" \
    -keyout "$TLS_DIR/server.key" -out "$TLS_DIR/server.csr"
  printf 'subjectAltName=DNS:%s\nbasicConstraints=critical,CA:FALSE\n' "$SERVER_NAME" >"$TLS_DIR/server.ext"
  openssl x509 -req -days 2 -in "$TLS_DIR/server.csr" -CA "$TLS_DIR/ca.crt" -CAkey "$TLS_DIR/ca.key" -CAcreateserial \
    -extfile "$TLS_DIR/server.ext" -out "$TLS_DIR/server.crt"
  # tlshd refuses a certificate or a key with any other mode.
  chmod 0644 "$TLS_DIR/server.crt"
  chmod 0600 "$TLS_DIR/server.key"
}

tls() {
  local uid="$1" gid="$2"
  install_packages ktls-utils openssl ca-certificates
  make_certificates
  # tlshd trusts the system's certificate authorities, as on a real host.
  install -m 0644 "$TLS_DIR/ca.crt" /usr/local/share/ca-certificates/nfs-test-ca.crt
  update-ca-certificates
  # One tlshd answers for both ends here: the server's side and the mount's.
  cat >"$TLSHD_CONFIG" <<CONFIG
[main]
debug=1

[authenticate.server]
x509.certificate=$TLS_DIR/server.crt
x509.private_key=$TLS_DIR/server.key
CONFIG
  systemctl enable tlshd.service
  systemctl restart tlshd.service

  install -d -m 0750 -o "$uid" -g "$gid" "$EXPORT_ROOT/tls"
  printf '%s %s(rw,sync,no_subtree_check,xprtsec=tls)\n' "$EXPORT_ROOT/tls" "$SERVER_ADDRESS" \
    >"$EXPORTS_DIR/nfs-test-tls.exports"
  exportfs -ra
  exportfs -s
}

unblock() {
  nft delete table inet "$FIREWALL_TABLE" 2>/dev/null || true
}

block() {
  unblock
  nft --file - <<RULES
table inet $FIREWALL_TABLE {
  chain input {
    type filter hook input priority filter; policy accept;
    tcp dport 2049 drop
    tcp sport 2049 drop
  }
}
RULES
}

case "${1:-}" in
  start)
    require_ids "${2:-}" "${3:-}"
    start "$2" "$3"
    ;;
  tls)
    require_ids "${2:-}" "${3:-}"
    tls "$2" "$3"
    ;;
  block) block ;;
  unblock) unblock ;;
  *) usage ;;
esac
