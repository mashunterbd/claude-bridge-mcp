// claude-bridge-mcp
// A cross-platform, self-hosted MCP server (Streamable HTTP) giving AI agents scoped access
// to one or more project folders:
//   - read / write / edit / delete files inside configured project roots
//   - run allow-listed commands (git, node, npm, ...) with background-job support
//   - optionally auto-starts and stops a Cloudflare Tunnel controlled via .env (TUNNEL_RUN=yes|no)
// Local mode: listens on 127.0.0.1 only and requires "Authorization: Bearer <MCP_TOKEN>".
// Cloud mode (CLOUD_MODE=1): every user brings their OWN token and gets a private workspace folder.

import express from "express";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import fssync from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { startTunnel } from "./tunnel.js";

// ---------------------------------------------------------------- config
const here = path.dirname(fileURLToPath(import.meta.url));

// Tiny .env loader (KEY=VALUE per line). Real environment variables win.
function loadDotEnv(file) {
  if (!fssync.existsSync(file)) return;
  for (const raw of fssync.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}
loadDotEnv(path.join(here, ".env"));

function fatal(msg) {
  console.error(`[config error] ${msg}`);
  process.exit(1);
}

// A stray failure in one request must never take the whole connector down.
process.on("uncaughtException", (e) => console.error("uncaughtException:", e));
process.on("unhandledRejection", (e) => console.error("unhandledRejection:", e));

const CLOUD = process.env.CLOUD_MODE === "1";
// Local mode: one shared secret (MCP_TOKEN). Cloud mode: per-user tokens, so no publisher secret is needed.
const TOKEN = process.env.MCP_TOKEN || "";
if (!CLOUD && TOKEN.length < 32) fatal("MCP_TOKEN must be set and at least 32 characters long.");

function stripQuotes(s) {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function splitEntry(entry) {
  const trimmed = stripQuotes(entry);
  const aliasMatch = /^([a-zA-Z0-9._-]+)=(.+)$/.exec(trimmed);
  if (aliasMatch) {
    return { alias: aliasMatch[1], rawPath: stripQuotes(aliasMatch[2]) };
  }
  return { alias: null, rawPath: trimmed };
}

function splitProjectEntries(raw) {
  const primary = raw
    .split(/[;\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const entries = [];
  for (const seg of primary) {
    const { rawPath } = splitEntry(seg);
    if (seg.includes(",") && !fssync.existsSync(rawPath)) {
      for (const part of seg.split(",")) {
        const cleaned = part.trim();
        if (cleaned) entries.push(cleaned);
      }
    } else {
      entries.push(seg);
    }
  }
  return entries;
}

function loadProjectRoots() {
  if (CLOUD) {
    const cloudDir = (process.env.PROJECT_DIR || "").trim() || "/data/workspaces";
    fssync.mkdirSync(cloudDir, { recursive: true });
    const real = fssync.realpathSync(path.resolve(cloudDir));
    return [{ name: "workspace", real }];
  }

  const rawList = (process.env.PROJECT_DIRS || "").trim() || (process.env.PROJECT_DIR || "").trim();
  if (!rawList) {
    fatal("PROJECT_DIRS (or PROJECT_DIR) must be set to at least one accessible project folder.");
  }

  const entries = splitProjectEntries(rawList);
  if (!entries.length) {
    fatal("PROJECT_DIRS (or PROJECT_DIR) does not contain any valid folder entries.");
  }

  const roots = [];
  const seenReal = new Set();
  const seenNames = new Map();

  for (const entry of entries) {
    const { alias, rawPath } = splitEntry(entry);
    if (!rawPath) continue;

    let real;
    try {
      real = fssync.realpathSync(path.resolve(rawPath));
      if (!fssync.statSync(real).isDirectory()) throw new Error("not a directory");
    } catch (e) {
      fatal(`Project directory "${rawPath}" is not usable: ${e.message}`);
    }

    const dedupeKey = process.platform === "win32" ? real.toLowerCase() : real;
    if (seenReal.has(dedupeKey)) continue;
    seenReal.add(dedupeKey);

    const baseName = alias || path.basename(real) || "root";
    const nameKey = baseName.toLowerCase();
    const count = (seenNames.get(nameKey) || 0) + 1;
    seenNames.set(nameKey, count);
    const name = count === 1 ? baseName : `${baseName}-${count}`;

    roots.push({ name, real });
  }

  if (!roots.length) {
    fatal("No valid project directories were loaded.");
  }
  return roots;
}

const ROOTS = loadProjectRoots();
const DEFAULT_ROOT = ROOTS[0];
const BASE_ROOT = DEFAULT_ROOT.real;

// Per-request context: in cloud mode each user gets an isolated workspace and job table.
const als = new AsyncLocalStorage();
const sharedJobs = new Map();
const ctx = () => als.getStore() || { root: BASE_ROOT, jobs: sharedJobs };

const PORT = Number(process.env.PORT || 8484);
const HOST = CLOUD ? "0.0.0.0" : "127.0.0.1"; // local: loopback only; CLOUD_MODE=1: container listens on all interfaces
const ALLOW_ENV_FILES = process.env.ALLOW_ENV_FILES === "1";

const DEFAULT_ALLOWED = ["git", "node", "npm", "npx", "python", "python3", "pip", "pip3"];
const ALLOWED = new Set(
  (process.env.ALLOWED_COMMANDS || DEFAULT_ALLOWED.join(","))
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
);

const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_WRITE_BYTES = 2 * 1024 * 1024;
const MAX_JOB_OUTPUT = 200_000; // characters kept per job
const MAX_RESPONSE_CHARS = 20_000; // characters returned per tool call
const MAX_WAIT_SECONDS = 25; // remote clients time out on long calls, so we never block longer
const SKIP_DIRS = new Set(["node_modules", ".git", "__pycache__", ".venv", "venv", ".next", "dist", "build"]);

// ---------------------------------------------------------------- path safety
function isOutside(rel) {
  return rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel);
}

function resolveProjectRoot(projectRef) {
  if (CLOUD) {
    return { name: "workspace", real: ctx().root };
  }
  if (!projectRef || !String(projectRef).trim()) return DEFAULT_ROOT;
  const ref = String(projectRef).trim();
  const refLower = ref.toLowerCase();

  const byName = ROOTS.find((r) => r.name.toLowerCase() === refLower);
  if (byName) return byName;

  const resolvedRef = path.resolve(ref);
  const byPath = ROOTS.find((r) =>
    process.platform === "win32"
      ? r.real.toLowerCase() === resolvedRef.toLowerCase()
      : r.real === resolvedRef
  );
  if (byPath) return byPath;

  const available = ROOTS.map((r) => r.name).join(", ");
  throw new Error(`Unknown project "${ref}". Available projects: ${available}`);
}

function resolveInside(rootObj, rel = ".") {
  if (typeof rel !== "string" || rel.includes("\0")) throw new Error("Invalid path");
  const abs = path.resolve(rootObj.real, rel);
  if (isOutside(path.relative(rootObj.real, abs))) {
    throw new Error(`Path escapes project folder "${rootObj.name}"`);
  }
  // Follow symlinks/junctions on the nearest existing ancestor so links cannot escape the root.
  let probe = abs;
  while (!fssync.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  const real = fssync.realpathSync(probe);
  if (isOutside(path.relative(rootObj.real, real))) {
    throw new Error(`Path escapes project folder "${rootObj.name}" (symlink)`);
  }
  return abs;
}

function relFromRoot(rootObj, abs) {
  return path.relative(rootObj.real, abs) || ".";
}

function assertReadable(abs) {
  if (!ALLOW_ENV_FILES && path.basename(abs).toLowerCase().startsWith(".env")) {
    throw new Error("Access to .env files is disabled (set ALLOW_ENV_FILES=1 to allow).");
  }
}

function assertWritable(rootObj, abs) {
  assertReadable(abs);
  const parts = path.relative(rootObj.real, abs).split(path.sep);
  if (parts.includes(".git")) throw new Error("Writing inside .git is not allowed.");
}

// ---------------------------------------------------------------- command policy
const GIT_BLOCKED_SUBCOMMANDS = new Set([
  "difftool",
  "mergetool",
  "filter-branch",
  "daemon",
  "instaweb",
  "credential",
]);
const GIT_BLOCKED_FLAGS = [
  "--exec",
  "--exec-path",
  "--upload-pack",
  "--receive-pack",
  "--config-env",
  "--git-dir",
  "--work-tree",
];
const GIT_FORCE_FLAGS = new Set(["-f", "--force", "--force-with-lease", "--force-if-includes", "--mirror", "--delete"]);

function validateCommand(command, args) {
  if (typeof command !== "string" || /[\\/]/.test(command) || command.includes("\0")) {
    throw new Error("Command must be a bare program name (no paths).");
  }
  const name = command.toLowerCase().replace(/\.exe$/, "");
  if (!ALLOWED.has(name)) {
    throw new Error(`Command "${command}" is not allowed. Allowed: ${[...ALLOWED].join(", ")}`);
  }
  for (const a of args) {
    if (typeof a !== "string" || a.includes("\0")) throw new Error("Invalid argument.");
  }
  if (name === "git") {
    const sub = args.findIndex((a) => !a.startsWith("-"));
    const globalOpts = sub === -1 ? args : args.slice(0, sub);
    if (globalOpts.length) {
      throw new Error("git global options (e.g. -c, -C) are not allowed; put options after the subcommand.");
    }
    if (sub === -1) return name;
    const subcmd = args[sub];
    const rest = args.slice(sub + 1);
    if (GIT_BLOCKED_SUBCOMMANDS.has(subcmd)) throw new Error(`git ${subcmd} is not allowed.`);
    if (subcmd === "config") {
      const readOnly = rest.some((a) => ["--get", "--get-all", "--list", "-l"].includes(a));
      if (!readOnly) throw new Error("git config is read-only here (--get / --list).");
    }
    if (
      rest.some((a) => GIT_BLOCKED_FLAGS.some((f) => a === f || a.startsWith(f + "="))) ||
      rest.some((a) => a.includes("ext::"))
    ) {
      throw new Error("That git option is not allowed.");
    }
    if (subcmd === "push" && rest.some((a) => GIT_FORCE_FLAGS.has(a) || a.startsWith("+"))) {
      throw new Error("Force-push / delete via push is not allowed.");
    }
  }
  return name;
}

// On Windows, npm/npx are .cmd files which cannot be spawned safely without a shell,
// so we run their JS entry points with the current node binary instead.
function resolveExecutable(name, command) {
  if (name === "node") return { file: process.execPath, prefix: [] };
  if (process.platform === "win32" && (name === "npm" || name === "npx")) {
    const cli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", `${name}-cli.js`);
    if (!fssync.existsSync(cli)) throw new Error(`Could not find ${name}-cli.js next to node.exe`);
    return { file: process.execPath, prefix: [cli] };
  }
  return { file: command, prefix: [] };
}

// ---------------------------------------------------------------- jobs
const MAX_JOBS = 30;

function appendOutput(job, chunk) {
  job.output += chunk.toString("utf8");
  if (job.output.length > MAX_JOB_OUTPUT) job.output = job.output.slice(-MAX_JOB_OUTPUT);
}

function killTree(job) {
  const child = job.proc;
  if (!child || child.pid === undefined || job.done) return;
  const fallback = () => {
    try { child.kill("SIGKILL"); } catch { /* already gone */ }
  };
  if (process.platform === "win32") {
    const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
    const taskkill = path.join(root, "System32", "taskkill.exe");
    try {
      const k = spawn(taskkill, ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      k.on("error", fallback);
      k.on("close", (code) => {
        if (code !== 0) fallback();
      });
    } catch {
      fallback();
    }
  } else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      fallback();
    }
  }
}

function startJob({ rootObj, command, args, cwd, timeoutSeconds }) {
  const jobs = ctx().jobs;
  const name = validateCommand(command, args);
  const { file, prefix } = resolveExecutable(name, command);
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  delete env.MCP_TOKEN; // never hand connector or tunnel secrets to child processes
  delete env.TUNNEL_TOKEN;
  if (CLOUD) env.HOME = rootObj.real; // each user's tools get a private home

  const job = {
    id: crypto.randomBytes(4).toString("hex"),
    project: rootObj.name,
    cmd: [command, ...args].join(" "),
    cwd: relFromRoot(rootObj, cwd),
    started: Date.now(),
    output: "",
    done: false,
    exitCode: null,
    signal: null,
    timedOut: false,
    waiters: [],
    proc: null,
  };

  const child = spawn(file, [...prefix, ...args], {
    cwd,
    env,
    shell: false,
    windowsHide: true,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  job.proc = child;
  child.stdout.on("data", (d) => appendOutput(job, d));
  child.stderr.on("data", (d) => appendOutput(job, d));

  const finish = (code, signal) => {
    if (job.done) return;
    job.done = true;
    job.exitCode = code;
    job.signal = signal;
    job.finished = Date.now();
    clearTimeout(timer);
    for (const w of job.waiters.splice(0)) w();
  };
  child.on("error", (err) => {
    appendOutput(job, `\n[spawn error] ${err.message}\n`);
    finish(-1, null);
  });
  child.on("close", (code, signal) => finish(code, signal));

  const timer = setTimeout(() => {
    job.timedOut = true;
    killTree(job);
  }, timeoutSeconds * 1000);

  jobs.set(job.id, job);
  if (jobs.size > MAX_JOBS) {
    for (const [id, j] of jobs) {
      if (j.done) jobs.delete(id);
      if (jobs.size <= MAX_JOBS) break;
    }
  }
  return job;
}

function waitForJob(job, seconds) {
  if (job.done) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(resolve, Math.min(seconds, MAX_WAIT_SECONDS) * 1000);
    job.waiters.push(() => {
      clearTimeout(t);
      resolve();
    });
  });
}

function describeJob(job, tailChars = MAX_RESPONSE_CHARS) {
  const secs = Math.round(((job.finished || Date.now()) - job.started) / 1000);
  let status;
  if (!job.done) status = `RUNNING (job_id: ${job.id}, ${secs}s elapsed) - call job_output to check again`;
  else if (job.timedOut) status = `KILLED after timeout (job_id: ${job.id}, ${secs}s)`;
  else if (job.signal) status = `ENDED by signal ${job.signal} (job_id: ${job.id})`;
  else status = `FINISHED with exit code ${job.exitCode} (job_id: ${job.id}, ${secs}s)`;
  let out = job.output;
  let note = "";
  if (out.length > tailChars) {
    out = out.slice(-tailChars);
    note = `(showing last ${tailChars} characters)\n`;
  }
  const loc = CLOUD ? `[cwd: ${job.cwd}]` : `[project: ${job.project}] [cwd: ${job.cwd}]`;
  return `$ ${job.cmd}\n${loc}\nstatus: ${status}\n--- output ---\n${note}${out || "(no output yet)"}`;
}

// ---------------------------------------------------------------- tools
const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });
const wrap = (fn) => async (args) => {
  try {
    return await fn(args);
  } catch (e) {
    return text(`Error: ${e.message}`, true);
  }
};

const projectParam = z
  .string()
  .optional()
  .describe(
    CLOUD
      ? "Optional workspace identifier (ignored in cloud mode; each user has a private workspace)."
      : `Optional project name/alias (configured: ${ROOTS.map((r) => r.name).join(", ")}). Default: "${DEFAULT_ROOT.name}".`
  );

async function walk(dir, depth, maxDepth, out, indent) {
  if (out.length >= 500) return;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  for (const e of entries) {
    if (out.length >= 500) {
      out.push(`${indent}... (truncated at 500 entries)`);
      return;
    }
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) {
        out.push(`${indent}${e.name}/  (skipped)`);
        continue;
      }
      out.push(`${indent}${e.name}/`);
      if (depth < maxDepth) await walk(path.join(dir, e.name), depth + 1, maxDepth, out, indent + "  ");
    } else if (e.isSymbolicLink()) {
      out.push(`${indent}${e.name}  (symlink, not followed)`);
    } else {
      const size = (await fs.stat(path.join(dir, e.name))).size;
      out.push(`${indent}${e.name}  (${size} B)`);
    }
  }
}

