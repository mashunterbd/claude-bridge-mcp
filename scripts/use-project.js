// Point the server at a different project folder.
//
//   npm run use -- "C:\Projects\another-app"
//
// Only PROJECT_DIR in .env is changed. Your token, tunnel and Claude connector stay exactly as they are.
// Restart the server afterwards (Ctrl+C, then `npm start`).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readEnv, setEnvValue, validateProjectDir } from "./env-file.js";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envPath = path.join(serverDir, ".env");

const fail = (m) => {
  console.error(`\n  [error] ${m}\n`);
  process.exit(1);
};

if (!fs.existsSync(envPath)) fail("No .env found. Run `npm run setup` first.");

const arg = process.argv[2];
if (!arg) {
  const current = readEnv(envPath).PROJECT_DIR || "(not set)";
  console.log(`\n  Current project folder: ${current}`);
  console.log('  To change it:  npm run use -- "C:\\path\\to\\project"\n');
  process.exit(0);
}

let project;
try {
  project = validateProjectDir(arg.replace(/^"|"$/g, ""), serverDir);
} catch (e) {
  fail(e.message);
}

const before = readEnv(envPath).PROJECT_DIR;
fs.writeFileSync(envPath, setEnvValue(fs.readFileSync(envPath, "utf8"), "PROJECT_DIR", project), { mode: 0o600 });

console.log(`\n  Project folder changed`);
console.log(`    from: ${before || "(not set)"}`);
console.log(`    to:   ${project}`);
console.log("\n  Restart the server to apply it: press Ctrl+C in the server terminal, then run `npm start`.\n");
