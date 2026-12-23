/*
 * The NFS integration test (nfs.md, "Testing"): the real app, the real mount runner (systemctl),
 * polkit, the root mount helper and the kernel's NFS server, set up by deploy/test/nfs-server.sh.
 *
 * It runs only in CI (`pnpm test:nfs`, job `nfs` in .github/workflows/ci.yml), as the service user
 * `not-unreachable`. When anything it needs is missing it fails, never skips: a skipped run would look
 * like a passing one.
 */
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { entriesPageSchema, nfsResourceSchema, resourceCheckSchema, routes, type ResourceCheck } from "@not-unreachable/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildTestApp,
  callFilesRoute,
  leftoverMountRequests,
  makeTempDir,
  MOUNT_ROOT,
  mountHostProblems,
  mountInfoAt,
  requiredEnv,
  tusClient,
  type TestApp,
} from "../test-support/index.ts";

/** deploy/test/nfs-server.sh as the job installs it; sudoers lets the service user run `block` and `unblock` only. */
const SERVER_CONTROL = "/usr/local/sbin/nfs-test-server";
const EXPORT_ROOT = "/srv/nfs-test";

/**
 * How long a request to a lost server may take: the mount options give up on one NFS call after
 * 60 seconds (timeo=100, retrans=2), and the kernel may spend one more on the session before that.
 */
const LOST_REQUEST_LIMIT_MS = 150_000;
/** checkReachable makes a few such calls one after another: the probe, then the activation's own. */
const LOST_CHECK_LIMIT_MS = 5 * 60_000;
/** The kernel reconnects by itself, waiting longer after each failed try. */
const RECOVERY_LIMIT_MS = 5 * 60_000;

const run = promisify(execFile);

async function controlServer(verb: "block" | "unblock"): Promise<void> {
  await run("sudo", ["-n", SERVER_CONTROL, verb]);
}

/** Fails, with what is missing, unless the host is set up as the CI job sets it up. */
async function checkPrerequisites(): Promise<void> {
  const problems = mountHostProblems();
  if (!["/usr/sbin/mount.nfs4", "/sbin/mount.nfs4"].some((path) => existsSync(path))) problems.push("mount.nfs4 is not installed");
  // Also proves the test may stop the server later, before anything is mounted.
  await controlServer("unblock").catch((error: unknown) => problems.push(`${SERVER_CONTROL} can't be run through sudo: ${String(error)}`));
  if (problems.length > 0) throw new Error(`The NFS integration test can't run here: ${problems.join("; ")}`);
}

