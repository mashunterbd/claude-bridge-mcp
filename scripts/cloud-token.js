// Generate a random secret token for the cloud deployment and save it to ".cloud-token".
//
//   npm run cloud:token
//
// The token is written to the file only. It is never printed.
// Open the file, copy the token where it is needed, then delete the file.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = path.join(serverDir, ".cloud-token");

if (fs.existsSync(file)) {
  console.error("\n  [error] .cloud-token already exists. Delete it first if you want a new one.\n");
  process.exit(1);
}

const token = crypto.randomBytes(32).toString("hex"); // 64 hex characters
fs.writeFileSync(file, token, { mode: 0o600 });
console.log(`\n  Token saved to ${file} (${token.length} characters, not shown).`);
console.log("  Copy it from the file and paste it as BRIDGE_TOKEN when MCPize asks for your connection credential.\n");
