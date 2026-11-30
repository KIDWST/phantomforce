/** Private launcher IPC only. Never emit decrypted config, secrets or tokens. */
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { parse } from "dotenv";
import { readNativeMetaStartupPlan } from "../src/connectors/native-meta-startup.js";

async function main() {
  const args = process.argv.slice(2), bootstrap = args[3] === "--bootstrap";
  if (args.length !== (bootstrap ? 4 : 3) || args[0] !== "--env-file" || !isAbsolute(args[1] || "") || args[2] !== "--quiescent") throw new Error("Invalid startup arguments.");
  const path = resolve(args[1]!), before = await lstat(path), samePath = (value: string) => process.platform === "win32" ? resolve(value).toLowerCase() === path.toLowerCase() : resolve(value) === path;
  const regular = (value: typeof before) => value.isFile() && !value.isSymbolicLink() && value.nlink === 1 && value.size <= 1024 * 1024;
  const same = (value: typeof before) => regular(value) && value.dev === before.dev && value.ino === before.ino && value.size === before.size && value.mtimeMs === before.mtimeMs && value.ctimeMs === before.ctimeMs;
  if (!regular(before) || !samePath(await realpath(path))) throw new Error("Invalid private startup configuration."); let handle, bytes: Buffer | undefined;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); if (!same(await handle.stat())) throw new Error("Changed private startup configuration.");
    const chunks: Buffer[] = []; let length = 0;
    while (true) { const buffer = Buffer.alloc(16384), part = await handle.read(buffer, 0, buffer.length, null); if (!part.bytesRead) break; length += part.bytesRead; if (length > 1024 * 1024) throw new Error("Private startup configuration exceeded bounds."); chunks.push(buffer.subarray(0, part.bytesRead)); }
    if (!same(await handle.stat()) || !same(await lstat(path)) || !samePath(await realpath(path))) throw new Error("Changed private startup configuration.");
    bytes = Buffer.concat(chunks); const env = { ...process.env, ...parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)), PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY: "false" };
    bytes.fill(0); bytes = undefined; console.log(JSON.stringify(await readNativeMetaStartupPlan(env, { quiescent: true, bootstrap })));
  } finally { bytes?.fill(0); await handle?.close(); }
}
main().catch(() => { console.log(JSON.stringify({ version: 1, complete: false, encryptionReady: false, reason: "META_STARTUP_CONFIGURATION", remainingLocks: 0, manifest: [] })); process.exitCode = 1; });