describe("an NFS share, end to end", () => {
  const connection = { host: "", exportPath: `${EXPORT_ROOT}/shared` };
  let refusedHost: string;
  let temp: ReturnType<typeof makeTempDir>;
  let test: TestApp;
  let cookie: string;
  let resourceId: string | undefined;
  let removed = false;
  const fileName = `nu-nfs-test-${randomUUID()}.bin`;
  const content = randomBytes(256 * 1024 + 17);

  beforeAll(async () => {
    await checkPrerequisites();
    connection.host = requiredEnv("NFS_TEST_HOST");
    refusedHost = requiredEnv("NFS_TEST_REFUSED_HOST");
    temp = makeTempDir("nu-nfs-test-");
    // The real mount runner and the default mount root and request folder.
    test = await buildTestApp({ resourceRoots: { dataDir: join(temp.dir, "data") } });
    cookie = await test.signIn((await test.createAdmin()).username);
  });

  afterAll(async () => {
    await controlServer("unblock");
    // Don't leave a mount behind when a step failed half-way.
    if (resourceId !== undefined && !removed) {
      await callFilesRoute(test, routes.removeResource, { cookie, params: resourceId });
    }
    await test?.close();
    temp?.cleanup();
  });

  const addedId = (): string => {
    if (resourceId === undefined) throw new Error("The share was not added");
    return resourceId;
  };

  /** Test connection with these settings over the share's own. */
  const check = async (settings: { host?: string; exportPath?: string; encrypt?: boolean } = {}): Promise<ResourceCheck> => {
    const response = await callFilesRoute(test, routes.checkResource, { cookie, payload: { kind: "nfs", ...connection, ...settings } });
    expect(response.statusCode).toBe(200);
    expect(leftoverMountRequests()).toEqual([]);
    return resourceCheckSchema.parse(response.json());
  };

  const createFolder = async (name: string) =>
    callFilesRoute(test, routes.createResourceFolder, { cookie, params: addedId(), payload: { path: "", name } });

  it("finds no share at a path the server doesn't have", async () => {
    expect(await check({ exportPath: `${EXPORT_ROOT}/missing` })).toEqual({ outcome: "failed", reason: "no-share" });
  });

  it("is refused by a server that lets this host into nothing", async () => {
    expect(await check({ host: refusedHost })).toEqual({ outcome: "failed", reason: "access-denied" });
  });

  it("finds no share at an export for other hosts only, which an NFSv4 server hides from this one", async () => {
    expect(await check({ exportPath: `${EXPORT_ROOT}/other-host` })).toEqual({ outcome: "failed", reason: "no-share" });
  });

  it.each([
    ["a read-only export", "read-only"],
    ["an export that belongs to root", "root-owned"],
  ])("refuses %s as not writable", async (_, folder) => {
    expect(await check({ exportPath: `${EXPORT_ROOT}/${folder}` })).toEqual({ outcome: "failed", reason: "share-not-writable" });
  });

  it("gives up on a server that doesn't answer", async () => {
    await controlServer("block");
    try {
      expect(await check()).toEqual({ outcome: "failed", reason: "unreachable" });
    } finally {
      await controlServer("unblock");
    }
  });

  it("connects with Test connection", async () => {
    expect(await check()).toEqual({ outcome: "connected", folderCount: expect.any(Number) });
  });

  it("reaches an export that takes only NFS over TLS with encryption on, and not without", async () => {
    const exportPath = `${EXPORT_ROOT}/tls`;
    expect(await check({ exportPath, encrypt: false })).toEqual({ outcome: "failed", reason: expect.any(String) });
    expect(await check({ exportPath, encrypt: true })).toEqual({ outcome: "connected", folderCount: expect.any(Number) });
  });

  it("adds the share over NFS 4.2, and mounts it", async () => {
    const response = await callFilesRoute(test, routes.addResource, { cookie, payload: { kind: "nfs", name: "NFS", ...connection } });
    expect(response.statusCode).toBe(201);
    const resource = nfsResourceSchema.parse(response.json());
    resourceId = resource.id;
    expect(resource).toMatchObject({ state: "available", protocol: "4.2", encrypt: false });

    const mount = mountInfoAt(join(MOUNT_ROOT, resource.id));
    expect(mount?.fsType).toBe("nfs4");
    expect(mount?.options).toEqual(expect.arrayContaining(["nosuid", "nodev", "noexec", "soft", "vers=4.2", "sec=sys"]));
    expect(leftoverMountRequests()).toEqual([]);
  });

  it("uploads a file into the share", async () => {
    const response = await tusClient(test, cookie).upload(content, { name: fileName, resourceId: addedId() });
    expect(response.statusCode).toBe(204);
    const listed = await callFilesRoute(test, routes.listResourceEntries, { cookie, params: addedId() });
    expect(listed.statusCode).toBe(200);
    expect(entriesPageSchema.parse(listed.json()).entries).toContainEqual(
      expect.objectContaining({ name: fileName, kind: "file", size: content.byteLength }),
    );
  });

  it("downloads a byte range of it", async () => {
    const start = 1000;
    const end = 200_000;
    const response = await callFilesRoute(test, routes.downloadResourceFile, {
      cookie,
      params: addedId(),
      query: { path: fileName },
      headers: { range: `bytes=${start}-${end}` },
    });
    expect(response.statusCode).toBe(206);
    expect(response.headers["content-range"]).toBe(`bytes ${start}-${end}/${content.byteLength}`);
    expect(response.rawPayload.equals(content.subarray(start, end + 1))).toBe(true);
  });

  it("deletes it", async () => {
    const response = await callFilesRoute(test, routes.deleteResourceEntry, { cookie, params: addedId(), query: { path: fileName } });
    expect(response.statusCode).toBe(204);
    const listed = await callFilesRoute(test, routes.listResourceEntries, { cookie, params: addedId() });
    expect(entriesPageSchema.parse(listed.json()).entries.map((entry) => entry.name)).not.toContain(fileName);
  });

  it(
    "ends requests with an error once the server stops answering, and marks the share unavailable",
    async () => {
      await controlServer("block");
      const started = performance.now();
      // A new folder always asks the server; a listing could still be answered from the kernel's cache.
      const response = await createFolder(`lost-${randomUUID()}`);
      expect(response.statusCode).toBeGreaterThanOrEqual(500);
      expect(performance.now() - started).toBeLessThan(LOST_REQUEST_LIMIT_MS);

      await test.services.resources.checkReachable();
      expect(test.services.resources.get(addedId())).toMatchObject({ state: "unavailable", unavailableReason: "unreachable" });
      // The mount stays, for the kernel to reconnect.
      expect(mountInfoAt(join(MOUNT_ROOT, addedId()))?.fsType).toBe("nfs4");
    },
    LOST_REQUEST_LIMIT_MS + LOST_CHECK_LIMIT_MS,
  );

  it(
    "makes the share available again on a retry once the server answers",
    async () => {
      await controlServer("unblock");
      const deadline = performance.now() + RECOVERY_LIMIT_MS;
      let resource = test.services.resources.get(addedId());
      while (resource.state !== "available" && performance.now() < deadline) {
        const retried = await callFilesRoute(test, routes.retryResource, { cookie, params: addedId() });
        expect(retried.statusCode).toBe(200);
        resource = nfsResourceSchema.parse(retried.json());
        if (resource.state !== "available") await sleep(5000);
      }
      expect(resource).toMatchObject({ state: "available", unavailableReason: null });
      expect((await createFolder("back")).statusCode).toBe(201);
    },
    RECOVERY_LIMIT_MS + LOST_REQUEST_LIMIT_MS,
  );

  it("removes the share, unmounting it and removing its mount point", async () => {
    const response = await callFilesRoute(test, routes.removeResource, { cookie, params: addedId() });
    expect(response.statusCode).toBe(204);
    removed = true;
    const mountPoint = join(MOUNT_ROOT, addedId());
    expect(mountInfoAt(mountPoint)).toBeUndefined();
    expect(existsSync(mountPoint)).toBe(false);
    expect(leftoverMountRequests()).toEqual([]);
  });
});
