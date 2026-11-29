/** Operator CLI. Output is sanitized; private key material is never printed. */
import { lstat, open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import { loadNativeGoogleEncryption, NativeGoogleEncryptionError, nativeGoogleEncryptionStatus } from "../src/connectors/native-gmail-encryption.js";

async function main() {
  const args = process.argv.slice(2); let envFile: string | undefined, apply = false;
  while (args.length) {
    const flag = args.shift();
    if (flag === "--apply") apply = true;
    else if (flag === "--env-file" && args[0] && !envFile) envFile = resolve(args.shift()!);
    else throw new Error("Invalid operator arguments.");
  }
  if (apply && !envFile) throw new Error("Applying initialization requires an explicit server environment file.");
  const path = envFile || resolve(dirname(fileURLToPath(import.meta.url)), "../.env");
  let contents = Buffer.alloc(0), handle;
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) throw new Error("Invalid private environment file.");
    handle = await open(path, "r");
    const chunks: Buffer[] = []; let size = 0;
    while (true) { const bytes = Buffer.alloc(16384), result = await handle.read(bytes, 0, bytes.length, null); if (!result.bytesRead) break;
      size += result.bytesRead; if (size > 1024 * 1024) throw new Error("Private configuration exceeded its bound."); chunks.push(bytes.subarray(0, result.bytesRead)); }
    contents = Buffer.concat(chunks);
  } finally { await handle?.close(); }
  const env = { ...process.env, ...parse(contents) }; contents.fill(0);
  const result = await loadNativeGoogleEncryption(env, { bootstrap: apply });
  console.log(JSON.stringify({ ok: true, ...nativeGoogleEncryptionStatus(result), created: result.created, source: result.source }));
}
main().catch(error => {
  console.error(JSON.stringify({ ok: false, code: error instanceof NativeGoogleEncryptionError ? error.code : "GOOGLE_KEY_OPERATOR_CONFIGURATION",
    error: error instanceof NativeGoogleEncryptionError ? error.message : "Check the explicit private server configuration and operator arguments." }));
  process.exitCode = 1;
});
