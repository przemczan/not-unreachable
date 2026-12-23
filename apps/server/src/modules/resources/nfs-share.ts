import { DEFAULT_NFS_PROTOCOL, type NfsProtocol } from "@not-unreachable/contracts";
import type { KindColumns, ResourceChangedField, ResourceKindDefinition } from "./kinds.ts";
import type { NfsMountRequest } from "./mount-requests.ts";
import type { ResourceRow } from "./schema.ts";
import { createShareMounts, shareRefusal, type ShareMountDependencies } from "./share-mount.ts";

interface NfsSettings {
  readonly host: string;
  readonly exportPath: string;
  readonly subfolder: string;
  readonly protocol: NfsProtocol;
  readonly encrypt: boolean;
}

/** The connection fields `resource.changed` may name, in the audit's order. */
const CHANGE_FIELDS = ["host", "exportPath", "subfolder", "protocol", "encrypt"] as const satisfies readonly ResourceChangedField[];

function storedSettings(row: ResourceRow): NfsSettings {
  return {
    host: row.nfsHost ?? "",
    exportPath: row.nfsExportPath ?? "",
    subfolder: row.nfsSubfolder ?? "",
    protocol: row.nfsProtocol ?? DEFAULT_NFS_PROTOCOL,
    encrypt: row.nfsEncrypt ?? false,
  };
}

function settingsColumns(settings: NfsSettings): KindColumns {
  return {
    nfsHost: settings.host,
    nfsExportPath: settings.exportPath,
    nfsSubfolder: settings.subfolder,
    nfsProtocol: settings.protocol,
    nfsEncrypt: settings.encrypt,
  };
}

function requestOf({ host, exportPath, subfolder, protocol, encrypt }: NfsSettings): NfsMountRequest {
  return { kind: "nfs", host, exportPath, subfolder, vers: protocol, tls: encrypt };
}

/** The `nfs` kind: a folder an NFS server exports, mounted by the root helper (nfs.md). */
export function createNfsShareKind(dependencies: ShareMountDependencies): ResourceKindDefinition<"nfs"> {
  const mounts = createShareMounts("nfs4", dependencies);

  return {
    kind: "nfs",

    async prepare(input, id) {
      const mounted = await mounts.mount(id, requestOf(input));
      if (!mounted.ok) return shareRefusal(mounted.reason);
      return { ok: true, realPath: mounted.realPath, columns: settingsColumns(input) };
    },

    async prepareChange(row, change) {
      const current = storedSettings(row);
      const next: NfsSettings = {
        host: change.host ?? current.host,
        exportPath: change.exportPath ?? current.exportPath,
        subfolder: change.subfolder ?? current.subfolder,
        protocol: change.protocol ?? current.protocol,
        encrypt: change.encrypt ?? current.encrypt,
      };
      const fields = CHANGE_FIELDS.filter((field) => next[field] !== current[field]);
      if (fields.length === 0) return { ok: true, fields: [] };

      const mounted = await mounts.replace(row, requestOf(next), () => requestOf(current));
      if (!mounted.ok) return shareRefusal(mounted.reason);
      return { ok: true, fields, realPath: mounted.realPath, columns: settingsColumns(next) };
    },

    activate: async (row) => mounts.activate(row, () => requestOf(storedSettings(row))),
    deactivate: async (id) => mounts.deactivate(id),
    test: async (input) => mounts.test(requestOf(input)),
    isReachable: async (row) => mounts.isReachable(row),
    onStartup: async () => undefined,
    dueForRetry: () => mounts.dueForRetry(),
    present: (row) => ({ kind: "nfs", ...storedSettings(row) }),
  };
}
