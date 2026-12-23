# NFS shares

An NFS share is mounted the way an SMB share is: the kernel makes it a folder,
through the root mount helper, its unit, the polkit rule and the request file of
[smb.md](smb.md#what-happens-underneath). Files, uploads, share links and the
home root see an ordinary folder. This page holds only what is different for
NFS.

## Decisions

- **NFS 4 only: 4.2 (the default), 4.1, and 4.0 for older servers.**
  - It uses one TCP port, 2049, and has locking built in.
  - *Rejected:* NFS 3. It needs rpcbind and several more services and ports on
    both sides, and its locking is a separate protocol. The installer disables
    the rpcbind that the client packages bring along.
- **Ordinary NFS sign-in (`sec=sys`), with optional TLS.**
  - With `sec=sys` there is no password. The server decides by this host's
    address and by the user ID each request carries.
  - NFS over TLS (`xprtsec=tls`) encrypts the traffic and proves the server's
    identity by its certificate. It is off by default, since few servers are set
    up for it, and the "Traffic to this share is not encrypted" warning shows
    while it is off.
  - *Rejected for now:* Kerberos (`sec=krb5p`). It needs a realm, a keytab and
    `rpc.gssd` on this host, which the admin can't set up from the web app.
    Also a client certificate of our own (`xprtsec=mtls`), which needs a key to
    be stored and handed to `tlshd`.
- **`soft` mounts.** See [Mount options](#mount-options).

## Adding a share

**Admin → Resources → Add resource → NFS share.** Fields: *Name*, *Server* (host
name or IP), *Exported path*, *Folder in share* (optional), *Protocol* and
*Encrypt traffic (TLS)*. The form shows the user ID and group ID the server must
let write. **Test connection**, **Save**, changing, Retry and Remove work as they
do for SMB. There is no secret to store, so nothing asks for a password again.

## Who may write

SMB signs in as one account, and `forceuid` makes everything in the mount belong
to the service user. NFS has neither. The server sees the service user's own
numeric IDs (2000 for both unless the installer was given another), so:

- The exported folder must be writable by that user ID or group ID on the server.
  `storage` checks this when it takes the mount as a root. A share that fails is
  refused with `share-not-writable`, and the message names both IDs.
- With root squash (the usual default), the server treats root as `nobody`. The
  helper mounts as root, so the folders leading to a *Folder in share* should be
  searchable by everyone on the server. This follows from how the kernel looks up
  the path, and no test covers it.
- The server's own owners and modes show through on this host. A file that is
  readable by everyone on the server would be readable by every local user here,
  so `/srv/not-unreachable/mounts/` is `root:not-unreachable 0750`, and only root
  and the service can enter it.

## The request and the exit codes

The request is a JSON object with exactly these fields:

```
{ "kind": "nfs", host, exportPath, subfolder, vers, tls }
```

`kind` tells the helper which kind it is. A request without it is an SMB request,
whose own list of fields has no `kind`, so neither kind accepts the other's
fields and the SMB checks are as strict as before.

- `host` follows the SMB rule, and may not start with `-`, as `mount.nfs4` would
  read the address as an option. An IPv6 address is put in brackets.
- `exportPath` is `/`, or `/` followed by up to 1024 characters of
  `/`-separated segments that follow the SMB segment rule. `subfolder` follows
  the SMB rule. So neither holds a comma, `=`, `:`, a control character, `.` or
  `..` as a segment, or an empty segment.
- `vers` is `4.2`, `4.1` or `4.0`. `tls` is a boolean.

The helper runs `mount.nfs4 <host>:<path> <mount point> -o <options>`. No
credentials file is written.

`mount.nfs4` exits with 32 whatever went wrong, so the helper reads its message
(always English, as the unit has no locale) and never repeats it, since it holds
the address. Besides the codes in [smb.md](smb.md#what-happens-underneath):

| Code | Meaning | Reason shown |
|---|---|---|
| 11 | the server couldn't be resolved or reached, or `mount.nfs4` timed out | `unreachable` |
| 12 | no such export or folder | `no-share` |
| 13 | the server or this host doesn't support the version or TLS | `not-supported` |
| 16 | the server refused this host, or the TLS certificate was refused | `access-denied` |
| 17 | `mount.nfs4` isn't installed, as after an update from Settings on an older install | `client-missing` |

A Linux NFSv4 server hides an export meant for other hosts, so that mistake shows
as `no-share`, not `access-denied`. `access-denied` comes from a server that lets
this host into nothing at all. The message for `no-share` mentions both causes.

## Mount options

Set by the helper, never by the app:

```
vers=<4.2|4.1|4.0>,sec=sys,soft,timeo=100,retrans=2,retry=0,
nosuid,nodev,noexec[,xprtsec=tls]
```

- `soft,timeo=100,retrans=2`: a request the server doesn't answer fails after
  about a minute (10, 20, then 30 seconds) instead of hanging forever.
  - *The risk:* a write the server hadn't confirmed can be lost when the mount
    gives up. An upload is written under a temporary name and synced before it
    gets its real name, so a lost server fails the upload, and the app never
    shows a half-written file under its real name.
  - *Rejected:* `hard`, the NFS default. Every request to a lost server would
    hang until it came back, and each one holds a thread of Node's small file
    thread pool, so one lost share would soon block the others too. With
    `soft` they are held for about a minute at most.
- `retry=0`: one try. `mount.nfs4` would otherwise go on for two minutes, past
  the helper's 25-second limit.
- `nosuid,nodev,noexec`: as for SMB. A server can present symlinks, and the
  path-safety layer refuses them.
- `xprtsec=tls` is left out when TLS is off, since an older kernel or `nfs-utils`
  refuses the option itself.

The unit's capabilities are the same as for SMB. The server usually asks for a
client port below 1024, but a kernel worker binds it, outside the unit's
capability set.

## TLS

The kernel hands each TLS handshake to `tlshd` (package `ktls-utils`), which the
installer enables where the distribution has it. Ubuntu 24.04, Debian 13, Fedora
and RHEL 9 and 10 do; Debian 12 doesn't, so TLS doesn't work there.

- *Server* must be the name in the server's certificate.
- The certificate must come from an authority in this host's system trust store.
  A private one is added there by the server's administrator
  ([install.md](../install.md#nfs-shares)).

## When the server goes away

This holds for SMB shares too.

- A job runs every minute. It calls `statfs` on each available share
  (`checkReachable`), since the kernel may answer a plain `stat` from its cache.
  When a share doesn't answer, it is checked again as at startup, and becomes
  `unavailable` with the reason `unreachable`.
- Until the job notices, a request for a file on that share fails with a 500 once
  the mount gives up. One that opens a file while an NFSv4 client is renewing its
  expired lease waits until the server is back instead: `soft` doesn't bound that
  wait. So the check of a mount that is still there calls `statfs` first, and
  opens nothing on a server that doesn't answer it.
- The mount is kept, so the kernel can reconnect it. The automatic retries of
  [smb.md](smb.md#after-a-reboot-or-a-lost-connection) make the resource available
  again once the server answers.
- At startup the shares are checked at the same time, so several lost servers
  don't add up. One alone can hold the check for a minute or two, which the
  service's `TimeoutStartSec=4min` allows for.
- **Unmounting** tries a plain `umount` for 10 seconds. Only if that times out
  does the helper run `umount -f -l`, which gives up what the server still owes
  and detaches the mount. It is never the first try, as it would cut off requests
  a working server is still answering. The kernel may have detached the mount
  before it began to wait for the server, so the helper looks at
  `/proc/self/mountinfo` after each try, and a mount that is gone is a success.
- The kernel keeps the address it resolved when it mounted the share. If the
  server gets another address under the same name, the admin changes a connection
  setting of the resource, which mounts it afresh. Removing it and adding it again
  also works, but not for a resource that holds homes.

## Testing

- **Unit:** the `nfs` kind, the request files, the lost-server check and the
  helper's validation, options, failure messages and unmounting, all part of
  `pnpm test`.
- **Helper as root:** `pnpm test:helper-root` also feeds the helper hostile NFS
  requests.
- **Integration:** `pnpm test:nfs` (the CI job `nfs`) runs against the CI
  runner's own kernel NFS server (`deploy/test/nfs-server.sh`), as the service
  user, through the installed helper, unit and polkit rule. It covers a wrong
  path, a refused host, a server that doesn't answer, Test connection, an export
  that takes only TLS, then add → upload → Range download → delete, an outage and
  the recovery from it, and remove. It needs root and the `nfs` kernel module, so
  it runs only in CI.
- **Propagation:** `deploy/test/propagation.sh nfs` runs in the Install workflow
  on Ubuntu 24.04 and on AlmaLinux 9 with SELinux enforcing. It checks what
  [smb.md](smb.md#mount-propagation-and-the-hardened-service) lists, with the NFS
  options, and that another local user can't list the share.