let tunnelState = { active: false, mode: "disabled", publicUrl: process.env.TUNNEL_DOMAIN || "" };

function buildServer() {
  const projectListStr = ROOTS.map((r) => r.name).join(", ");
  const instructions = CLOUD
    ? "You have scoped access to your private cloud workspace. All paths are relative to that workspace."
    : `You have scoped access to ${ROOTS.length} project folder(s) on the user's computer: ${projectListStr}. ` +
      `Use list_projects to view all accessible project roots. Pass the optional "project" parameter to target ` +
      `a specific project (defaults to "${DEFAULT_ROOT.name}"). All paths are relative to the selected project root. ` +
      `Use list_files/read_file/write_file/edit_file to work on code, and run_command to run allowed programs. ` +
      `Commands that take longer than a few seconds keep running as background jobs: poll them with job_output. ` +
      `Never print or request secrets.`;

  const server = new McpServer({ name: "claude-bridge-mcp", version: "1.2.0" }, { instructions });

  server.registerTool(
    "environment_info",
    {
      description: "Show accessible project folders, OS, Node version, tunnel status, and allowed commands.",
      annotations: { readOnlyHint: true },
      inputSchema: {},
    },
    wrap(async () => {
      const lines = CLOUD
        ? [`project folder: your private cloud workspace`]
        : [
            `default project: ${DEFAULT_ROOT.name}`,
            `projects (${ROOTS.length}): ${ROOTS.map((r, i) => `${r.name}${i === 0 ? " [default]" : ""} -> ${r.real}`).join("; ")}`,
          ];
      lines.push(
        `platform: ${process.platform}`,
        `node: ${process.version}`,
        `allowed commands: ${[...ALLOWED].join(", ")}`,
        `.env access: ${ALLOW_ENV_FILES ? "enabled" : "disabled"}`
      );
      if (!CLOUD) {
        lines.push(
          `tunnel: ${tunnelState.active ? `enabled (${tunnelState.mode})` : "disabled"}${tunnelState.publicUrl ? ` | domain: ${tunnelState.publicUrl}` : ""}`
        );
      }
      return text(lines.join("\n"));
    })
  );

  server.registerTool(
    "list_projects",
    {
      description: "List all project directories configured for this MCP server.",
      annotations: { readOnlyHint: true },
      inputSchema: {},
    },
    wrap(async () => {
      if (CLOUD) return text("- workspace (default): your private cloud workspace");
      return text(ROOTS.map((r, i) => `- ${r.name}${i === 0 ? " (default)" : ""}: ${r.real}`).join("\n"));
    })
  );

  server.registerTool(
    "list_files",
    {
      description: "List files and folders under a path (default: project root). node_modules, .git and similar are skipped.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        project: projectParam,
        path: z.string().optional().describe("Folder relative to the project root. Default '.'"),
        depth: z.number().int().min(1).max(6).optional().describe("How many levels to show. Default 2"),
      },
    },
    wrap(async ({ project, path: p = ".", depth = 2 }) => {
      const rootObj = resolveProjectRoot(project);
      const abs = resolveInside(rootObj, p);
      if (!(await fs.stat(abs)).isDirectory()) throw new Error("Not a folder");
      const out = [];
      await walk(abs, 1, depth, out, "");
      const header = !CLOUD && ROOTS.length > 1 ? `[project: ${rootObj.name}] ${relFromRoot(rootObj, abs)}/` : `${relFromRoot(rootObj, abs)}/`;
      return text(`${header}\n${out.join("\n") || "(empty)"}`);
    })
  );

  server.registerTool(
    "read_file",
    {
      description: "Read a UTF-8 text file. Optionally pass start_line/end_line (1-based, inclusive) for large files.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        project: projectParam,
        path: z.string().describe("File path relative to the project root"),
        start_line: z.number().int().min(1).optional(),
        end_line: z.number().int().min(1).optional(),
      },
    },
    wrap(async ({ project, path: p, start_line, end_line }) => {
      const rootObj = resolveProjectRoot(project);
      const abs = resolveInside(rootObj, p);
      assertReadable(abs);
      const st = await fs.stat(abs);
      if (!st.isFile()) throw new Error("Not a file");
      if (st.size > MAX_READ_BYTES) throw new Error(`File is ${st.size} bytes; limit is ${MAX_READ_BYTES}.`);
      let content = await fs.readFile(abs, "utf8");
      if (start_line || end_line) {
        const lines = content.split("\n");
        const s = (start_line || 1) - 1;
        const e = end_line || lines.length;
        content = `[lines ${s + 1}-${Math.min(e, lines.length)} of ${lines.length}]\n` + lines.slice(s, e).join("\n");
      }
      if (content.length > MAX_RESPONSE_CHARS * 5) {
        content = content.slice(0, MAX_RESPONSE_CHARS * 5) + "\n[truncated - use start_line/end_line to read the rest]";
      }
      return text(content);
    })
  );

  server.registerTool(
    "write_file",
    {
      description: "Create or overwrite a text file (parent folders are created). Not allowed inside .git.",
      annotations: { destructiveHint: true },
      inputSchema: {
        project: projectParam,
        path: z.string().describe("File path relative to the project root"),
        content: z.string().describe("Full file content"),
      },
    },
    wrap(async ({ project, path: p, content }) => {
      const rootObj = resolveProjectRoot(project);
      const abs = resolveInside(rootObj, p);
      assertWritable(rootObj, abs);
      if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) throw new Error("Content too large");
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content, "utf8");
      const label = CLOUD ? relFromRoot(rootObj, abs) : `[${rootObj.name}] ${relFromRoot(rootObj, abs)}`;
      return text(`Wrote ${label} (${Buffer.byteLength(content, "utf8")} bytes)`);
    })
  );

  server.registerTool(
    "edit_file",
    {
      description: "Replace text in an existing file. old_str must match exactly once unless replace_all is true.",
      annotations: { destructiveHint: true },
      inputSchema: {
        project: projectParam,
        path: z.string(),
        old_str: z.string().min(1),
        new_str: z.string(),
        replace_all: z.boolean().optional(),
      },
    },
    wrap(async ({ project, path: p, old_str, new_str, replace_all = false }) => {
      const rootObj = resolveProjectRoot(project);
      const abs = resolveInside(rootObj, p);
      assertWritable(rootObj, abs);
      const original = await fs.readFile(abs, "utf8");
      const count = original.split(old_str).length - 1;
      if (count === 0) throw new Error("old_str not found");
      if (count > 1 && !replace_all) throw new Error(`old_str occurs ${count} times; make it unique or set replace_all`);
      await fs.writeFile(abs, original.split(old_str).join(new_str), "utf8");
      const label = CLOUD ? relFromRoot(rootObj, abs) : `[${rootObj.name}] ${relFromRoot(rootObj, abs)}`;
      return text(`Edited ${label} (${count} replacement${count > 1 ? "s" : ""})`);
    })
  );

  server.registerTool(
    "delete_file",
    {
      description: "Delete a single file (not folders).",
      annotations: { destructiveHint: true },
      inputSchema: {
        project: projectParam,
        path: z.string(),
      },
    },
    wrap(async ({ project, path: p }) => {
      const rootObj = resolveProjectRoot(project);
      const abs = resolveInside(rootObj, p);
      assertWritable(rootObj, abs);
      if (!(await fs.lstat(abs)).isFile()) throw new Error("Only regular files can be deleted");
      await fs.unlink(abs);
      const label = CLOUD ? relFromRoot(rootObj, abs) : `[${rootObj.name}] ${relFromRoot(rootObj, abs)}`;
      return text(`Deleted ${label}`);
    })
  );

  server.registerTool(
    "run_command",
    {
      description:
        "Run an allow-listed program inside a project folder, e.g. command='git', args=['status']. " +
        "No shell is used, so pass each argument separately. If it does not finish within wait_seconds it keeps " +
        "running as a background job; use job_output with the returned job_id.",
      annotations: { destructiveHint: true },
      inputSchema: {
        project: projectParam,
        command: z.string().describe("Program name only, e.g. git, node, npm, python"),
        args: z.array(z.string()).optional().describe("Arguments, one per array item"),
        cwd: z.string().optional().describe("Sub-folder relative to project root. Default '.'"),
        wait_seconds: z.number().min(0).max(MAX_WAIT_SECONDS).optional().describe(`How long to wait for completion (max ${MAX_WAIT_SECONDS}). Default 20`),
        timeout_seconds: z.number().min(1).max(3600).optional().describe("Kill the process after this long. Default 900"),
      },
    },
    wrap(async ({ project, command, args = [], cwd = ".", wait_seconds = 20, timeout_seconds = 900 }) => {
      const rootObj = resolveProjectRoot(project);
      const dir = resolveInside(rootObj, cwd);
      if (!(await fs.stat(dir)).isDirectory()) throw new Error("cwd is not a folder");
      const job = startJob({ rootObj, command, args, cwd: dir, timeoutSeconds: timeout_seconds });
      await waitForJob(job, wait_seconds);
      return text(describeJob(job));
    })
  );

  server.registerTool(
    "job_output",
    {
      description: "Check a background job started by run_command. Waits up to wait_seconds for it to finish.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        job_id: z.string(),
        wait_seconds: z.number().min(0).max(MAX_WAIT_SECONDS).optional().describe("Default 10"),
        tail_chars: z.number().int().min(200).max(MAX_RESPONSE_CHARS).optional(),
      },
    },
    wrap(async ({ job_id, wait_seconds = 10, tail_chars }) => {
      const job = ctx().jobs.get(job_id);
      if (!job) throw new Error("Unknown job_id (it may have been cleaned up)");
      await waitForJob(job, wait_seconds);
      return text(describeJob(job, tail_chars));
    })
  );

  server.registerTool(
    "job_stop",
    {
      description: "Stop a running background job (kills the process tree).",
      annotations: { destructiveHint: true },
      inputSchema: { job_id: z.string() },
    },
    wrap(async ({ job_id }) => {
      const job = ctx().jobs.get(job_id);
      if (!job) throw new Error("Unknown job_id");
      killTree(job);
      await waitForJob(job, 3);
      return text(describeJob(job, 2000));
    })
  );

  return server;
}

