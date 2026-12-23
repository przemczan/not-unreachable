import {
  DEFAULT_SMB_PROTOCOL,
  smbDomainSchema,
  smbEncrypts,
  shareHostSchema,
  smbPasswordSchema,
  smbProtocols,
  smbShareSchema,
  shareSubfolderSchema,
  smbUsernameSchema,
  type Resource,
  type ResourceChange,
  type SmbProtocol,
} from "@not-unreachable/contracts";
import { Input, PasswordInput, Select, Switch } from "@not-unreachable/design-system";
import { smbProtocolLabels } from "./resource-wording.tsx";
import { folderOf, messageOf, ShareForm, useShareForm, type ShareFormErrors } from "./share-form.tsx";

type SmbResource = Extract<Resource, { kind: "smb" }>;
type SmbChange = Extract<ResourceChange, { kind: "smb" }>;

interface Draft {
  readonly name: string;
  readonly host: string;
  readonly share: string;
  readonly subfolder: string;
  readonly username: string;
  readonly password: string;
  readonly domain: string;
  readonly protocol: SmbProtocol;
  /** The Switch's own state; SMB 2.1 never encrypts, whatever it says (smbEncrypts). */
  readonly encrypt: boolean;
}

type Field = keyof Omit<Draft, "protocol" | "encrypt">;

/** The fields that make up the connection: changing one makes the last Test connection stale. */
const connectionFields: readonly (keyof Draft)[] = ["host", "share", "subfolder", "username", "password", "domain", "protocol", "encrypt"];

const protocolOptions = smbProtocols.map((protocol) => ({ value: protocol, label: smbProtocolLabels[protocol] }));

function isProtocol(value: string): value is SmbProtocol {
  return smbProtocols.some((protocol) => protocol === value);
}

/** The saved password goes only to the server it was saved for, so another server needs it again. */
function needsPassword(resource: SmbResource | null, draft: Draft): boolean {
  return resource === null || draft.host.trim() !== resource.host;
}

function connectionErrorsOf(draft: Draft, passwordRequired: boolean): ShareFormErrors<Field> {
  const errors: ShareFormErrors<Field> = {};
  if (draft.host.trim() === "") errors.host = "Enter the server's name or IP address.";
  else errors.host = messageOf(shareHostSchema, draft.host);
  if (draft.share.trim() === "") errors.share = "Enter the share's name.";
  else errors.share = messageOf(smbShareSchema, draft.share);
  errors.subfolder = messageOf(shareSubfolderSchema, draft.subfolder);
  if (draft.username.trim() === "") errors.username = "Enter the user name.";
  else errors.username = messageOf(smbUsernameSchema, draft.username);
  if (draft.password !== "") errors.password = messageOf(smbPasswordSchema, draft.password);
  else if (passwordRequired) errors.password = "Enter the password.";
  errors.domain = messageOf(smbDomainSchema, draft.domain);
  return errors;
}

/** The connection settings as Add resource and Test connection send them. */
function connectionOf(draft: Draft) {
  return {
    host: draft.host.trim(),
    share: draft.share.trim(),
    subfolder: folderOf(draft.subfolder),
    username: draft.username.trim(),
    domain: draft.domain.trim(),
    protocol: draft.protocol,
    encrypt: smbEncrypts(draft.protocol, draft.encrypt),
  };
}

/** Only the fields that changed; an empty password keeps the saved one. */
function changeOf(resource: SmbResource, draft: Draft): SmbChange {
  const change: { -readonly [Key in keyof SmbChange]: SmbChange[Key] } = { kind: "smb" };
  const name = draft.name.trim();
  const connection = connectionOf(draft);
  if (name !== resource.name) change.name = name;
  if (connection.host !== resource.host) change.host = connection.host;
  if (connection.share !== resource.share) change.share = connection.share;
  if (connection.subfolder !== resource.subfolder) change.subfolder = connection.subfolder;
  if (connection.username !== resource.username) change.username = connection.username;
  if (connection.domain !== resource.domain) change.domain = connection.domain;
  if (connection.protocol !== resource.protocol) change.protocol = connection.protocol;
  if (connection.encrypt !== smbEncrypts(resource.protocol, resource.encrypt)) change.encrypt = connection.encrypt;
  if (draft.password !== "") change.password = draft.password;
  return change;
}

export interface SmbShareFormProps {
  readonly formId: string;
  readonly resource: SmbResource | null;
  readonly onDone: () => void;
}

/** The SMB share form of the resource Drawer: connection settings, Test connection and Save. */
export function SmbShareForm({ formId, resource, onDone }: SmbShareFormProps) {
  const form = useShareForm<Field, Draft>({
    initial: {
      name: resource?.name ?? "",
      host: resource?.host ?? "",
      share: resource?.share ?? "",
      subfolder: resource?.subfolder ?? "",
      username: resource?.username ?? "",
      password: "",
      domain: resource?.domain ?? "",
      protocol: resource?.protocol ?? DEFAULT_SMB_PROTOCOL,
      // A share saved on 2.1 has encryption off; it is on again if the admin picks a newer protocol.
      encrypt: resource === null || resource.protocol === "2.1" ? true : resource.encrypt,
    },
    connectionFields,
    connectionErrorsOf: (draft) => connectionErrorsOf(draft, needsPassword(resource, draft)),
    checkRequestOf: (draft) =>
      draft.password === "" && resource !== null
        ? { kind: "smb", ...connectionOf(draft), resourceId: resource.id }
        : { kind: "smb", ...connectionOf(draft), password: draft.password },
    newResourceOf: (draft) => ({ kind: "smb", name: draft.name.trim(), ...connectionOf(draft), password: draft.password }),
    editing: resource === null ? null : { id: resource.id, changeOf: (draft) => changeOf(resource, draft) },
    onDone,
  });
  const { draft, field, update } = form;
  const canEncrypt = draft.protocol !== "2.1";
  const encrypted = smbEncrypts(draft.protocol, draft.encrypt);

  return (
    <ShareForm
      formId={formId}
      form={form}
      share={{ kind: "smb" }}
      encrypted={encrypted}
      testHint="Signs in to the share without saving anything."
    >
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
        label="Share"
        hint="The share's name on the server, without slashes."
        placeholder="files"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        inputClassName="type-mono"
        {...field("share")}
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
      <Input label="Username" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} {...field("username")} />
      <PasswordInput
        label="Password"
        autoComplete="new-password"
        hint={
          resource === null
            ? "Kept encrypted. It is never shown again."
            : needsPassword(resource, draft)
              ? "Enter it again: the saved password is only sent to the server it was saved for."
              : resource.smbPasswordSet
                ? "Leave empty to keep the saved password."
                : "No password is saved yet."
        }
        {...field("password")}
      />
      <Input
        label="Domain"
        hint="Optional. Only for a server that asks for one, such as a Windows domain."
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        {...field("domain")}
      />
      <Select
        label="Protocol"
        hint="SMB 3.1.1 suits most servers. Pick an older one only if the server needs it."
        options={protocolOptions}
        value={draft.protocol}
        onChange={(value) => {
          if (isProtocol(value)) update({ protocol: value });
        }}
      />
      <Switch
        label="Encrypt traffic"
        description={canEncrypt ? "Files and passwords are encrypted on the way to the share." : "SMB 2.1 can't encrypt traffic."}
        checked={encrypted}
        disabled={!canEncrypt}
        onChange={(checked) => update({ encrypt: checked })}
      />
    </ShareForm>
  );
}
