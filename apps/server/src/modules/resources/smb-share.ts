import { DEFAULT_SMB_PROTOCOL, smbEncrypts, type SmbProtocol } from "@not-unreachable/contracts";
import type { EnvelopeAad, Secrets } from "../platform/index.ts";
import { ResourceNotFoundError, SharePasswordRequiredError } from "./errors.ts";
import type { KindColumns, ResourceChangedField, ResourceKindDefinition } from "./kinds.ts";
import type { SmbMountRequest } from "./mount-requests.ts";
import type { ResourceRow } from "./schema.ts";
import { createShareMounts, shareRefusal, type ShareMountDependencies } from "./share-mount.ts";

export interface SmbShareDependencies extends ShareMountDependencies {
  /** The master key's secrets, which the stored passwords are encrypted under; the CLI has none. */
  readonly secrets: Secrets | undefined;
  readonly findResource: (id: string) => ResourceRow | undefined;
}

/** A share's connection settings, `encrypt` as it is used (never true on SMB 2.1). */
interface SmbSettings {
  readonly host: string;
  readonly share: string;
  readonly subfolder: string;
  readonly username: string;
  readonly domain: string;
  readonly protocol: SmbProtocol;
  readonly encrypt: boolean;
}

/** The connection fields `resource.changed` may name, in the audit's order. */
const CHANGE_FIELDS = [
  "host",
  "share",
  "subfolder",
  "username",
  "password",
  "domain",
  "protocol",
  "encrypt",
] as const satisfies readonly ResourceChangedField[];

function normalise(settings: SmbSettings): SmbSettings {
  return { ...settings, encrypt: smbEncrypts(settings.protocol, settings.encrypt) };
}

function settingsOf(input: SmbSettings): SmbSettings {
  const { host, share, subfolder, username, domain, protocol, encrypt } = input;
  return normalise({ host, share, subfolder, username, domain, protocol, encrypt });
}

function storedSettings(row: ResourceRow): SmbSettings {
  return normalise({
    host: row.smbHost ?? "",
    share: row.smbShare ?? "",
    subfolder: row.smbSubfolder ?? "",
    username: row.smbUsername ?? "",
    domain: row.smbDomain ?? "",
    protocol: row.smbProtocol ?? DEFAULT_SMB_PROTOCOL,
    encrypt: row.smbEncrypt ?? true,
  });
}

function settingsColumns(settings: SmbSettings): KindColumns {
  return {
    smbHost: settings.host,
    smbShare: settings.share,
    smbSubfolder: settings.subfolder,
    smbUsername: settings.username,
    smbDomain: settings.domain,
    smbProtocol: settings.protocol,
    smbEncrypt: settings.encrypt,
  };
}

function passwordAad(id: string): EnvelopeAad {
  return { table: "resources", column: "smb_password", rowId: id };
}

function requestOf(settings: SmbSettings, password: string): SmbMountRequest {
  const { host, share, subfolder, username, domain, protocol, encrypt } = settings;
  return { host, share, subfolder, username, password, domain, vers: protocol, seal: encrypt };
}

/** The `smb` kind: a share on an SMB server, mounted by the root helper (smb.md). */
export function createSmbShareKind(dependencies: SmbShareDependencies): ResourceKindDefinition<"smb"> {
  const mounts = createShareMounts("cifs", dependencies);

  const requireSecrets = (): Secrets => {
    if (dependencies.secrets === undefined) throw new Error("SMB shares need the master key");
    return dependencies.secrets;
  };
  const encryptPassword = (id: string, password: string): string => requireSecrets().encrypt("smb", passwordAad(id), password);
  const storedPassword = (row: ResourceRow): string => {
    if (row.smbPassword === null) throw new Error("The SMB share has no stored password");
    return requireSecrets().decrypt("smb", passwordAad(row.id), row.smbPassword);
  };

  /**
   * The stored password, for the server it was saved for only: sent to another one, whoever can
   * change the host would get a sign-in attempt with it to crack or relay.
   */
  const storedPasswordFor = (row: ResourceRow, host: string): string => {
    if (host !== storedSettings(row).host) throw new SharePasswordRequiredError();
    return storedPassword(row);
  };

  /** Test connection on a saved share with the password left out: the stored one. */
  const testPassword = (resourceId: string | undefined, host: string): string => {
    const row = resourceId === undefined ? undefined : dependencies.findResource(resourceId);
    if (row?.kind !== "smb") throw new ResourceNotFoundError();
    return storedPasswordFor(row, host);
  };

  return {
    kind: "smb",

    async prepare(input, id) {
      // Before mounting: a share mounted for a password that can't be stored would stay mounted.
      requireSecrets();
      const mounted = await mounts.mount(id, requestOf(settingsOf(input), input.password));
      if (!mounted.ok) return shareRefusal(mounted.reason);
      return {
        ok: true,
        realPath: mounted.realPath,
        columns: { ...settingsColumns(settingsOf(input)), smbPassword: encryptPassword(id, input.password) },
      };
    },

    async prepareChange(row, change) {
      requireSecrets();
      const current = storedSettings(row);
      const next = normalise({
        host: change.host ?? current.host,
        share: change.share ?? current.share,
        subfolder: change.subfolder ?? current.subfolder,
        username: change.username ?? current.username,
        domain: change.domain ?? current.domain,
        protocol: change.protocol ?? current.protocol,
        encrypt: change.encrypt ?? current.encrypt,
      });
      // A password given counts as changed: the stored one is never compared in clear text.
      const fields = CHANGE_FIELDS.filter((field) =>
        field === "password" ? change.password !== undefined : next[field] !== current[field],
      );
      if (fields.length === 0) return { ok: true, fields: [] };
      // Before the unit stops: a refused change leaves the share as it was.
      const password = change.password ?? storedPasswordFor(row, next.host);

      const mounted = await mounts.replace(row, requestOf(next, password), () => requestOf(current, storedPassword(row)));
      if (!mounted.ok) return shareRefusal(mounted.reason);
      return {
        ok: true,
        fields,
        realPath: mounted.realPath,
        columns: {
          ...settingsColumns(next),
          ...(change.password === undefined ? {} : { smbPassword: encryptPassword(row.id, change.password) }),
        },
      };
    },

    activate: async (row) => mounts.activate(row, () => requestOf(storedSettings(row), storedPassword(row))),
    deactivate: async (id) => mounts.deactivate(id),
    test: async (input) => mounts.test(requestOf(settingsOf(input), input.password ?? testPassword(input.resourceId, input.host))),
    isReachable: async (row) => mounts.isReachable(row),
    onStartup: async () => undefined,
    dueForRetry: () => mounts.dueForRetry(),

    present(row) {
      const { host, share, subfolder, username, domain, protocol, encrypt } = storedSettings(row);
      return { kind: "smb", host, share, subfolder, username, domain, protocol, encrypt, smbPasswordSet: row.smbPassword !== null };
    },
  };
}
