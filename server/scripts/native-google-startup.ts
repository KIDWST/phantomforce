/** Private launcher IPC. Never print this manifest into public/service logs. */
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { parse } from "dotenv";
import { readNativeGoogleStartupPlan } from "../src/connectors/native-google-startup.js";

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 3 || args[0] !== "--env-file" || !isAbsolute(args[1]) || args[2] !== "--quiescent") throw new Error("Invalid startup IPC arguments.");
  const path = resolve(args[1]), before = await lstat(path), actual = await realpath(path);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 1024 * 1024
    || (process.platform === "win32" ? actual.toLowerCase() !== path.toLowerCase() : actual !== path)) throw new Error("Invalid private startup configuration.");
  let handle, bytes: Buffer | undefined;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const opened = await handle.stat(); if (opened.dev !== before.dev || opened.ino !== before.ino) throw new Error("Private startup configuration changed.");
    const chunks: Buffer[] = []; let count = 0;
    while (true) { const chunk = Buffer.alloc(16384), read = await handle.read(chunk, 0, chunk.length, null); if (!read.bytesRead) break;
      count += read.bytesRead; if (count > 1024 * 1024) throw new Error("Private startup configuration exceeded its bound."); chunks.push(chunk.subarray(0, read.bytesRead)); }
    bytes = Buffer.concat(chunks); const after = await lstat(path);
    if (after.isSymbolicLink() || after.dev !== opened.dev || after.ino !== opened.ino) throw new Error("Private startup configuration changed.");
    if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs) throw new Error("Private startup configuration changed.");
    const env = { ...process.env, ...parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)), PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY: "false" };
    bytes.fill(0); bytes = undefined;
    console.log(JSON.stringify(await readNativeGoogleStartupPlan(env, { quiescent: true })));
  } finally { bytes?.fill(0); await handle?.close(); }
}
main().catch(() => {
  console.log(JSON.stringify({ version: 1, complete: false, reason: "GOOGLE_STARTUP_CONFIGURATION", remainingLocks: 0, manifest: [] })); process.exitCode = 1;
});
