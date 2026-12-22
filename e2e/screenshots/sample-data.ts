import { createCipheriv, createHmac, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { e2eDirectory, hashToken, newToken, withDatabase } from "../fixtures.ts";

/**
 * Invented people, files and events for the screenshots, written straight into the server's
 * database. Resources point at folders under the OS temp directory but show the paths a real server
 * would have. Columns that hold encrypted secrets get a placeholder, except the share links' tokens:
 * no other one is decrypted by a screen shown.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MB = 1024 ** 2;
const GB = 1024 ** 3;
const PLACEHOLDER = "not-a-secret";

const startedAt = Date.now();
const ago = (milliseconds: number): string => new Date(startedAt - milliseconds).toISOString();
const ahead = (milliseconds: number): string => ago(-milliseconds);

const chromeOnWindows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const safariOnIphone =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1";
const firefoxOnLinux = "Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0";

/** A share link's token as the server stores it (apps/server/src/modules/platform/secrets.ts), which Shared with me reads. */
function encryptedLinkToken(linkId: string, token: string): string {
  const masterKey = readFileSync(join(e2eDirectory(), "credentials", "master.key"));
  const keyId = createHmac("sha256", masterKey).update("nu/key-id").digest().subarray(0, 4);
  const key = Buffer.from(hkdfSync("sha256", masterKey, Buffer.alloc(0), "nu/share-link", 32));
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce).setAAD(Buffer.from(`share_links:token:${linkId}`));
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.of(1), keyId, nonce, ciphertext, cipher.getAuthTag()]).toString("base64url");
}

type Row = Readonly<Record<string, SQLInputValue>>;

function insert(database: DatabaseSync, table: string, row: Row): void {
  const columns = Object.keys(row);
  database.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...Object.values(row));
}

/** Writes sparse files of the given sizes, last changed `age` ago, and dates their folders alike. */
function writeFiles(root: string, files: readonly (readonly [path: string, bytes: number, age: number])[]): void {
  for (const [path, bytes] of files) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
    truncateSync(file, Math.round(bytes));
  }
  // Oldest first, so a folder ends up as new as its newest file.
  for (const [path, , age] of files.toSorted((a, b) => b[2] - a[2])) {
    const changed = new Date(startedAt - age);
    utimesSync(join(root, path), changed, changed);
    if (path.includes("/")) utimesSync(join(root, dirname(path)), changed, changed);
  }
}

export interface SampleData {
  /** The temp folder that holds the resources, for the caller to remove. */
  readonly folder: string;
  readonly adminSession: string;
  /** The admin after the password, before the second factor. */
  readonly secondFactorSession: string;
  readonly userSession: string;
  readonly projectsResourceId: string;
  readonly userId: string;
  readonly folderLinkToken: string;
  readonly passwordLinkToken: string;
  readonly invitationToken: string;
}

