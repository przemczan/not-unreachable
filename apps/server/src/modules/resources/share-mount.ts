import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ResourceCheck, ShareFailure } from "@not-unreachable/contracts";
import type { AuditService } from "../audit/index.ts";
import type { Logger } from "../platform/index.ts";
import { fixRoot, list, resolveInResource, type FixedRoot, type RealPath } from "../storage/index.ts";
import type { Activation, KindRefusal } from "./kinds.ts";
import {
  deleteMountRequest,
  isMounted,
  mountAnswers,
  writeMountRequest,
  type MountRequest,
  type ShareFileSystem,
} from "./mount-requests.ts";
import type { MountRetries } from "./mount-retries.ts";
import { mountUnit, type MountOutcome, type MountRunner } from "./mount-runner.ts";
import type { ResourceRow } from "./schema.ts";

/** What mounting takes, whatever the kind of share. */
export interface ShareMountDependencies {
  readonly audit: AuditService;
  readonly logger: Logger;
  /** Each share is mounted at `<mountRoot>/<id>` by the helper. */
  readonly mountRoot: string;
  /** Where the app writes the helper's request files. */
  readonly requestsDir: string;
  readonly runner: MountRunner;
  readonly retries: MountRetries;
  /** `/proc/self/mountinfo` unless given; tests pass a file of their own. */
  readonly mountInfoPath?: string;
  /** `storage.fixRoot` unless given. */
  readonly fixRoot?: (absolute: string) => Promise<FixedRoot>;
}

export type Mounted = { readonly ok: true; readonly realPath: RealPath } | { readonly ok: false; readonly reason: ShareFailure };

/** The life of a mounted share, the same for every kind that the root helper mounts (smb.md, nfs.md). */
export interface ShareMounts {
  /** Mounts the share at `<mountRoot>/<id>` and fixes it as a root; a failure leaves nothing mounted. */
  mount(id: string, request: MountRequest): Promise<Mounted>;
  /** Mounts a saved share with new settings; when they fail, a share that was available gets its current ones back. */
  replace(row: ResourceRow, next: MountRequest, current: () => MountRequest): Promise<Mounted>;
  /** Startup and Retry: uses the mount still there from an earlier run, else mounts the stored settings again. */
  activate(row: ResourceRow, stored: () => MountRequest): Promise<Activation>;
  deactivate(id: string): Promise<void>;
  /** "Test connection": mounts under a temporary id, counts the top folder's folders and unmounts. */
  test(request: MountRequest): Promise<ResourceCheck>;
  /** Whether the share's server still answers. */
  isReachable(row: ResourceRow): Promise<boolean>;
  dueForRetry(): readonly string[];
}

/** What a `soft` mount's file operations fail with once its server stopped answering. */
const SERVER_LOST = new Set([
  "EIO",
  "ETIMEDOUT",
  "EAGAIN",
  "EHOSTDOWN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENETDOWN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ENOTCONN",
]);

function isServerLost(error: unknown): boolean {
  return error instanceof Error && "code" in error && typeof error.code === "string" && SERVER_LOST.has(error.code);
}

export function shareRefusal(reason: ShareFailure): KindRefusal {
  return { ok: false, reason, command: null, allowFromUi: false };
}