// ---------------------------------------------------------------- http
const sha = (s) => crypto.createHash("sha256").update(s).digest();

const USER_TOKEN_RE = /^[A-Za-z0-9._~+\/=-]{32,256}$/;

function tokenCandidates(req) {
  const h = req.headers["x-bridge-token"];
  const m = /^Bearer (.+)$/i.exec(req.headers.authorization || "");
  return [typeof h === "string" ? h : null, m && m[1]].filter((v) => typeof v === "string" && v.length > 0);
}

function tokenOk(req) {
  const c = tokenCandidates(req);
  if (!CLOUD) return c.some((v) => crypto.timingSafeEqual(sha(v), sha(TOKEN)));
  const t = c[0];
  if (!t || !USER_TOKEN_RE.test(t)) return false;
  req.workspaceId = crypto.createHash("sha256").update("claude-bridge-workspace:" + t).digest("hex").slice(0, 32);
  return true;
}

function deny(req, res) {
  console.warn(`${new Date().toISOString()} DENIED ${req.method} ${req.path}`);
  res.status(401).set("WWW-Authenticate", "Bearer").json({ error: "unauthorized" });
}

function auth(req, res, next) {
  if (tokenOk(req)) return next();
  deny(req, res);
}

const OPEN_METHODS = new Set(["initialize", "notifications/initialized", "tools/list", "ping"]);
function isDiscoveryOnly(body) {
  const msgs = Array.isArray(body) ? body : [body];
  return msgs.length > 0 && msgs.every((m) => m && typeof m === "object" && OPEN_METHODS.has(m.method));
}
function authOrDiscovery(req, res, next) {
  if (tokenOk(req)) return next();
  if (CLOUD && isDiscoveryOnly(req.body)) return next();
  deny(req, res);
}