export function seedSampleData(): SampleData {
  const folder = mkdtempSync(join(tmpdir(), "nu-screenshots-"));
  writeFiles(join(folder, "projects"), [
    ["Brand guidelines/Logo.svg", 48_200, 12 * DAY],
    ["Client handover/Contract.pdf", 1.4 * MB, 2 * DAY],
    ["Client handover/Floor plans.pdf", 18.6 * MB, 3 * DAY],
    ["Client handover/Site photos.zip", 412 * MB, 3 * DAY],
    ["Client handover/Walkthrough.mp4", 1.3 * GB, 2 * DAY],
    ["Client handover/Renders/Kitchen.png", 9.2 * MB, 4 * DAY],
    ["Website/index.html", 14_300, 6 * DAY],
    ["Budget 2027.xlsx", 86_400, 5 * HOUR],
    ["Kick-off notes.md", 6_100, 9 * DAY],
    ["Launch video.mp4", 846 * MB, 1 * DAY],
    ["Press photo.jpg", 7.8 * MB, 26 * HOUR],
    ["Project plan.pdf", 2.3 * MB, 3 * HOUR],
  ]);
  writeFiles(join(folder, "media"), [
    ["Photos 2026/Summer.zip", 3.1 * GB, 90 * DAY],
    ["Music/Demo.flac", 38 * MB, 40 * DAY],
  ]);
  writeFiles(join(folder, "homes", "maya"), [
    ["Documents/Travel insurance.pdf", 640_000, 20 * DAY],
    ["Photos/Lisbon.zip", 1.9 * GB, 8 * DAY],
    ["Recipes/Bread.md", 3_400, 31 * DAY],
    ["Apartment tour.mp4", 734 * MB, 2 * DAY],
    ["Conference slides.pdf", 12.4 * MB, 25 * MINUTE],
    ["Invoice 0412.pdf", 182_000, 6 * HOUR],
    ["Portrait.jpg", 5.6 * MB, 4 * DAY],
    ["Thesis draft.docx", 2.1 * MB, 40 * MINUTE],
  ]);
  for (const username of ["tom", "priya", "leo", "hanna"]) mkdirSync(join(folder, "homes", username));

  const ada = randomUUID();
  const [maya, tom, priya, leo, hanna] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()] as const;
  const [projects, media, homes] = [randomUUID(), randomUUID(), randomUUID()] as const;
  const [google, github, company] = [randomUUID(), randomUUID(), randomUUID()] as const;
  const usernames = new Map<string, string>([
    [ada, "ada"],
    [maya, "maya"],
    [tom, "tom"],
    [priya, "priya"],
    [leo, "leo"],
    [hanna, "hanna"],
  ]);
  const data: SampleData = {
    folder,
    adminSession: newToken(),
    secondFactorSession: newToken(),
    userSession: newToken(),
    projectsResourceId: projects,
    userId: maya,
    folderLinkToken: newToken(),
    passwordLinkToken: newToken(),
    invitationToken: newToken(),
  };

  withDatabase((database) => {
    const add = (table: string, row: Row): void => insert(database, table, row);

    const user = (id: string, name: string, role: "admin" | "user", age: number, quota: number | null = null, disabled = false): void => {
      const username = usernames.get(id) ?? "";
      add("users", {
        id,
        username,
        email: `${username}@example.com`,
        display_name: name,
        role,
        status: disabled ? "disabled" : "active",
        quota_bytes: quota,
        created_at: ago(age),
        disabled_at: disabled ? ago(9 * DAY) : null,
      });
    };
    user(ada, "Ada Novak", "admin", 64 * DAY);
    user(maya, "Maya Lindqvist", "user", 58 * DAY);
    user(tom, "Tom Becker", "user", 51 * DAY, 50e9);
    user(priya, "Priya Raman", "user", 33 * DAY);
    user(leo, "Leo Martins", "user", 12 * DAY, 25e9);
    user(hanna, "Hanna Kowal", "user", 47 * DAY, null, true);
    add("password_credentials", { user_id: ada, hash: PLACEHOLDER, created_at: ago(64 * DAY), updated_at: ago(64 * DAY) });

    const session = (userId: string, token: string, userAgent: string, ip: string, created: number, seen: number, state = "active"): void =>
      add("sessions", {
        id: randomUUID(),
        token_hash: hashToken(token),
        user_id: userId,
        state,
        created_at: ago(created),
        last_seen_at: ago(seen),
        recent_sign_in_at: state === "active" ? ago(created) : null,
        ip,
        user_agent: userAgent,
        sign_in_method: userId === ada ? "password" : "sso",
      });
    session(ada, data.adminSession, chromeOnWindows, "203.0.113.24", 2 * MINUTE, 0);
    session(ada, newToken(), safariOnIphone, "198.51.100.7", 3 * HOUR, 11 * MINUTE);
    session(ada, data.secondFactorSession, firefoxOnLinux, "192.0.2.61", 0, 0, "pendingSecondFactor");
    session(maya, data.userSession, chromeOnWindows, "198.51.100.32", 30 * MINUTE, 0);

    add("totp_credentials", {
      id: randomUUID(),
      user_id: ada,
      secret: PLACEHOLDER,
      created_at: ago(64 * DAY),
      confirmed_at: ago(64 * DAY),
      last_used_at: ago(2 * MINUTE),
    });
    for (const [name, age, used] of [
      ["MacBook Touch ID", 60 * DAY, 3 * HOUR],
      ["YubiKey 5C", 41 * DAY, 6 * DAY],
    ] as const) {
      add("passkey_credentials", {
        id: randomUUID(),
        user_id: ada,
        credential_id: newToken(),
        public_key: Buffer.from(PLACEHOLDER),
        counter: 0,
        transports: "[]",
        backed_up: 0,
        name,
        created_at: ago(age),
        last_used_at: ago(used),
      });
    }
    const batch = randomUUID();
    for (let index = 0; index < 10; index += 1) {
      add("recovery_codes", {
        id: randomUUID(),
        user_id: ada,
        batch_id: batch,
        code_hash: PLACEHOLDER,
        created_at: ago(64 * DAY),
        used_at: index === 0 ? ago(20 * DAY) : null,
      });
    }

    const provider = (id: string, kind: string, name: string, issuer: string, clientId: string, age: number): void =>
      add("sso_providers", {
        id,
        kind,
        name,
        issuer,
        client_id: clientId,
        client_secret: PLACEHOLDER,
        enabled: 1,
        created_at: ago(age),
        updated_at: ago(age),
      });
    provider(google, "google", "Google", "https://accounts.google.com", "files-example.apps.googleusercontent.com", 62 * DAY);
    provider(github, "github", "GitHub", "https://github.com", "Iv1.files-example", 61 * DAY);
    provider(company, "oidc", "Example Identity", "https://id.example.com", "not-unreachable", 40 * DAY);
    const issuers = new Map<string, string>([
      [google, "https://accounts.google.com"],
      [github, "https://github.com"],
      [company, "https://id.example.com"],
    ]);
    for (const [userId, providerId, age, used] of [
      [ada, google, 62 * DAY, 4 * DAY],
      [maya, google, 58 * DAY, 30 * MINUTE],
      [maya, github, 30 * DAY, 9 * DAY],
      [tom, company, 40 * DAY, 2 * HOUR],
      [priya, github, 33 * DAY, 1 * DAY],
      [leo, google, 12 * DAY, 5 * HOUR],
      [hanna, company, 38 * DAY, 10 * DAY],
    ] as const) {
      add("linked_sign_ins", {
        id: randomUUID(),
        user_id: userId,
        provider_id: providerId,
        issuer: issuers.get(providerId) ?? "",
        subject: randomUUID(),
        email_at_link: `${usernames.get(userId) ?? ""}@example.com`,
        created_at: ago(age),
        last_used_at: ago(used),
      });
    }

    const resource = (id: string, name: string, directory: string, age: number, more: Row): void =>
      add("resources", {
        id,
        name,
        root_realpath: join(folder, directory),
        state: "available",
        is_home_root: 0,
        created_at: ago(age),
        ...more,
      });
    resource(projects, "Projects", "projects", 63 * DAY, { kind: "local", local_path: "/srv/projects" });
    resource(homes, "Homes", "homes", 63 * DAY, { kind: "local", local_path: "/srv/homes", is_home_root: 1, home_root_subpath: "" });
    resource(media, "Media library", "media", 45 * DAY, {
      kind: "smb",
      smb_host: "nas.example.lan",
      smb_share: "media",
      smb_username: "files",
      smb_password: PLACEHOLDER,
      smb_protocol: "3.1.1",
      smb_encrypt: 1,
    });
    for (const id of [maya, tom, priya, leo, hanna]) {
      const username = usernames.get(id) ?? "";
      add("homes", { username, resource_id: homes, path: username, created_at: ago(50 * DAY) });
    }

    const link = (
      path: string,
      kind: "file" | "folder",
      age: number,
      downloads: number,
      options: {
        readonly token?: string;
        readonly resourceId?: string;
        readonly password?: boolean;
        readonly expiresAt?: string | null;
        readonly revoked?: boolean;
        readonly access?: "signed-in" | "selected-users";
        readonly users?: readonly string[];
      } = {},
    ): string => {
      const id = randomUUID();
      const token = options.token ?? newToken();
      add("share_links", {
        id,
        token_hash: hashToken(token),
        token: encryptedLinkToken(id, token),
        resource_id: options.resourceId ?? projects,
        path,
        kind,
        password_hash: options.password === true ? PLACEHOLDER : null,
        expires_at: options.expiresAt === undefined ? ahead(6 * DAY) : options.expiresAt,
        created_by: ada,
        created_at: ago(age),
        revoked_at: options.revoked === true ? ago(1 * DAY) : null,
        download_count: downloads,
        last_used_at: downloads === 0 ? null : ago(age / 3),
        access: options.access ?? "anyone",
      });
      for (const userId of options.users ?? []) add("share_link_users", { share_link_id: id, user_id: userId });
      return id;
    };
    const planLink = link("Project plan.pdf", "file", 2 * HOUR, 4, { access: "selected-users", users: [maya, tom] });
    link("Client handover", "folder", 1 * DAY, 17, { token: data.folderLinkToken });
    const videoLink = link("Launch video.mp4", "file", 20 * HOUR, 9, { token: data.passwordLinkToken, password: true });
    link("Photos 2026", "folder", 5 * DAY, 23, { resourceId: media, access: "signed-in", expiresAt: ahead(25 * DAY) });
    link("Brand guidelines", "folder", 11 * DAY, 58, { expiresAt: null });
    link("Press photo.jpg", "file", 9 * DAY, 31, { expiresAt: ago(2 * DAY) });
    link("Budget 2027.xlsx", "file", 4 * DAY, 2, { password: true, revoked: true });

    const invitation = (
      email: string | null,
      age: number,
      options: { readonly token?: string; readonly accepted?: string; readonly emailed?: boolean; readonly expiresAt?: string } = {},
    ): void =>
      add("invitations", {
        id: randomUUID(),
        kind: "invite",
        token_hash: hashToken(options.token ?? newToken()),
        token: PLACEHOLDER,
        email,
        created_by: ada,
        expires_at: options.expiresAt ?? new Date(startedAt - age + 7 * DAY).toISOString(),
        accepted_user_id: options.accepted ?? null,
        accepted_at: options.accepted === undefined ? null : ago(age - HOUR),
        created_at: ago(age),
        send_by_email: options.emailed === true ? 1 : 0,
        verify_email: options.emailed === true ? 1 : 0,
      });
    invitation("nora@example.com", 4 * HOUR, { emailed: true });
    invitation(null, 1 * DAY, { token: data.invitationToken });
    invitation("leo@example.com", 12 * DAY + HOUR, { accepted: leo, emailed: true });
    invitation("sam@example.com", 19 * DAY);
    invitation("priya@example.com", 33 * DAY + HOUR, { accepted: priya, emailed: true });

    // Round decimal sizes, as the pages count them: the defaults are binary and show as 10.73741824 GB.
    const setting = (key: string, value: unknown): void =>
      add("settings", { key, value: JSON.stringify(value), updated_at: ago(60 * DAY) });
    setting("defaultQuotaBytes", 10e9);
    setting("uploadLimits", {
      maxFileBytes: 50e9,
      diskReserve: { percent: 5, bytes: 5e9 },
      inProgressPerAccount: 4,
      inProgressPerInstance: 100,
      createdPerAccountPerHour: 20,
    });

    add("mail_settings", {
      id: "smtp",
      host: "smtp.example.com",
      port: 587,
      tls_mode: "starttls",
      username: "files@example.com",
      password: PLACEHOLDER,
      from_address: "files@example.com",
      updated_at: ago(60 * DAY),
    });

    // The server's own start-up events would show the build's version and the run's address.
    database.exec("DELETE FROM audit_events");
    const event = (
      age: number,
      actorId: string | null,
      action: string,
      details: object,
      target: readonly [kind: string, id: string] | null = null,
      outcome: "succeeded" | "failed" | "denied" = "succeeded",
    ): void =>
      add("audit_events", {
        id: randomUUID(),
        at: ago(age),
        actor_kind: actorId === null ? "anonymous" : "account",
        actor_account_id: actorId,
        actor_username: actorId === null ? null : (usernames.get(actorId) ?? null),
        action,
        target_kind: target?.[0] ?? null,
        target_id: target?.[1] ?? null,
        outcome,
        ip: actorId === ada ? "203.0.113.24" : "198.51.100.32",
        user_agent: chromeOnWindows,
        details: JSON.stringify(details),
      });
    const upload = (age: number, userId: string, path: string, size: number): void =>
      event(age, userId, "file.uploaded", { resourceId: null, path, size: Math.round(size), onConflict: "ask" });

    event(2 * MINUTE, ada, "sign-in.succeeded", { method: "password", secondFactor: "totp" }, ["account", ada]);
    upload(25 * MINUTE, maya, "Conference slides.pdf", 12.4 * MB);
    upload(40 * MINUTE, maya, "Thesis draft.docx", 2.1 * MB);
    event(55 * MINUTE, null, "share-link.password-failed", { limitReached: false }, ["share-link", videoLink], "denied");
    event(
      2 * HOUR,
      ada,
      "share-link.created",
      {
        resourceId: projects,
        path: "Project plan.pdf",
        kind: "file",
        hasPassword: false,
        expiresAt: ahead(6 * DAY),
        access: "selected-users",
        allowedUserIds: [maya, tom],
      },
      ["share-link", planLink],
    );
    upload(3 * HOUR, tom, "Site survey.zip", 210 * MB);
    event(4 * HOUR, ada, "settings.changed", { keys: ["sessionTimeouts"] });
    upload(6 * HOUR, maya, "Invoice 0412.pdf", 182_000);
    event(26 * HOUR, null, "sign-in.failed", { method: "password", reason: "wrong-password" }, null, "failed");
    upload(28 * HOUR, priya, "Holiday.mov", 512 * MB);
    event(30 * HOUR, ada, "second-factor.added", { kind: "passkey" }, ["passkey", randomUUID()]);
    upload(3 * DAY, leo, "Portfolio.pdf", 22 * MB);
    event(9 * DAY, ada, "account.disabled", { revokedSessions: 1 }, ["account", hanna]);
  });
  return data;
}

/** What Settings › Updates shows (contracts' updatesOverviewSchema): a release build with a newer one out, which a development build can't answer. */
export const sampleUpdates = {
  current: { version: "1.2.0" },
  check: {
    enabled: true,
    checkedAt: ago(48 * MINUTE),
    failedAt: null,
    latest: {
      version: "1.3.0",
      publishedAt: "2026-11-26T12:00:00.000Z",
      releaseNotesUrl: "https://github.com/przemczan/not-unreachable/releases/tag/v1.3.0",
      installable: true,
      notInstallableBecause: null,
    },
  },
  install: {
    enabled: true,
    switchCommand: "sudo not-unreachable update-from-ui on",
    installerCommand: "curl -fsSL https://github.com/przemczan/not-unreachable/releases/latest/download/install.sh | sudo bash",
  },
  update: null,
};
