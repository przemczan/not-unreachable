import { cp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
// oxlint-disable-next-line no-restricted-imports -- the install tests' support is one file, not a module with an index.ts.
import { makeBundle, run, temporaryDirectory } from "../../install/test/support.ts";

/** The release folder (`/opt/not-unreachable` on a host) as the real install.sh lays it out. */
export interface InstalledRelease {
  /** Copies the release folder, `current` included, to `target`. */
  readonly copyTo: (target: string) => Promise<void>;
  readonly remove: () => Promise<void>;
}

/** Runs the real installer, so the helper is tested on the layout hosts have. */
export function installRelease(version: string): InstalledRelease {
  const bundle = makeBundle(version);
  const destdir = temporaryDirectory();
  const installed = run("bash", [join(bundle, "install.sh"), "--public-origin", "https://files.example.com", "--yes"], {
    env: { DESTDIR: destdir, DESTDIR_NODE: process.execPath },
  });
  if (installed.status !== 0) throw new Error(`install.sh failed: ${installed.stderr}`);
  return {
    copyTo: (target) => cp(join(destdir, "opt/not-unreachable"), target, { recursive: true, verbatimSymlinks: true }),
    remove: async () => {
      await rm(dirname(bundle), { recursive: true, force: true });
      await rm(destdir, { recursive: true, force: true });
    },
  };
}