const workspaces = new Map();
const MAX_WORKSPACES = 500;
function contextFor(req) {
  if (!CLOUD || !req.workspaceId) return { root: BASE_ROOT, jobs: sharedJobs };
  let jobsMap = workspaces.get(req.workspaceId);
  if (!jobsMap) {
    if (workspaces.size >= MAX_WORKSPACES) throw new Error("too many active workspaces");
    jobsMap = new Map();
    workspaces.set(req.workspaceId, jobsMap);
  }
  const dir = path.join(BASE_ROOT, "u_" + req.workspaceId);
  fssync.mkdirSync(dir, { recursive: true });
  return { root: fssync.realpathSync(dir), jobs: jobsMap };
}

const app = express();
app.disable("x-powered-by");

// Liveness probe for hosting platforms. Public on purpose and reveals nothing.
app.get("/health", (req, res) => res.json({ status: "ok" }));

app.post("/mcp", express.json({ limit: "5mb" }), authOrDiscovery, (req, res) => {
  let c;
  try {
    c = contextFor(req);
  } catch (e) {
    console.error("workspace error:", e.message);
    return res.status(503).json({ jsonrpc: "2.0", error: { code: -32603, message: "Server busy" }, id: null });
  }
  als.run(c, () => handleMcp(req, res));
});

