import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AuditAction, NewResource, Resource } from "@not-unreachable/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  captureLogger,
  fakeClock,
  fakeMountRunner,
  makeStorageRoot,
  migratedMemoryDatabase,
  writeMountInfo,
  type FakeClock,
  type FakeMountRunner,
} from "../../test-support/index.ts";
import { createAuditService, type AuditActor, type AuditService } from "../audit/index.ts";
import { MINUTE_MS, type Database } from "../platform/index.ts";
import { createSettingsService } from "../settings/index.ts";
import { fixRoot, type FixedRoot } from "../storage/index.ts";
import { createResourcesService, ResourceUnavailableError, ShareRefusedError, type ResourcesService } from "./index.ts";

const actor: AuditActor = { kind: "account", accountId: "01900000-0000-7000-8000-0000000000aa", username: "admin" };

type NewShare = Extract<NewResource, { kind: "nfs" }>;

const connection = { host: "nas.local", exportPath: "/volume1/media", subfolder: "", protocol: "4.2", encrypt: false } as const;

/** What a `soft` mount's file operations fail with once the server is gone. */
const lostServer = async (): Promise<FixedRoot> => {
  throw Object.assign(new Error("EIO: i/o error, open"), { code: "EIO" });
};

describe("NFS shares in the resources service", () => {
  let storage: ReturnType<typeof makeStorageRoot>;
  let database: Database;
  let clock: FakeClock;
  let audit: AuditService;
  let runner: FakeMountRunner;
  let mountRoot: string;
  let requestsDir: string;
  let mountInfo: string;
  let fix: (absolute: string) => Promise<FixedRoot>;
  let service: ResourcesService;

  /** A new service over the same database and runner, as after a restart of the app; it needs no master key. */
  function restart(): ResourcesService {
    return createResourcesService({
      db: database.db,
      clock,
      logger: captureLogger().logger,
      audit,
      secrets: undefined,
      roots: {
        dataDir: join(storage.dir, "data"),
        releaseDir: join(storage.dir, "release"),
        mountRoot,
        mountRequestsDir: requestsDir,
        mountInfoPath: mountInfo,
        mountRunner: runner,
        fixRoot: async (absolute) => fix(absolute),
      },
    });
  }

  beforeEach(() => {
    storage = makeStorageRoot();
    clock = fakeClock();
    mkdirSync(join(storage.dir, "backups"));
    database = migratedMemoryDatabase(join(storage.dir, "backups"), clock);
    const settings = createSettingsService({ db: database.db, clock, logger: captureLogger().logger });
    audit = createAuditService({ db: database.db, clock, logger: captureLogger().logger, settings });
    mountRoot = join(storage.dir, "mounts");
    mkdirSync(mountRoot);
    requestsDir = join(storage.dir, "requests");
    mountInfo = join(storage.dir, "mountinfo");
    writeMountInfo(mountInfo, []);
    runner = fakeMountRunner({ mountRoot, requestsDir });
    fix = fixRoot;
    service = restart();
  });
  afterEach(() => {
    database.sqlite.close();
    storage.cleanup();
  });

  const add = async (overrides: Partial<NewShare> = {}): Promise<Resource> =>
    service.add({ kind: "nfs", name: "NAS", ...connection, ...overrides }, actor);
  const audited = (action: AuditAction) => audit.list({ limit: 100, action }).events;
  const lastRequest = () => runner.requests.at(-1)?.request;

  it("hands the helper a 0600 request, mounts it and shows its settings", async () => {
    const resource = await add({ subfolder: "Films", protocol: "4.1", encrypt: true });
    expect(resource).toEqual({
      id: expect.any(String),
      name: "NAS",
      kind: "nfs",
      host: "nas.local",
      exportPath: "/volume1/media",
      subfolder: "Films",
      protocol: "4.1",
      encrypt: true,
      state: "available",
      unavailableReason: null,
      isHomeRoot: false,
      createdAt: "2026-11-24T10:15:00.000Z",
    });
    expect(runner.requests).toEqual([
      {
        id: resource.id,
        mode: 0o600,
        request: { kind: "nfs", host: "nas.local", exportPath: "/volume1/media", subfolder: "Films", vers: "4.1", tls: true },
      },
    ]);
    expect(readdirSync(requestsDir)).toEqual([]);
    expect(audited("resource.added")).toEqual([expect.objectContaining({ targetId: resource.id, details: { kind: "nfs", name: "NAS" } })]);
  });

  it.each(["unreachable", "no-share", "access-denied", "client-missing"] as const)(
    "saves nothing when it fails with %s",
    async (reason) => {
      runner.failWith = reason;
      await expect(add()).rejects.toEqual(new ShareRefusedError(reason));
      expect(await service.check({ kind: "nfs", ...connection })).toEqual({ outcome: "failed", reason });
      expect(service.list().resources).toEqual([]);
      expect(readdirSync(requestsDir)).toEqual([]);
    },
  );

  it("names a share the service can't write to, and unmounts it", async () => {
    fix = async () => ({ ok: false, reason: "not-writable" });
    await expect(add()).rejects.toEqual(new ShareRefusedError("share-not-writable"));
    expect(await service.check({ kind: "nfs", ...connection })).toEqual({ outcome: "failed", reason: "share-not-writable" });
    expect(runner.active.size).toBe(0);
  });

  it("unmounts a share whose server is lost while it is checked", async () => {
    fix = lostServer;
    await expect(add()).rejects.toEqual(new ShareRefusedError("unreachable"));
    expect(runner.active.size).toBe(0);
  });

  it("tests a connection under a temporary id and keeps nothing", async () => {
    runner.onMount = (mountPoint) => mkdirSync(join(mountPoint, "Films"));
    expect(await service.check({ kind: "nfs", ...connection })).toEqual({ outcome: "connected", folderCount: 1 });
    expect(runner.active.size).toBe(0);
    expect(readdirSync(mountRoot)).toEqual([]);
  });

  it("remounts on a changed connection field only, and records which fields changed", async () => {
    const resource = await add();
    await service.change(resource.id, { kind: "nfs", name: "Media", host: "nas.local" }, actor);
    expect(runner.calls).not.toContain(`stop ${resource.id}`);

    // The audit log lists the newest first, and events of the same instant in no fixed order.
    clock.advance(MINUTE_MS);
    const changed = await service.change(resource.id, { kind: "nfs", exportPath: "/volume2", encrypt: true }, actor);
    expect(changed).toMatchObject({ name: "Media", exportPath: "/volume2", encrypt: true });
    expect(lastRequest()).toMatchObject({ exportPath: "/volume2", tls: true });
    expect(audited("resource.changed").map((event) => event.details)).toEqual([
      { fields: ["exportPath", "encrypt"] },
      { fields: ["name"] },
    ]);
  });

  it("mounts the old settings again when the new ones fail", async () => {
    const resource = await add();
    runner.failNextStart = "no-share";
    await expect(service.change(resource.id, { kind: "nfs", exportPath: "/typo" }, actor)).rejects.toEqual(
      new ShareRefusedError("no-share"),
    );
    expect(lastRequest()).toMatchObject({ exportPath: "/volume1/media" });
    expect(runner.active.has(resource.id)).toBe(true);
    expect(service.get(resource.id)).toEqual(resource);
  });

  it("unmounts a removed share", async () => {
    const resource = await add();
    await service.remove(resource.id, actor);
    expect(runner.active.size).toBe(0);
    expect(service.list().resources).toEqual([]);
  });

  it("uses an nfs4 mount still there from an earlier run, and replaces anything else", async () => {
    const resource = await add();
    const mountPoint = join(mountRoot, resource.id);
    writeMountInfo(mountInfo, [mountPoint], "nfs4");
    runner.calls.length = 0;
    await restart().checkAtStartup();
    expect(runner.calls).toEqual([`is-active ${resource.id}`]);

    writeMountInfo(mountInfo, [mountPoint], "cifs");
    runner.calls.length = 0;
    await restart().checkAtStartup();
    expect(runner.calls).toEqual([`is-active ${resource.id}`, `stop ${resource.id}`, `start ${resource.id}`]);
  });

  it("becomes unavailable when its server is lost, and available once it is back, on the same mount", async () => {
    const resource = await add();
    const mountPoint = join(mountRoot, resource.id);
    writeMountInfo(mountInfo, [mountPoint], "nfs4");
    runner.calls.length = 0;
    await service.checkReachable();
    expect(runner.calls).toEqual([]);

    // A missing folder stands in for a server that doesn't answer statfs. Nothing may be opened on
    // it then: on NFS that waits until the server is back.
    rmSync(mountPoint, { recursive: true });
    fix = () => new Promise<never>(() => undefined);
    await service.checkReachable();
    expect(service.get(resource.id)).toMatchObject({ state: "unavailable", unavailableReason: "unreachable" });
    expect(() => service.rootFor(resource.id)).toThrow(ResourceUnavailableError);
    expect(audited("resource.mount-failed").map((event) => event.details)).toEqual([{ reason: "unreachable" }]);

    mkdirSync(mountPoint);
    fix = fixRoot;
    clock.advance(MINUTE_MS);
    await service.retryDue();
    expect(service.get(resource.id)).toMatchObject({ state: "available", unavailableReason: null });
    expect(existsSync(mountPoint)).toBe(true);
    // Never unmounted: the kernel reconnects the mount itself.
    expect(runner.calls).toEqual([`is-active ${resource.id}`, `is-active ${resource.id}`]);
  });
});
