import {
  problemTypes,
  RESOURCE_NAME_MAX_CHARACTERS,
  type NewResource,
  type Resource,
  type ResourceChange,
  type ResourceCheckRequest,
} from "@not-unreachable/contracts";
import { Alert, Button, Icon, Input, useToast } from "@not-unreachable/design-system";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type * as React from "react";
import type { z } from "zod";
import { api } from "../api/index.ts";
import { errorProp, isProblem, problemMessage } from "../lib/index.ts";
import { resourcesQueryKey, saveMutationKey } from "./resource-keys.ts";
import {
  isShareCheck,
  ShareCheckAlert,
  shareRefusalOf,
  UNENCRYPTED_WARNING,
  type ShareCheck,
  type ShareContext,
} from "./resource-wording.tsx";

export type ShareFormErrors<Field extends string> = { [Key in Field]?: string | undefined };

/** The schema's message as a sentence, or undefined when the value is fine. */
export function messageOf(schema: z.ZodType, value: string): string | undefined {
  const parsed = schema.safeParse(value);
  return parsed.success ? undefined : `${parsed.error.issues[0]?.message ?? "Check this field"}.`;
}

/** The folder in the share as the server stores it: no slashes at either end. */
export function folderOf(subfolder: string): string {
  return subfolder.trim().replace(/^\/+|\/+$/g, "");
}

function nameErrorOf(name: string): string | undefined {
  const trimmed = name.trim();
  if (trimmed === "") return "Enter a name.";
  return trimmed.length > RESOURCE_NAME_MAX_CHARACTERS ? `Use at most ${RESOURCE_NAME_MAX_CHARACTERS} characters.` : undefined;
}

function hasErrors(errors: ShareFormErrors<string>): boolean {
  return Object.values(errors).some((message) => message !== undefined);
}

export interface ShareFormOptions<Field extends string, Draft> {
  readonly initial: Draft;
  /** The fields that make up the connection: changing one makes the last Test connection stale. */
  readonly connectionFields: readonly (keyof Draft)[];
  readonly connectionErrorsOf: (draft: Draft) => ShareFormErrors<Field>;
  readonly checkRequestOf: (draft: Draft) => ResourceCheckRequest;
  readonly newResourceOf: (draft: Draft) => NewResource;
  /** The saved share and what of it the draft changes; null for a new share. */
  readonly editing: { readonly id: Resource["id"]; readonly changeOf: (draft: Draft) => ResourceChange } | null;
  readonly onDone: () => void;
}

/** The state both share forms have: the draft, Test connection and Save. */
export function useShareForm<Field extends string, Draft extends Readonly<Record<Field | "name", string>>>({
  initial,
  connectionFields,
  connectionErrorsOf,
  checkRequestOf,
  newResourceOf,
  editing,
  onDone,
}: ShareFormOptions<Field, Draft>) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<Draft>(initial);
  const [errors, setErrors] = useState<ShareFormErrors<Field | "name">>({});
  /** The last "Test connection" result or refused save, for the settings it was about. */
  const [result, setResult] = useState<ShareCheck | null>(null);

  const check = useMutation({
    mutationFn: (body: ResourceCheckRequest) => api("checkResource", { body }),
    onMutate: () => setResult(null),
    onSuccess: (checked) => setResult(isShareCheck(checked) ? checked : null),
  });

  const save = useMutation({
    mutationKey: saveMutationKey,
    mutationFn: (values: Draft): Promise<Resource | null> => {
      if (editing === null) return api("addResource", { body: newResourceOf(values) });
      const change = editing.changeOf(values);
      // Only the kind: nothing changed, so nothing to send.
      if (Object.keys(change).length === 1) return Promise.resolve(null);
      return api("changeResource", { params: { id: editing.id }, body: change });
    },
    onMutate: () => check.reset(),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: resourcesQueryKey });
      if (editing === null) toast.show({ tone: "success", title: "Share added" });
      else if (saved !== null) toast.show({ tone: "success", title: "Resource saved" });
      onDone();
    },
    onError: (error) => {
      const refusal = shareRefusalOf(error);
      if (refusal !== null) setResult(refusal);
      else if (isProblem(error, problemTypes.resourceNameTaken)) {
        setErrors((current) => ({ ...current, name: "Another resource already has this name." }));
      }
    },
  });

  const update = (change: Partial<Draft> | Record<string, string>) => {
    setDraft((current) => ({ ...current, ...change }));
    if (connectionFields.some((field) => field in change)) {
      setResult(null);
      check.reset();
    }
  };

  const testConnection = () => {
    const found = connectionErrorsOf(draft);
    setErrors({ ...found, name: errors.name });
    if (!hasErrors(found)) check.mutate(checkRequestOf(draft));
  };

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const found = { ...connectionErrorsOf(draft), name: nameErrorOf(draft.name) };
    setErrors(found);
    if (hasErrors(found)) return;
    setResult(null);
    save.mutate(draft);
  };

  const field = (name: Field | "name") => ({
    value: draft[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => update({ [name]: event.target.value }),
    ...errorProp(errors[name]),
  });

  const saveFailed = save.isError && shareRefusalOf(save.error) === null && !isProblem(save.error, problemTypes.resourceNameTaken);

  return { draft, result, check, save, saveFailed, field, update, testConnection, submit };
}

export interface ShareFormProps<Field extends string, Draft extends Readonly<Record<Field | "name", string>>> {
  readonly formId: string;
  readonly form: ReturnType<typeof useShareForm<Field, Draft>>;
  readonly share: ShareContext;
  /** Whether the draft's traffic is encrypted, so the warning shows when it isn't. */
  readonly encrypted: boolean;
  /** What Test connection does, beside its button. */
  readonly testHint: string;
  /** The fields between Name and the warning. */
  readonly children: React.ReactNode;
}

/** The layout both share forms have around their own fields. */
export function ShareForm<Field extends string, Draft extends Readonly<Record<Field | "name", string>>>({
  formId,
  form,
  share,
  encrypted,
  testHint,
  children,
}: ShareFormProps<Field, Draft>) {
  const { check, save, saveFailed, result, field, testConnection, submit } = form;
  return (
    <div className="flex flex-col gap-5">
      <form id={formId} noValidate onSubmit={submit} className="flex flex-col gap-4">
        {saveFailed && <Alert tone="danger">{problemMessage(save.error, "Saving did not work. Try again.")}</Alert>}
        <Input
          label="Name"
          hint="How the resource is shown in NotUnreachable."
          maxLength={RESOURCE_NAME_MAX_CHARACTERS}
          {...field("name")}
        />
        {children}
        {!encrypted && (
          <Alert tone="warning" title={UNENCRYPTED_WARNING}>
            Anyone on the network between this server and the share can read the files sent to it.
          </Alert>
        )}
        <div className="flex items-center gap-3">
          <Button variant="secondary" iconLeft={<Icon name="link" size={14} />} loading={check.isPending} onClick={testConnection}>
            Test connection
          </Button>
          <span className="type-body-sm text-fg-3">{testHint}</span>
        </div>
      </form>
      {check.isError && <Alert tone="danger">{problemMessage(check.error, "Testing the connection did not work. Try again.")}</Alert>}
      {result !== null && <ShareCheckAlert result={result} share={share} />}
    </div>
  );
}
