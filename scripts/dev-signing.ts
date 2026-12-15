// A stable local signing identity for Catch Dev packages on macOS. macOS remembers a folder access
// grant by the app's designated requirement; an ad-hoc signature's requirement is the build's hash,
// so every rebuild asks again. A self-signed certificate kept per user gives every build the same
// requirement (identifier + certificate hash), which is all the grant needs.
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const certificateName = "Catch Dev Local Signing";
// The password only satisfies PKCS#12; the owner-only directory is what protects the key.
const password = "catch-dev";
const keychainPattern = /^catch-dev-signing-(\d+)\.keychain-db$/u;
const searchListLock = join(tmpdir(), "catch-dev-signing.lock");
// <sys/fcntl.h> on macOS; Node does not export it.
const O_EXLOCK = 0x20;
const signalExitCodes = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

export type Identity = { p12: string; sha1: string };

export function identityDirectory(home = homedir()) {
  return join(home, "Library", "Application Support", "Catch Dev Signing");
}

/** Reuses the user's identity, creating it on first use. */
export function ensureIdentity(directory: string): Identity & { created: boolean } {
  const existing = readIdentity(directory);
  if (existing) return { ...existing, created: false };
  mkdirSync(dirname(directory), { recursive: true });
  const staging = mkdtempSync(join(dirname(directory), ".catch-dev-signing-"));
  try {
    const config = join(staging, "openssl.cnf");
    const key = join(staging, "key.pem");
    const certificate = join(staging, "certificate.pem");
    writeFileSync(
      config,
      [
        "[req]",
        "distinguished_name = dn",
        "x509_extensions = ext",
        "prompt = no",
        "[dn]",
        `CN = ${certificateName}`,
        "[ext]",
        "basicConstraints = critical, CA:false",
        "keyUsage = critical, digitalSignature",
        "extendedKeyUsage = critical, codeSigning",
        "",
      ].join("\n"),
    );
    openssl([
      ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "3650", "-config", config],
      ...["-keyout", key, "-out", certificate],
    ]);
    openssl([
      ...["pkcs12", "-export", "-name", certificateName, "-passout", `pass:${password}`],
      ...["-inkey", key, "-in", certificate, "-out", join(staging, "identity.p12")],
    ]);
    rmSync(key);
    rmSync(config);
    try {
      // Concurrent first builds must agree on one identity: the first rename wins, and nothing
      // here deletes the directory, which may hold the winner's identity at any moment.
      renameSync(staging, directory);
      return { ...readIdentity(directory)!, created: true };
    } catch {
      const winner = readIdentity(directory);
      if (!winner) {
        throw new Error(`${directory} 已存在但不完整。删除这个目录后重新构建，会生成一张新的签名证书。`);
      }
      rmSync(staging, { recursive: true, force: true });
      return { ...winner, created: false };
    }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

function readIdentity(directory: string): Identity | undefined {
  const p12 = join(directory, "identity.p12");
  const certificate = join(directory, "certificate.pem");
  if (!existsSync(p12) || !existsSync(certificate)) return undefined;
  const sha1 = new X509Certificate(readFileSync(certificate)).fingerprint.replaceAll(":", "");
  return { p12, sha1 };
}

/**
 * Loads the identity into a keychain of its own for one build and puts it on the user's search
 * list, where `codesign` looks. An unlocked keychain of its own lets codesign use the key without
 * a prompt and leaves the login keychain untouched. Returns the function that removes it again.
 */
export function openKeychain(identity: Identity) {
  const keychain = join(tmpdir(), `catch-dev-signing-${process.pid}.keychain-db`);
  // Creating and deleting a keychain also rewrite the search list.
  withSearchListLock(() => {
    removeAbandonedKeychains();
    // The keychain lives for one build and holds only a key whose file is already the user's.
    security(["create-keychain", "-p", "", keychain]);
    security([
      "list-keychains",
      "-d",
      "user",
      "-s",
      ...userKeychains().filter((k) => k !== keychain),
      keychain,
    ]);
  });
  const close = () => withSearchListLock(() => security(["delete-keychain", keychain]));
  try {
    // No automatic lock, which a long first build would otherwise outlast.
    security(["set-keychain-settings", keychain]);
    security(["unlock-keychain", "-p", "", keychain]);
    security([
      ...["import", identity.p12, "-k", keychain, "-f", "pkcs12", "-P", password],
      ...["-T", "/usr/bin/codesign"],
    ]);
    security(["set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", "", keychain]);
    return close;
  } catch (error) {
    close();
    throw error;
  }
}

/**
 * Runs one edit of the user's keychain search list at a time. Each edit rewrites the whole list,
 * so two overlapping builds could otherwise drop each other's keychain before bundling signs.
 */
export function withSearchListLock<T>(edit: () => T, lock = searchListLock): T {
  // The kernel takes the lock as the file opens, waiting for another holder, and releases it when
  // the file closes or its process dies, so a killed build never leaves it held.
  const file = openSync(lock, constants.O_RDONLY | constants.O_CREAT | O_EXLOCK);
  try {
    return edit();
  } finally {
    closeSync(file);
  }
}

/** Keychains of builds that ended without cleanup: killed, or their terminal closed. */
function removeAbandonedKeychains() {
  for (const keychain of userKeychains()) {
    const pid = Number(keychainPattern.exec(basename(keychain))?.[1]);
    if (pid && !running(pid) && existsSync(keychain)) security(["delete-keychain", keychain]);
  }
  const listed = userKeychains();
  const kept = listed.filter((keychain) => existsSync(keychain) || !keychainPattern.test(basename(keychain)));
  if (kept.length !== listed.length) security(["list-keychains", "-d", "user", "-s", ...kept]);
}

function userKeychains() {
  return security(["list-keychains", "-d", "user"])
    .split("\n")
    .map((line) => line.trim().replace(/^"|"$/gu, ""))
    .filter(Boolean);
}

function running(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Signs a scratch copy of a system tool the way the bundler will sign the app. */
export function probeSigning(identity: Identity) {
  const directory = mkdtempSync(join(tmpdir(), "catch-dev-signing-probe-"));
  try {
    const probe = join(directory, "probe");
    copyFileSync("/usr/bin/true", probe);
    execFileSync("/usr/bin/codesign", ["--force", "-s", identity.sha1, probe], {
      stdio: ["ignore", "ignore", "pipe"],
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function security(args: string[]) {
  return execFileSync("/usr/bin/security", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function openssl(args: string[]) {
  // The system LibreSSL writes PKCS#12 that `security import` reads on every supported macOS; a
  // newer OpenSSL earlier on PATH defaults to algorithms it may reject.
  execFileSync("/usr/bin/openssl", args, { stdio: ["ignore", "ignore", "pipe"] });
}

/**
 * The Tauri bundle settings that sign this Catch Dev build with the user's identity, or none when
 * that fails here; the build then keeps its ad-hoc signature and says what that costs.
 */
export function prepareDevSigning(directory = identityDirectory()) {
  let close: (() => unknown) | undefined;
  try {
    const identity = ensureIdentity(directory);
    close = openKeychain(identity);
    probeSigning(identity);
    process.once("exit", () => {
      try {
        close?.();
      } catch {
        // A keychain that is already gone needs no cleanup.
      }
    });
    for (const signal of Object.keys(signalExitCodes) as (keyof typeof signalExitCodes)[]) {
      process.once(signal, () => process.exit(signalExitCodes[signal]));
    }
    if (identity.created) {
      console.warn(
        `已创建本机签名证书（${directory}）。之后每次构建的 Catch Dev 都用它签名，macOS 授予的文件访问权限可以跨构建保留。删除这个目录会换一张证书，权限需要重新授予一次。`,
      );
    }
    // Hardened runtime matters for distribution, not identity; leaving it off keeps signed and
    // ad-hoc dev builds behaving alike (debugger attach, DYLD_* variables).
    return { signingIdentity: identity.sha1, hardenedRuntime: false };
  } catch (error) {
    try {
      close?.();
    } catch {
      // The failure below is the one to report.
    }
    const stderr = String((error as { stderr?: unknown }).stderr ?? "").trim();
    console.warn(
      `本机签名设置失败：${stderr || (error instanceof Error ? error.message : String(error))}\n这次的 Catch Dev 使用临时签名，macOS 授予的文件访问权限不会保留到下一次构建。请在 Mac 本机登录后的终端里重新构建；仍然失败时，把这段输出发给维护者。`,
    );
    return undefined;
  }
}
