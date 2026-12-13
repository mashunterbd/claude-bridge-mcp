// Self-contained tests: starts the server on a random port with a throwaway project folder.
// Run: npm test
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const token = crypto.randomBytes(32).toString("hex");
const port = 20000 + Math.floor(Math.random() * 20000);
const project = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-test-"));
const outside = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-outside-"));
fs.writeFileSync(path.join(outside, "secret.txt"), "top secret");

let passed = 0;
let failed = 0;
const check = (name, cond, extra = "") => {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.log(`  FAIL ${name} ${extra}`);
  }
};

const server = spawn(process.execPath, [path.join(here, "server.js")], {
  env: { ...process.env, MCP_TOKEN: token, PROJECT_DIR: project, PORT: String(port) },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

const base = `http://127.0.0.1:${port}/mcp`;
await new Promise((resolve, reject) => {
  const t0 = Date.now();
  const iv = setInterval(() => {
    if (serverLog.includes("listening")) { clearInterval(iv); resolve(); }
    else if (Date.now() - t0 > 8000) { clearInterval(iv); reject(new Error("server did not start:\n" + serverLog)); }
  }, 100);
});

const textOf = (r) => r.content.map((c) => c.text).join("\n");

try {
  console.log("auth");
  let r = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  check("no token -> 401", r.status === 401);
  r = await fetch(base, { method: "POST", headers: { authorization: "Bearer wrong", "content-type": "application/json" }, body: "{}" });
  check("wrong token -> 401", r.status === 401);

  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(base), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));

  console.log("tools");
  const tools = (await client.listTools()).tools.map((t) => t.name);
  for (const n of ["environment_info", "list_files", "read_file", "write_file", "edit_file", "delete_file", "run_command", "job_output", "job_stop"]) {
    check(`tool ${n} exposed`, tools.includes(n));
  }
  const call = async (name, args) => client.callTool({ name, arguments: args });

  console.log("files");
  r = await call("write_file", { path: "src/app.js", content: "console.log('hi');\nconst a = 1;\n" });
  check("write_file creates nested file", !r.isError && fs.existsSync(path.join(project, "src/app.js")));
  r = await call("read_file", { path: "src/app.js" });
  check("read_file returns content", textOf(r).includes("const a = 1"));
  r = await call("read_file", { path: "src/app.js", start_line: 2, end_line: 2 });
  check("read_file line range", textOf(r).includes("const a = 1") && !textOf(r).includes("console.log"));
  r = await call("edit_file", { path: "src/app.js", old_str: "const a = 1;", new_str: "const a = 2;" });
  check("edit_file replaces text", !r.isError && fs.readFileSync(path.join(project, "src/app.js"), "utf8").includes("const a = 2"));
  r = await call("edit_file", { path: "src/app.js", old_str: "nope", new_str: "x" });
  check("edit_file missing text -> error", r.isError === true);
  r = await call("list_files", {});
  check("list_files shows tree", textOf(r).includes("src/") && textOf(r).includes("app.js"));

  console.log("path + secret safety");
  r = await call("read_file", { path: "../" + path.basename(outside) + "/secret.txt" });
  check("../ traversal blocked", r.isError === true);
  r = await call("write_file", { path: "/etc/evil", content: "x" });
  check("absolute path outside blocked", r.isError === true);
  let linkCreated = true;
  try {
    // "junction" needs no admin rights on Windows; on other systems the type argument is ignored.
    fs.symlinkSync(outside, path.join(project, "link"), "junction");
  } catch (e) {
    linkCreated = false;
    console.log(`  skip symlink escape test (cannot create links here: ${e.code})`);
  }
  if (linkCreated) {
    r = await call("read_file", { path: "link/secret.txt" });
    check("symlink escape blocked", r.isError === true && !textOf(r).includes("top secret"));
  }
  r = await call("write_file", { path: ".env", content: "A=1" });
  check(".env write blocked", r.isError === true);
  r = await call("write_file", { path: ".git/hooks/pre-commit", content: "x" });
  check(".git write blocked", r.isError === true);

  console.log("commands");
  r = await call("run_command", { command: "node", args: ["--version"] });
  check("node --version runs", textOf(r).includes("FINISHED with exit code 0") && textOf(r).includes("v"));
  r = await call("run_command", { command: "curl", args: ["https://example.com"] });
  check("non-allowlisted command blocked", r.isError === true);
  r = await call("run_command", { command: "/bin/sh", args: ["-c", "id"] });
  check("path-style command blocked", r.isError === true);
  r = await call("run_command", { command: "node", args: ["-e", "console.log(String(process.env.MCP_TOKEN))"] });
  check("child does not inherit MCP_TOKEN", textOf(r).includes("undefined") && !textOf(r).includes(token));
  r = await call("run_command", { command: "node", args: ["-e", "console.log(process.cwd())"], cwd: "src" });
  check("cwd respected", textOf(r).includes(path.join(fs.realpathSync(project), "src")));
  r = await call("run_command", { command: "node", args: ["-v"], cwd: "../" });
  check("cwd traversal blocked", r.isError === true);

  console.log("git policy");
  r = await call("run_command", { command: "git", args: ["init", "-b", "main"] });
  check("git init works", textOf(r).includes("exit code 0"), textOf(r));
  r = await call("run_command", { command: "git", args: ["-c", "alias.x=!id", "x"] });
  check("git -c blocked", r.isError === true);
  r = await call("run_command", { command: "git", args: ["config", "alias.x", "!id"] });
  check("git config write blocked", r.isError === true);
  r = await call("run_command", { command: "git", args: ["config", "--list"] });
  check("git config --list allowed", !r.isError);
  r = await call("run_command", { command: "git", args: ["push", "--force", "origin", "main"] });
  check("git push --force blocked", r.isError === true);
  r = await call("run_command", { command: "git", args: ["push", "origin", "+main"] });
  check("git push +refspec blocked", r.isError === true);
  r = await call("run_command", { command: "git", args: ["status", "--short"] });
  check("git status works", !r.isError && textOf(r).includes("src/"));

  console.log("background jobs");
  r = await call("run_command", {
    command: "node",
    args: ["-e", "console.log('start'); setTimeout(()=>console.log('finished-late'), 2500)"],
    wait_seconds: 1,
  });
  const m = /job_id: ([0-9a-f]+)/.exec(textOf(r));
  check("slow command becomes background job", textOf(r).includes("RUNNING") && !!m);
  r = await call("job_output", { job_id: m[1], wait_seconds: 10 });
  check("job_output waits and returns result", textOf(r).includes("FINISHED") && textOf(r).includes("finished-late"));
  r = await call("run_command", { command: "node", args: ["-e", "setInterval(()=>{},1000)"], wait_seconds: 0 });
  const m2 = /job_id: ([0-9a-f]+)/.exec(textOf(r));
  r = await call("job_stop", { job_id: m2[1] });
  check("job_stop kills a running job", !textOf(r).includes("RUNNING"));
  r = await call("run_command", { command: "node", args: ["-e", "setInterval(()=>{},1000)"], wait_seconds: 5, timeout_seconds: 1 });
  check("timeout kills runaway job", textOf(r).includes("KILLED after timeout"), textOf(r));

  console.log("delete");
  r = await call("delete_file", { path: "src/app.js" });
  check("delete_file removes file", !r.isError && !fs.existsSync(path.join(project, "src/app.js")));
  r = await call("delete_file", { path: "src" });
  check("delete_file refuses folders", r.isError === true);

  await client.close();
} catch (e) {
  failed++;
  console.log("  FAIL unexpected error:", e);
} finally {
  server.kill();
  fs.rmSync(project, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) {
  console.log("--- server log ---\n" + serverLog);
  process.exit(1);
}
