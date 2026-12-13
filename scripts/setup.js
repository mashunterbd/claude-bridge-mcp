// One-time setup wizard for Claude Bridge MCP.
//
//   npm run setup                       -> asks which project folder to expose
//   npm run setup -- "C:\Projects\app"  -> no questions asked
//
// What it does:
//   1. checks Node.js and Git
//   2. installs dependencies (npm install) if needed
//   3. creates .env with a fresh random secret token and your project folder
// The token is written to .env only. It is never printed.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setEnvValue, validateProjectDir } from "./env-file.js";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envPath = path.join(serverDir, ".env");
const examplePath = path.join(serverDir, ".env.example");
const isWin = process.platform === "win32";

const ok = (m) => console.log(`  [ok]   ${m}`);
const warn = (m) => console.log(`  [warn] ${m}`);
const fail = (m) => {
  console.error(`\n  [error] ${m}\n`);
  process.exit(1);
};

console.log("\nClaude Bridge MCP - setup\n");

// 1. Tools ---------------------------------------------------------------
const major = Number(process.versions.node.split(".")[0]);
if (major < 18) fail(`Node.js 18 or newer is required (you have ${process.version}). Get it at https://nodejs.org`);
ok(`Node.js ${process.version}`);

const git = spawnSync("git", ["--version"], { encoding: "utf8", shell: isWin });
if (git.status === 0) ok(git.stdout.trim());
else warn("Git was not found. The agent will not be able to commit or push. Install it from https://git-scm.com");

// 2. Dependencies --------------------------------------------------------
if (!fs.existsSync(path.join(serverDir, "node_modules", "@modelcontextprotocol"))) {
  console.log("\n  Installing dependencies (this takes about a minute)...\n");
  const r = spawnSync("npm", ["install", "--no-audit", "--no-fund"], { cwd: serverDir, stdio: "inherit", shell: isWin });
  if (r.status !== 0) fail("npm install failed. Scroll up to see why, fix it, then run `npm run setup` again.");
}
ok("Dependencies installed");

// 3. .env ----------------------------------------------------------------
if (fs.existsSync(envPath)) {
  ok(".env already exists - leaving it untouched.");
  console.log("\n  To point the server at a different project, run:  npm run use -- \"C:\\path\\to\\project\"\n");
  process.exit(0);
}

let projectArg = process.argv[2];
if (!projectArg) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log("\n  Which folder should the agent be allowed to work in?");
  console.log("  (This is the ONLY folder it can touch. Example: C:\\Projects\\my-app)\n");
  projectArg = (await rl.question("  Project folder: ")).trim().replace(/^"|"$/g, "");
  rl.close();
}

let project;
try {
  project = validateProjectDir(projectArg, serverDir);
} catch (e) {
  fail(e.message);
}

const token = crypto.randomBytes(32).toString("hex");
let text = fs.existsSync(examplePath) ? fs.readFileSync(examplePath, "utf8") : "";
text = setEnvValue(text, "MCP_TOKEN", token);
text = setEnvValue(text, "PROJECT_DIR", project);
fs.writeFileSync(envPath, text, { mode: 0o600 });

ok(`.env created (secret token of ${token.length} characters, not shown)`);
ok(`Project folder: ${project}`);

console.log(`
  Next steps
  ----------
  1. Start the server:       npm start
  2. Check it works:         npm run verify      (in a second terminal)
  3. Publish it with Cloudflare Tunnel and add it to Claude:
                             see docs/CLOUDFLARE.md

  Your secret token lives in:  ${envPath}
  Open that file in Notepad when Cloudflare asks for the token. Never paste it into a chat.
`);
