// Small helpers shared by the setup scripts. No dependencies.
import fs from "node:fs";
import path from "node:path";

/** Set KEY=VALUE in an env file text. Replaces an existing line or appends a new one. */
export function setEnvValue(text, key, value) {
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, "m");
  if (re.test(text)) return text.replace(re, () => line);
  return text.replace(/\s*$/, "\n") + line + "\n";
}

/** Read KEY=VALUE pairs from an env file. Returns {} if the file does not exist. */
export function readEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function isOutside(rel) {
  return rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel);
}

/**
 * Check that a project folder is safe to expose:
 *  - it exists and is a folder
 *  - the server folder is NOT inside it (otherwise the agent could edit the server and read .env)
 *  - it is NOT inside the server folder
 * Returns the absolute path, or throws an Error with a friendly message.
 */
export function validateProjectDir(input, serverDir) {
  if (!input) throw new Error("No project folder given.");
  const project = path.resolve(input);
  if (!fs.existsSync(project) || !fs.statSync(project).isDirectory()) {
    throw new Error(`Folder not found: ${project}`);
  }
  if (!isOutside(path.relative(project, serverDir))) {
    throw new Error(
      `The server folder (${serverDir}) is inside that project folder.\n` +
        "Keep the server OUTSIDE the project, for example C:\\Tools\\claude-bridge-mcp."
    );
  }
  if (!isOutside(path.relative(serverDir, project))) {
    throw new Error("The project folder must not be inside the server folder. Pick a separate folder.");
  }
  return project;
}
