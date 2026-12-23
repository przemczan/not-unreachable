import {
  DEFAULT_NFS_PROTOCOL,
  nfsExportPathSchema,
  nfsProtocols,
  shareHostSchema,
  shareSubfolderSchema,
  type NfsProtocol,
  type Resource,
  type ResourceChange,
  type ResourceList,
} from "@not-unreachable/contracts";
import { Alert, Input, Select, Switch } from "@not-unreachable/design-system";
import { nfsProtocolLabels } from "./resource-wording.tsx";
import { folderOf, messageOf, ShareForm, useShareForm, type ShareFormErrors } from "./share-form.tsx";

type NfsResource = Extract<Resource, { kind: "nfs" }>;
type NfsChange = Extract<ResourceChange, { kind: "nfs" }>;

interface Draft {
  readonly name: string;
  readonly host: string;
  readonly exportPath: string;
  readonly subfolder: string;
  readonly protocol: NfsProtocol;
  readonly encrypt: boolean;
}

type Field = keyof Omit<Draft, "protocol" | "encrypt">;

const connectionFields: readonly (keyof Draft)[] = ["host", "exportPath", "subfolder", "protocol", "encrypt"];

const protocolOptions = nfsProtocols.map((protocol) => ({ value: protocol, label: nfsProtocolLabels[protocol] }));

function isProtocol(value: string): value is NfsProtocol {
  return nfsProtocols.some((protocol) => protocol === value);
}

function connectionErrorsOf(draft: Draft): ShareFormErrors<Field> {
  const errors: ShareFormErrors<Field> = {};
  if (draft.host.trim() === "") errors.host = "Enter the server's name or IP address.";
  else errors.host = messageOf(shareHostSchema, draft.host);
  if (draft.exportPath.trim() === "") errors.exportPath = "Enter the exported path.";
  else errors.exportPath = messageOf(nfsExportPathSchema, draft.exportPath);
  errors.subfolder = messageOf(shareSubfolderSchema, draft.subfolder);
  return errors;
}

/** The connection settings as Add resource and Test connection send them. */
function connectionOf(draft: Draft) {
  const exportPath = nfsExportPathSchema.safeParse(draft.exportPath);
  return {
    host: draft.host.trim(),
    exportPath: exportPath.success ? exportPath.data : draft.exportPath.trim(),
    subfolder: folderOf(draft.subfolder),
    protocol: draft.protocol,
    encrypt: draft.encrypt,
  };
}

/** Only the fields that changed. */
function changeOf(resource: NfsResource, draft: Draft): NfsChange {
  const change: { -readonly [Key in keyof NfsChange]: NfsChange[Key] } = { kind: "nfs" };
  const name = draft.name.trim();
  const connection = connectionOf(draft);
  if (name !== resource.name) change.name = name;
  if (connection.host !== resource.host) change.host = connection.host;
  if (connection.exportPath !== resource.exportPath) change.exportPath = connection.exportPath;
  if (connection.subfolder !== resource.subfolder) change.subfolder = connection.subfolder;
  if (connection.protocol !== resource.protocol) change.protocol = connection.protocol;
  if (connection.encrypt !== resource.encrypt) change.encrypt = connection.encrypt;
  return change;
}

export interface NfsShareFormProps {
  readonly formId: string;
  readonly resource: NfsResource | null;
  /** Who the NFS server must let write, as it has no sign-in. */
  readonly serviceUser: ResourceList["serviceUser"];
  readonly onDone: () => void;
}

/** The NFS share form of the resource Drawer: connection settings, Test connection and Save. */
export function NfsShareForm({ formId, resource, serviceUser, onDone }: NfsShareFormProps) {
  const form = useShareForm<Field, Draft>({
    initial: {
      name: resource?.name ?? "",
      host: resource?.host ?? "",
      exportPath: resource?.exportPath ?? "",
      subfolder: resource?.subfolder ?? "",
      protocol: resource?.protocol ?? DEFAULT_NFS_PROTOCOL,
      encrypt: resource?.encrypt ?? false,
    },
    connectionFields,
    connectionErrorsOf,
    checkRequestOf: (draft) => ({ kind: "nfs", ...connectionOf(draft) }),
    newResourceOf: (draft) => ({ kind: "nfs", name: draft.name.trim(), ...connectionOf(draft) }),
    editing: resource === null ? null : { id: resource.id, changeOf: (draft) => changeOf(resource, draft) },
    onDone,
  });
  const { draft, field, update } = form;

  return (
    <ShareForm
      formId={formId}
      form={form}
      share={{ kind: "nfs", encrypt: draft.encrypt, serviceUser }}
      encrypted={draft.encrypt}
      testHint="Connects to the share without saving anything."
    >
      <Alert tone="info" title="NFS has no password">
        The NFS server decides by this server's address and by user ID. Let user ID {serviceUser.uid} and group ID {serviceUser.gid} write
        to the exported folder.
      </Alert>
      <Input
        label="Server"
        hint="The host name or IP address of the computer that has the share."
        placeholder="nas.local"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        inputClassName="type-mono"
        {...field("host")}
      />
      <Input
        label="Exported path"
        hint="The path the server exports, such as /volume1/media."
        placeholder="/volume1/media"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        inputClassName="type-mono"
        {...field("exportPath")}
      />
      <Input
        label="Folder in share"
        hint="Optional. A folder inside the share, such as Photos/2026. Leave it empty for the share's top folder."
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        inputClassName="type-mono"
        {...field("subfolder")}
      />
      <Select
        label="Protocol"
        hint="NFS 4.2 suits most servers. Pick an older one only if the server needs it."
        options={protocolOptions}
        value={draft.protocol}
        onChange={(value) => {
          if (isProtocol(value)) update({ protocol: value });
        }}
      />
      <Switch
        label="Encrypt traffic (TLS)"
        description="The server must be set up for NFS over TLS, and this server must trust its certificate."
        checked={draft.encrypt}
        onChange={(checked) => update({ encrypt: checked })}
      />
    </ShareForm>
  );
}
