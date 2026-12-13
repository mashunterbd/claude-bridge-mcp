// Post-install verification for claude-bridge-mcp.
// Run from the server folder AFTER `npm install`, with the server already running:
//   node verify.js
// It prints a compact PASS/FAIL report. The secret token is never printed.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const here = path.dirname(fileURLToPath(import.meta.url));

// Same tiny .env loader as server.js (real environment variables win).
const envFile = path.join(here, ".env");
if (fs.existsSync(envFile)) {
  for (const raw of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

const TOKEN = process.env.MCP_TOKEN || "";
const PORT = Number(process.env.PORT || 8484);
const PROJECT_DIR = process.env.PROJECT_DIR || "";
const base = `http://127.0.0.1:${PORT}/mcp`;

let total = 0;
let failures = 0;
function record(name, ok, detail = "") {
  total++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} | ${name}${detail ? " | " + detail : ""}`);
}
const oneLine = (s) => String(s).replace(/\s+/g, " ").trim().slice(0, 200);
const git = (args) => execFileSync("git", ["-C", PROJECT_DIR, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

console.log("=== BRIDGE VERIFY REPORT ===");
console.log(`time     : ${new Date().toISOString()}`);
console.log(`platform : ${process.platform}, node ${process.version}`);
console.log(`server   : ${here}`);
console.log(`project  : ${PROJECT_DIR || "(not set)"}`);
console.log(`port     : ${PORT}`);
console.log("---");

// ---- configuration (token value is never printed)
record("MCP_TOKEN set and >= 32 chars", TOKEN.length >= 32, `length=${TOKEN.length}`);
let projectReal = "";
try {
  projectReal = fs.realpathSync(PROJECT_DIR);
  record("PROJECT_DIR is an existing folder", fs.statSync(projectReal).isDirectory());
} catch (e) {
  record("PROJECT_DIR is an existing folder", false, e.message);
}
if (projectReal) {
  const rel = path.relative(projectReal, fs.realpathSync(here));
  const outside = rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel);
  record("server folder is OUTSIDE the project folder", outside);
  record("project folder is a git clone (.git exists)", fs.existsSync(path.join(projectReal, ".git")));
  try {
    const remote = git(["remote", "get-url", "origin"]).replace(/\/\/[^@/]+@/, "//***@");
    record("git remote origin", /github\.com[/:]mashunterbd\/Handoff/i.test(remote), remote);
    record("git HEAD", true, oneLine(git(["log", "-1", "--oneline"])));
  } catch (e) {
    record("git remote/log readable", false, oneLine(e.stderr || e.message));
  }
}

// ---- HTTP auth behaviour
try {
  let r = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  record("request without token -> 401", r.status === 401, `status=${r.status}`);
  r = await fetch(base, { method: "POST", headers: { authorization: "Bearer wrong-token", "content-type": "application/json" }, body: "{}" });
  record("request with wrong token -> 401", r.status === 401, `status=${r.status}`);
} catch (e) {
  record("server reachable on 127.0.0.1", false, `${e.message} (is the server running?)`);
}

// ---- real MCP session
let client;
try {
  client = new Client({ name: "bridge-verify", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(base), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }));
  const tools = (await client.listTools()).tools.map((t) => t.name).sort();
  const expected = ["delete_file", "edit_file", "environment_info", "job_output", "job_stop", "list_files", "read_file", "run_command", "write_file"];
  record("MCP session + tools/list", expected.every((t) => tools.includes(t)), `${tools.length} tools: ${tools.join(", ")}`);

  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError === true, text: r.content.map((c) => c.text).join("\n") };
  };
  let r = await call("environment_info");
  record("tool environment_info", !r.isError, oneLine(r.text));
  r = await call("list_files", { depth: 1 });
  record("tool list_files sees project root", !r.isError && r.text.includes("mcp-server"), oneLine(r.text).slice(0, 120));
  r = await call("run_command", { command: "git", args: ["status", "--short"] });
  record("tool run_command: git status", !r.isError && r.text.includes("exit code 0"), oneLine(r.text.split("--- output ---")[1] || "").slice(0, 100) || "clean");
  r = await call("run_command", { command: "node", args: ["--version"] });
  record("tool run_command: node --version", r.text.includes("exit code 0"), oneLine(r.text.split("--- output ---")[1] || ""));
  r = await call("run_command", { command: "npm", args: ["--version"] });
  record("tool run_command: npm --version (Windows npm path)", r.text.includes("exit code 0"), oneLine(r.text.split("--- output ---")[1] || r.text));

  const tmp = ".bridge-verify.tmp";
  r = await call("write_file", { path: tmp, content: "verify-ok" });
  let ok = !r.isError;
  r = await call("read_file", { path: tmp });
  ok = ok && r.text === "verify-ok";
  r = await call("delete_file", { path: tmp });
  ok = ok && !r.isError && projectReal && !fs.existsSync(path.join(projectReal, tmp));
  record("write -> read -> delete round trip", ok);

  r = await call("read_file", { path: "../outside.txt" });
  record("path traversal is blocked", r.isError, oneLine(r.text));
  r = await call("run_command", { command: "curl", args: ["--version"] });
  record("non-allow-listed command is blocked", r.isError, oneLine(r.text));
} catch (e) {
  record("MCP session", false, oneLine(e.message));
} finally {
  try { await client?.close(); } catch { /* ignore */ }
}

console.log("---");
console.log(failures === 0 ? `RESULT: ALL ${total} CHECKS PASSED` : `RESULT: ${failures} OF ${total} CHECKS FAILED`);
process.exit(failures === 0 ? 0 : 1);
