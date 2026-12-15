// Checks a Tauri updater signature the way the installed app will before it installs an update, on
// every release runner without installing a verifier. Tauri passes the minisign public key and
// signature files base64-encoded, and signs a BLAKE2b-512 hash of the file (minisign's `ED`).
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { createReadStream } from "node:fs";

function decoded(value: string, what: string): string[] {
  const text = value.trim();
  if (text.length > 16_384 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(text))
    throw new Error(`Invalid base64 updater ${what}`);
  return Buffer.from(text, "base64").toString("utf8").trimEnd().split(/\r?\n/u);
}

function line(text: string | undefined, bytes: number, what: string): Buffer {
  const value = Buffer.from(text ?? "", "base64");
  if (value.length !== bytes || value.toString("base64") !== text)
    throw new Error(`Malformed updater ${what}`);
  return value;
}

function publicKey(encoded: string): { id: Buffer; key: KeyObject } {
  const [comment, body] = decoded(encoded, "public key");
  if (!comment?.startsWith("untrusted comment: ")) throw new Error("Malformed updater public key");
  const value = line(body, 42, "public key");
  if (value.subarray(0, 2).toString("latin1") !== "Ed") throw new Error("Unsupported updater public key");
  const x = value.subarray(10).toString("base64url");
  return {
    id: value.subarray(2, 10),
    key: createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" }),
  };
}

/** Throws unless `file` is signed by the key `encodedKey`, including the signed trusted comment. */
export async function verifyUpdateSignature(file: string, encodedSignature: string, encodedKey: string) {
  const { id, key } = publicKey(encodedKey);
  const [comment, body, trusted, global] = decoded(encodedSignature, "signature");
  if (!comment?.startsWith("untrusted comment: ") || !trusted?.startsWith("trusted comment: "))
    throw new Error("Malformed updater signature");
  const value = line(body, 74, "signature");
  if (value.subarray(0, 2).toString("latin1") !== "ED")
    throw new Error("The updater signature is not a hashed Ed25519 (ED) signature");
  if (!value.subarray(2, 10).equals(id)) throw new Error("The update was signed by another updater key");
  const signature = value.subarray(10);
  const hash = createHash("blake2b512");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (!verify(null, hash.digest(), key, signature))
    throw new Error("The updater signature does not match the file");
  const signedComment = Buffer.from(trusted.slice("trusted comment: ".length), "utf8");
  if (!verify(null, Buffer.concat([signature, signedComment]), key, line(global, 64, "signature")))
    throw new Error("The updater signature's trusted comment was changed");
}
