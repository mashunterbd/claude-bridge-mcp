// Check that your public Cloudflare URL reaches this server and that the token works.
//
//   npm run check-url -- https://origin.yourdomain.com/mcp
//
// Expected result:
//   without token -> 401 (the server refuses strangers)
//   with token    -> 200 (the MCP handshake works)
// The token is read from .env and sent only to the URL you pass. It is never printed.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { readEnv } from "./env-file.js";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const token = readEnv(path.join(serverDir, ".env")).MCP_TOKEN || "";

const fail = (m) => {
  console.error(`\n  [error] ${m}\n`);
  process.exit(1);
};

const urlArg = process.argv[2];
if (!urlArg) fail("Usage: npm run check-url -- https://origin.yourdomain.com/mcp");

let url;
try {
  url = new URL(urlArg);
} catch {
  fail(`That is not a valid URL: ${urlArg}`);
}
const local = ["127.0.0.1", "localhost"].includes(url.hostname);
if (url.protocol !== "https:" && !local) fail("Use an https:// URL, so your token is never sent unencrypted.");
if (token.length < 32) fail("MCP_TOKEN is missing or too short in .env. Run `npm run setup` first.");

const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
const body = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "check-url", version: "1.0.0" } },
});

async function post(extra = {}) {
  try {
    const res = await fetch(url, { method: "POST", headers: { ...headers, ...extra }, body, redirect: "manual" });
    return res.status;
  } catch (e) {
    return `network error: ${e.cause?.code || e.message}`;
  }
}

console.log(`\nChecking ${url.href}\n`);

const noToken = await post();
console.log(`  without token: ${noToken}  ${noToken === 401 ? "[ok] strangers are refused" : "[?] expected 401"}`);

const withToken = await post({ Authorization: `Bearer ${token}` });
console.log(`  with token:    ${withToken}  ${withToken === 200 ? "[ok] handshake works" : "[?] expected 200"}`);

if (noToken === 401 && withToken === 200) {
  console.log("\n  All good. The tunnel and the server are working.\n");
} else {
  console.log("\n  Something is off. See docs/TROUBLESHOOTING.md\n");
  process.exit(1);
}
