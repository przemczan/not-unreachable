import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { installScript, sourced, temporaryDirectory } from "./support.ts";

interface Host {
  /** The packages there before the install. */
  readonly installed?: readonly string[];
  /** Whether the distribution has ktls-utils. */
  readonly ktls?: boolean;
  /** Whether installing the packages every install needs fails, once rpcbind is in. */
  readonly fails?: boolean;
  /** Whether systemctl fails. */
  readonly systemctlFails?: boolean;
}

/** Runs install_packages with fake package tools, which note each change in `calls`; rpcbind comes with the NFS client. */
function installPackages(manager: "apt" | "dnf", { installed = [], ktls = true, fails = false, systemctlFails = false }: Host = {}) {
  const dir = temporaryDirectory();
  const log = join(dir, "calls");
  const packages = join(dir, "packages");
  const fakes = `
    printf '%s\\n' ${["base", ...installed].join(" ")} >"${packages}"
    is_installed() { grep -qx "$1" "${packages}"; }
    add() {
      echo "$*" >>"${log}"
      [[ "$*" != *nfs-* ]] || echo rpcbind >>"${packages}"
      [[ "$*" != *nfs-* || ${String(fails)} == false ]]
    }
    apt-get() { [[ "$1" == update ]] || add "apt-get $*"; }
    apt-cache() { ${String(ktls)}; }
    dpkg-query() { is_installed "\${@: -1}" && printf installed; }
    dnf() { if [[ "$2" == list ]]; then ${String(ktls)}; else add "dnf $*"; fi; }
    rpm() { is_installed "\${@: -1}"; }
    systemctl() { echo "systemctl $*" >>"${log}"; ! ${String(systemctlFails)}; }`;
  const ran = sourced(installScript, `${fakes}\ninstall_packages ${manager} v24.22.0`);
  return { ran, calls: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
}

const DISABLE_RPCBIND = "systemctl disable --now rpcbind.service rpcbind.socket";
const ENABLE_TLSHD = "systemctl enable --now tlshd.service";

describe("install_packages", () => {
  it.each([
    [
      "apt",
      "apt-get install -y -q --no-install-recommends cifs-utils nfs-common polkitd ca-certificates",
      "apt-get install -y -q --no-install-recommends ktls-utils",
    ],
    ["dnf", "dnf install -y -q cifs-utils nfs-utils polkit ca-certificates", "dnf install -y -q ktls-utils"],
  ] as const)("with %s, installs the NFS client without rpcbind, and tlshd", (manager, packages, ktls) => {
    const { ran, calls } = installPackages(manager);
    expect(ran.stderr).toBe("");
    expect(ran.status).toBe(0);
    expect(calls).toEqual([packages, DISABLE_RPCBIND, ktls, ENABLE_TLSHD]);
  });

  it.each(["apt", "dnf"] as const)("with %s, never touches an rpcbind that was there before", (manager) => {
    const { ran, calls } = installPackages(manager, { installed: ["rpcbind"] });
    expect(ran.status).toBe(0);
    expect(calls).not.toContain(DISABLE_RPCBIND);
  });

  it.each(["apt", "dnf"] as const)("with %s, stops when the packages fail to install, leaving no rpcbind running", (manager) => {
    const { ran, calls } = installPackages(manager, { fails: true });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("the packages could not be installed");
    expect(calls.at(-1)).toBe(DISABLE_RPCBIND);
  });

  it.each(["apt", "dnf"] as const)("with %s, goes on with a notice where there is no ktls-utils", (manager) => {
    const { ran, calls } = installPackages(manager, { ktls: false });
    expect(ran.stderr).toBe("");
    expect(ran.status).toBe(0);
    expect(ran.stdout).toContain("ktls-utils is not available here");
    expect(calls).not.toContain(ENABLE_TLSHD);
  });

  it("only warns when rpcbind can't be disabled or tlshd can't start", () => {
    const { ran } = installPackages("apt", { systemctlFails: true });
    expect(ran.status).toBe(0);
    expect(ran.stderr).toContain("could not disable rpcbind");
    expect(ran.stderr).toContain("could not start tlshd");
  });
});
