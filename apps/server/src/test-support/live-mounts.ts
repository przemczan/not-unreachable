import { existsSync, readdirSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";

/*
 * What the SMB and NFS integration tests share: they run in CI only, as the service user, against
 * the mount helper as installed.
 */

const SERVICE_USER = "not-unreachable";
const MOUNT_REQUESTS_DIR = "/run/not-unreachable/mount-requests";
export const MOUNT_ROOT = "/srv/not-unreachable/mounts";

/** An environment variable the test can't run without. */
export function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "")
    throw new Error(`${name} is not set: see the integration test's job in .github/workflows/ci.yml`);
  return value;
}

/** What is missing to mount shares here, unless the host is set up as the CI job sets it up. */
export function mountHostProblems(): string[] {
  const problems: string[] = [];
  if (userInfo().username !== SERVICE_USER) problems.push(`it must run as the user ${SERVICE_USER}, not ${userInfo().username}`);
  if (!existsSync(MOUNT_ROOT)) problems.push(`${MOUNT_ROOT} is missing`);
  if (!existsSync("/run/not-unreachable")) problems.push("/run/not-unreachable is missing");
  if (!existsSync("/usr/lib/not-unreachable/mount-helper.mjs")) problems.push("the mount helper is not installed");
  if (!existsSync("/etc/systemd/system/not-unreachable-mount@.service")) problems.push("the mount unit is not installed");
  return problems;
}

/** The `/proc/self/mountinfo` line of the mount at `mountPoint`, if there is one. */
export function mountInfoAt(mountPoint: string): { readonly fsType: string; readonly options: string[] } | undefined {
  for (const line of readFileSync("/proc/self/mountinfo", "utf8").split("\n")) {
    const [before, after] = line.split(" - ");
    if (before === undefined || after === undefined) continue;
    const fields = before.split(" ");
    if (fields[4] !== mountPoint) continue;
    const [fsType = "", , superOptions = ""] = after.split(" ");
    return { fsType, options: [...(fields[5] ?? "").split(","), ...superOptions.split(",")] };
  }
  return undefined;
}

/** The mount request files the app left (the helper deletes them; the app deletes unread ones). */
export function leftoverMountRequests(): string[] {
  if (!existsSync(MOUNT_REQUESTS_DIR)) return [];
  return readdirSync(MOUNT_REQUESTS_DIR).filter((name) => name.endsWith(".json"));
}