export function createShareMounts(fileSystem: ShareFileSystem, dependencies: ShareMountDependencies): ShareMounts {
  const { audit, logger, runner, retries } = dependencies;
  const fixRootAt = dependencies.fixRoot ?? fixRoot;
  const mountPointOf = (id: string): string => join(dependencies.mountRoot, id);

  /** Stops the unit; a failure is logged, as there is nothing better to do with it. */
  const stop = async (id: string): Promise<boolean> => {
    const stopped = await runner.stop(id);
    if (!stopped.ok)
      logger.error({ unit: mountUnit(id), reason: stopped.reason }, "The share couldn't be unmounted; stop the unit by hand");
    return stopped.ok;
  };

  /** Fixes the mounted share as a root; a server lost meanwhile is a failure, not an exception. */
  const fix = async (id: string): Promise<Mounted> => {
    try {
      const fixed = await fixRootAt(mountPointOf(id));
      if (fixed.ok) return fixed;
      logger.warn({ unit: mountUnit(id), reason: fixed.reason }, "The share is mounted but the service can't use it");
      return { ok: false, reason: fixed.reason === "not-writable" ? "share-not-writable" : "mount-failed" };
    } catch (error) {
      logger.warn({ err: error, unit: mountUnit(id) }, "The share is mounted but checking it failed");
      return { ok: false, reason: isServerLost(error) ? "unreachable" : "mount-failed" };
    }
  };

  const mount = async (id: string, request: MountRequest): Promise<Mounted> => {
    try {
      await writeMountRequest(dependencies.requestsDir, id, request);
    } catch (error) {
      // No request folder to write to (the helper isn't installed, or /run is not the service's).
      logger.error({ err: error, unit: mountUnit(id) }, "The mount request couldn't be written");
      await deleteMountRequest(dependencies.requestsDir, id).catch(() => undefined);
      return { ok: false, reason: "helper-unavailable" };
    }
    let started: MountOutcome;
    try {
      started = await runner.start(id);
    } finally {
      // The helper deletes it itself; this covers a timeout or a helper that never ran.
      await deleteMountRequest(dependencies.requestsDir, id);
    }
    if (!started.ok) return started;
    const fixed = await fix(id);
    if (!fixed.ok) await stop(id);
    return fixed;
  };

  const remount = async (row: ResourceRow, stored: () => MountRequest): Promise<Mounted> => {
    if (await runner.isActive(row.id)) {
      if (await isMounted(mountPointOf(row.id), fileSystem, dependencies.mountInfoPath)) {
        // A lost server's mount stays: the kernel reconnects it once the server is back, while
        // unmounting it now could fail on the files still open in it. It is asked first, since
        // opening a file on a lost NFS server waits until it is back, `soft` or not (nfs.md).
        if (!(await mountAnswers(mountPointOf(row.id)))) return { ok: false, reason: "unreachable" };
        const fixed = await fix(row.id);
        if (fixed.ok || fixed.reason === "unreachable") return fixed;
      }
      // Starting an active unit does nothing, so it has to stop first.
      if (!(await stop(row.id))) return { ok: false, reason: "mount-failed" };
    }
    let request: MountRequest;
    try {
      request = stored();
    } catch (error) {
      logger.error({ err: error, resourceId: row.id }, "The share's stored settings couldn't be read");
      return { ok: false, reason: "mount-failed" };
    }
    return mount(row.id, request);
  };

  const recordFailure = (id: string, reason: ShareFailure): void => {
    retries.recordFailure(id);
    audit.record({
      action: "resource.mount-failed",
      actor: { kind: "system" },
      outcome: "failed",
      target: { kind: "resource", id },
      details: { reason },
    });
  };

  return {
    mount,

    async replace(row, next, current) {
      if (!(await stop(row.id))) return { ok: false, reason: "mount-failed" };
      const mounted = await mount(row.id, next);
      if (mounted.ok) {
        retries.recordSuccess(row.id);
        return mounted;
      }
      // Best effort: the share stays as it was, and the admin sees why the new settings failed.
      if (row.state === "available") {
        const restored = await mount(row.id, current());
        if (!restored.ok) logger.warn({ resourceId: row.id, reason: restored.reason }, "The share's old settings didn't mount again");
      }
      return mounted;
    },

    async activate(row, stored) {
      const mounted = await remount(row, stored);
      if (!mounted.ok) {
        recordFailure(row.id, mounted.reason);
        return mounted;
      }
      retries.recordSuccess(row.id);
      if (mounted.realPath === row.rootRealpath) return mounted;
      // The mount root moved under the service: nothing to retry until the admin looks at it.
      await stop(row.id);
      return { ok: false, reason: "changed" };
    },

    async deactivate(id) {
      retries.forget(id);
      // Logged, not thrown: the resource is forgotten anyway, and the log names the unit to stop.
      await stop(id);
    },

    async test(request) {
      const id = randomUUID();
      try {
        const mounted = await mount(id, request);
        if (!mounted.ok) return { outcome: "failed", reason: mounted.reason };
        const entries = await list(await resolveInResource(mounted.realPath, ""));
        return { outcome: "connected", folderCount: entries.filter((entry) => entry.kind === "folder").length };
      } catch (error) {
        if (isServerLost(error)) return { outcome: "failed", reason: "unreachable" };
        throw error;
      } finally {
        await stop(id);
      }
    },

    isReachable: async (row) => mountAnswers(mountPointOf(row.id)),
    dueForRetry: () => retries.due(),
  };
}