async function handleMcp(req, res) {
  const msg = req.body || {};
  console.log(`${new Date().toISOString()} ${msg.method || "?"} ${msg.params?.name || ""}`);
  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error("request error:", e);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
    }
  }
}

const methodNotAllowed = (req, res) =>
  res.status(405).set("Allow", "POST").json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed (stateless server: use POST /mcp)" },
    id: null,
  });
app.get("/mcp", auth, methodNotAllowed);
app.delete("/mcp", auth, methodNotAllowed);

let tunnelHandle = null;
let shuttingDown = false;

const httpServer = app.listen(PORT, HOST, () => {
  console.log(`claude-bridge-mcp listening on http://${HOST}:${PORT}/mcp`);
  if (CLOUD) {
    console.log(`mode            : cloud (per-user workspaces at ${BASE_ROOT})`);
  } else {
    console.log(`projects (${ROOTS.length}):`);
    for (let i = 0; i < ROOTS.length; i++) {
      console.log(`  - ${ROOTS[i].name}${i === 0 ? " (default)" : ""} : ${ROOTS[i].real}`);
    }
  }
  console.log(`allowed commands: ${[...ALLOWED].join(", ")}`);

  if (!CLOUD) {
    tunnelHandle = startTunnel({ here, port: PORT, env: process.env });
    tunnelState = tunnelHandle;
    console.log("Press Ctrl+C to stop both the local server and Cloudflare tunnel.");
  }
});

httpServer.on("error", (err) => {
  fatal(`Could not listen on ${HOST}:${PORT}: ${err.message}`);
});

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[shutdown] Received ${signal} - stopping Cloudflare tunnel and local server...`);

  const forceExit = setTimeout(() => {
    console.warn("[shutdown] Forced exit after timeout.");
    process.exit(0);
  }, 5000);
  forceExit.unref?.();

  for (const job of sharedJobs.values()) {
    if (!job.done) killTree(job);
  }
  for (const jobMap of workspaces.values()) {
    for (const job of jobMap.values()) {
      if (!job.done) killTree(job);
    }
  }

  const closeHttp = new Promise((resolve) => {
    httpServer.close(() => {
      console.log("[shutdown] Local HTTP server stopped.");
      resolve();
    });
    httpServer.closeAllConnections?.();
  });

  const stopTunnel = tunnelHandle ? tunnelHandle.stop() : Promise.resolve();
  await Promise.allSettled([closeHttp, stopTunnel]);
  clearTimeout(forceExit);
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
