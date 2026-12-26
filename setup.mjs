#!/usr/bin/env node
// Cross-platform interactive setup manager for claude-bridge-mcp (public version).
// Users configure their own project folders, Cloudflare domain, and tunnel token.
// Works on Windows, Linux (Debian/Ubuntu/Kali/Kali NetHunter), Alpine, macOS,
// Termux (Android), Stryker, and unknown terminals (both root and non-root).
//
// Usage:
//   node setup.mjs [options]
//   npm run setup -- [options]

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENV_FILE = path.join(HERE, ".env");
const ENV_EXAMPLE = path.join(HERE, ".env.example");
const DEVICE_MARKER = path.join(HERE, ".device-initialized");
const TOKEN_BACKUP_FILE = path.join(HERE, "MCP_TOKEN_BACKUP.txt");
const LOCAL_BIN_DIR = path.join(HERE, "bin");
const GITHUB_RELEASES_API = "https://api.github.com/repos/cloudflare/cloudflared/releases/latest";

// ---------------------------------------------------------------- args
function parseArgs(argv) {
  const opts = {
    projectDirs: "",
    tunnelRun: "",
    tunnelDomain: "",
    tunnelToken: "",
    newToken: false,
    keepToken: false,
    installCloudflared: false,
    autoUpdateCloudflared: false,
    skipCloudflaredCheck: false,
    skipNpm: false,
    test: false,
    noStart: false,
    nonInteractive: false,
    checkOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--project-dirs" && argv[i + 1]) opts.projectDirs = argv[++i];
    else if (a === "--tunnel-run" && argv[i + 1]) opts.tunnelRun = argv[++i];
    else if (a === "--tunnel-domain" && argv[i + 1]) opts.tunnelDomain = argv[++i];
    else if (a === "--tunnel-token" && argv[i + 1]) opts.tunnelToken = argv[++i];
    else if (a === "--new-token") opts.newToken = true;
    else if (a === "--keep-token") opts.keepToken = true;
    else if (a === "--install-cloudflared") opts.installCloudflared = true;
    else if (a === "--auto-update-cloudflared") opts.autoUpdateCloudflared = true;
    else if (a === "--skip-cloudflared-check") opts.skipCloudflaredCheck = true;
    else if (a === "--skip-npm") opts.skipNpm = true;
    else if (a === "--test") opts.test = true;
    else if (a === "--no-start") opts.noStart = true;
    else if (a === "--non-interactive") opts.nonInteractive = true;
    else if (a === "--check-only") opts.checkOnly = true;
  }
  return opts;
}

// ---------------------------------------------------------------- prompt helper
function createPrompter(nonInteractive) {
  const canPrompt = !nonInteractive && process.stdin.isTTY && process.stdout.isTTY;
  if (!canPrompt) {
    return {
      interactive: false,
      ask: async () => "",
      close: () => {},
    };
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return {
    interactive: true,
    ask: (question) => new Promise((resolve) => rl.question(question, (ans) => resolve(ans.trim()))),
    close: () => rl.close(),
  };
}

function isYes(ans) {
  return /^(y|yes|true|1)$/i.test(String(ans || "").trim());
}

// ---------------------------------------------------------------- shell helpers
function hasCommand(cmd) {
  const check =
    process.platform === "win32"
      ? spawnSync("where", [cmd], { stdio: "ignore", windowsHide: true })
      : spawnSync("sh", ["-c", `command -v "${cmd}" >/dev/null 2>&1`], { stdio: "ignore" });
  return check.status === 0;
}

function runInherit(cmd, args = [], opts = {}) {
  return spawnSync(cmd, args, {
    cwd: opts.cwd || HERE,
    stdio: "inherit",
    shell: opts.shell ?? false,
    windowsHide: false,
    env: opts.env || process.env,
  });
}

function readTextSafe(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------- environment detection
export function detectEnvironment() {
  const platform = process.platform;
  const rawArch = process.arch;
  const archMap = { x64: "amd64", arm64: "arm64", arm: "arm", ia32: "386" };
  const cfArch = archMap[rawArch] || rawArch;

  const prefix = process.env.PREFIX || "";
  const termuxVersion = process.env.TERMUX_VERSION || "";
  const termProgram = process.env.TERM_PROGRAM || "";
  const term = process.env.TERM || "";
  const isTermux =
    Boolean(termuxVersion) ||
    prefix.includes("com.termux") ||
    platform === "android" ||
    fs.existsSync("/data/data/com.termux/files/usr/bin/pkg");

  const osRelease = readTextSafe("/etc/os-release").toLowerCase();
  const isAlpine = fs.existsSync("/etc/alpine-release") || osRelease.includes("id=alpine") || osRelease.includes("alpine linux");
  const isKali = osRelease.includes("id=kali") || osRelease.includes("kali gnu/linux");
  const isAndroidHost =
    isTermux || fs.existsSync("/system/build.prop") || fs.existsSync("/system/bin/app_process") || os.release().toLowerCase().includes("android");
  const isNetHunter =
    isKali && (isAndroidHost || os.release().toLowerCase().includes("nethunter") || Boolean(process.env.NETHUNTER));
  const isDebianLike =
    isKali ||
    osRelease.includes("id=debian") ||
    osRelease.includes("id=ubuntu") ||
    osRelease.includes("id_like=debian") ||
    osRelease.includes('id_like="debian');

  const terminalRaw = `${termProgram} ${term} ${process.env.TERMINAL_EMULATOR || ""}`.toLowerCase();
  let terminal = "standard";
  if (isTermux) terminal = "Termux";
  else if (terminalRaw.includes("stryker")) terminal = "Stryker";
  else if (isNetHunter) terminal = "Kali NetHunter";
  else if (isAlpine) terminal = "Alpine";
  else if (platform === "linux" && !osRelease) terminal = "unknown";

  const isRoot = platform === "win32" ? false : typeof process.getuid === "function" ? process.getuid() === 0 : false;
  const hasSudo = platform !== "win32" && !isRoot && !isTermux && hasCommand("sudo");

  let pkgManager = "none";
  if (platform === "win32") {
    const winGetFallback = process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, "Microsoft", "WindowsApps", "winget.exe")
      : "";
    if (hasCommand("winget") || (winGetFallback && fs.existsSync(winGetFallback))) pkgManager = "winget";
    else if (hasCommand("choco")) pkgManager = "choco";
    else if (hasCommand("scoop")) pkgManager = "scoop";
  } else if (isTermux && hasCommand("pkg")) {
    pkgManager = "pkg";
  } else if (isAlpine && hasCommand("apk")) {
    pkgManager = "apk";
  } else if (platform === "darwin" && hasCommand("brew")) {
    pkgManager = "brew";
  } else if (hasCommand("apt-get")) {
    pkgManager = "apt-get";
  } else if (hasCommand("apt")) {
    pkgManager = "apt";
  } else if (hasCommand("dnf")) {
    pkgManager = "dnf";
  } else if (hasCommand("pacman")) {
    pkgManager = "pacman";
  } else if (hasCommand("brew")) {
    pkgManager = "brew";
  }

  let label = `${platform} (${rawArch})`;
  if (platform === "win32") label = `Windows (${rawArch})`;
  else if (isTermux) label = `Termux / Android (${rawArch}, ${isRoot ? "root" : "non-root"})`;
  else if (isNetHunter) label = `Kali NetHunter (${rawArch}, ${isRoot ? "root" : "non-root"})`;
  else if (isKali) label = `Kali Linux (${rawArch}, ${isRoot ? "root" : "non-root"})`;
  else if (isAlpine) label = `Alpine Linux (${rawArch}, ${isRoot ? "root" : "non-root"})`;
  else if (isDebianLike) label = `Debian/Ubuntu Linux (${rawArch}, ${isRoot ? "root" : "non-root"})`;
  else if (platform === "darwin") label = `macOS (${rawArch})`;
  else if (platform === "linux") label = `Linux (${rawArch}, ${isRoot ? "root" : "non-root"})`;

  return {
    platform,
    arch: rawArch,
    cfArch,
    isTermux,
    isKali,
    isNetHunter,
    isAlpine,
    isDebianLike,
    isAndroidHost,
    isRoot,
    hasSudo,
    pkgManager,
    terminal,
    label,
    prefix,
    exeName: platform === "win32" ? "cloudflared.exe" : "cloudflared",
  };
}

// ---------------------------------------------------------------- .env helpers
function readEnvMap(file) {
  const map = new Map();
  if (!fs.existsSync(file)) return map;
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
    map.set(key, val);
  }
  return map;
}

function setEnvValue(file, key, value) {
  let content = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`^${escaped}=.*$`, "m");
  if (regex.test(content)) {
    content = content.replace(regex, () => `${key}=${value}`);
  } else {
    const eol = content.includes("\r\n") ? "\r\n" : "\n";
    content = content.replace(/\s*$/, "") + `${eol}${key}=${value}${eol}`;
  }
  fs.writeFileSync(file, content, { encoding: "utf8" });
}

// ---------------------------------------------------------------- cloudflared helpers
function candidateCloudflaredPaths(envInfo, envMap) {
  const list = [];
  const configured = (envMap.get("CLOUDFLARED_PATH") || "").trim();
  if (configured) list.push(path.resolve(HERE, configured));

  list.push(path.join(LOCAL_BIN_DIR, envInfo.exeName));

  if (envInfo.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || "";
    const userProfile = process.env.USERPROFILE || "";
    list.push(
      "C:\\Program Files (x86)\\cloudflared\\cloudflared.exe",
      "C:\\Program Files\\cloudflared\\cloudflared.exe",
      "C:\\cloudflared\\cloudflared.exe",
      localAppData ? path.join(localAppData, "Microsoft", "WinGet", "Links", "cloudflared.exe") : "",
      userProfile ? path.join(userProfile, "cloudflared.exe") : "",
      userProfile ? path.join(userProfile, ".local", "bin", "cloudflared.exe") : ""
    );
  } else {
    const home = process.env.HOME || "";
    list.push(
      envInfo.prefix ? path.join(envInfo.prefix, "bin", "cloudflared") : "",
      "/data/data/com.termux/files/usr/bin/cloudflared",
      home ? path.join(home, ".local", "bin", "cloudflared") : "",
      "/usr/local/bin/cloudflared",
      "/usr/bin/cloudflared",
      "/opt/homebrew/bin/cloudflared"
    );
  }
  list.push(envInfo.exeName);
  return [...new Set(list.filter(Boolean))];
}

function getCloudflaredVersion(binaryPath) {
  try {
    const res = spawnSync(binaryPath, ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      timeout: 6000,
    });
    if (res.status !== 0 && !res.stdout && !res.stderr) return null;
    const out = `${res.stdout || ""} ${res.stderr || ""}`.trim();
    const m = /(\d{4}\.\d+\.\d+|\d+\.\d+\.\d+)/.exec(out);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function detectCloudflared(envInfo, envMap) {
  for (const candidate of candidateCloudflaredPaths(envInfo, envMap)) {
    const isBare = candidate === envInfo.exeName;
    if (!isBare && !fs.existsSync(candidate)) continue;
    const version = getCloudflaredVersion(candidate);
    if (version) {
      let resolved = candidate;
      if (isBare) {
        const locate =
          envInfo.platform === "win32"
            ? spawnSync("where", [candidate], { encoding: "utf8", windowsHide: true })
            : spawnSync("sh", ["-c", `command -v "${candidate}"`], { encoding: "utf8" });
        const firstLine = (locate.stdout || "").split(/\r?\n/).find((l) => l.trim());
        if (firstLine) resolved = firstLine.trim();
      }
      return { path: resolved, version };
    }
  }
  return null;
}

export function compareVersions(a, b) {
  const pa = String(a || "").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

async function fetchLatestCloudflaredVersion() {
  // Primary: HTTP redirect check on github.com (no API rate limit)
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch("https://github.com/cloudflare/cloudflared/releases/latest", {
      redirect: "manual",
      signal: ctrl.signal,
      headers: { "User-Agent": "claude-bridge-mcp-setup" },
    });
    clearTimeout(timer);
    const loc = res.headers.get("location") || "";
    const m = /\/tag\/v?(\d+\.\d+\.\d+)/i.exec(loc);
    if (m) return m[1];
  } catch {
    // Fall back to GitHub REST API below
  }

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch(GITHUB_RELEASES_API, {
      signal: ctrl.signal,
      headers: { Accept: "application/vnd.github+json", "User-Agent": "claude-bridge-mcp-setup" },
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    const tag = String(data.tag_name || "").replace(/^v/i, "").trim();
    return /^\d+\.\d+\.\d+/.test(tag) ? tag : null;
  } catch {
    return null;
  }
}

function getReleaseAssetName(envInfo) {
  if (envInfo.platform === "win32") {
    return envInfo.cfArch === "386" ? "cloudflared-windows-386.exe" : "cloudflared-windows-amd64.exe";
  }
  if (envInfo.platform === "darwin") {
    return envInfo.cfArch === "arm64" ? "cloudflared-darwin-arm64.tgz" : "cloudflared-darwin-amd64.tgz";
  }
  if (envInfo.cfArch === "arm64") return "cloudflared-linux-arm64";
  if (envInfo.cfArch === "arm") return "cloudflared-linux-arm";
  if (envInfo.cfArch === "386") return "cloudflared-linux-386";
  return "cloudflared-linux-amd64";
}

async function downloadBinaryToLocalBin(envInfo, destPath = null) {
  const asset = getReleaseAssetName(envInfo);
  if (asset.endsWith(".tgz")) {
    throw new Error("macOS archive auto-download not supported directly; install via Homebrew: brew install cloudflared");
  }
  const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/${asset}`;
  const target = destPath || path.join(LOCAL_BIN_DIR, envInfo.exeName);
  await fsp.mkdir(path.dirname(target), { recursive: true });
  console.log(`[cloudflared] Downloading ${asset} -> ${target}`);

  const res = await fetch(url, { headers: { "User-Agent": "claude-bridge-mcp-setup" } });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}): ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fsp.writeFile(target, buf);
  if (envInfo.platform !== "win32") {
    await fsp.chmod(target, 0o755);
  }
  const ver = getCloudflaredVersion(target);
  if (!ver) {
    throw new Error(
      `Downloaded binary could not execute on this device (${envInfo.label}). ` +
        `If using Alpine/musl or Termux, install via your package manager or provide a custom path.`
    );
  }
  return { path: target, version: ver };
}

function tryPkgInstallOrUpdate(envInfo, isUpdate) {
  const prefixCmd = envInfo.isRoot || !envInfo.hasSudo ? [] : ["sudo"];
  const runPkg = (cmd, args) => {
    const full = [...prefixCmd, cmd, ...args];
    console.log(`[cloudflared] Running: ${full.join(" ")}`);
    return runInherit(full[0], full.slice(1)).status === 0;
  };

  if (envInfo.platform === "win32") {
    if (envInfo.pkgManager === "winget") {
      const action = isUpdate ? "upgrade" : "install";
      const wingetFallback = process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, "Microsoft", "WindowsApps", "winget.exe")
        : "";
      const wingetBin = hasCommand("winget") ? "winget" : wingetFallback || "winget";
      return (
        runInherit(wingetBin, [
          action,
          "--id",
          "Cloudflare.cloudflared",
          "-e",
          "--accept-source-agreements",
          "--accept-package-agreements",
        ]).status === 0
      );
    }
    if (envInfo.pkgManager === "choco") {
      return runInherit("choco", [isUpdate ? "upgrade" : "install", "cloudflared", "-y"]).status === 0;
    }
    if (envInfo.pkgManager === "scoop") {
      return runInherit("scoop", [isUpdate ? "update" : "install", "cloudflared"]).status === 0;
    }
    return false;
  }

  if (envInfo.isTermux && envInfo.pkgManager === "pkg") {
    return runInherit("pkg", [isUpdate ? "upgrade" : "install", "-y", "cloudflared"]).status === 0;
  }

  if (envInfo.isAlpine && envInfo.pkgManager === "apk" && (envInfo.isRoot || envInfo.hasSudo)) {
    return runPkg("apk", [isUpdate ? "upgrade" : "add", "cloudflared"]);
  }

  if (envInfo.platform === "darwin" && envInfo.pkgManager === "brew") {
    return runInherit("brew", [isUpdate ? "upgrade" : "install", "cloudflared"]).status === 0;
  }

  if ((envInfo.pkgManager === "apt-get" || envInfo.pkgManager === "apt") && (envInfo.isRoot || envInfo.hasSudo)) {
    return runPkg(envInfo.pkgManager, ["install", "-y", "cloudflared"]);
  }

  return false;
}

async function installCloudflared(envInfo, envMap) {
  const pkgOk = tryPkgInstallOrUpdate(envInfo, false);
  if (pkgOk) {
    const found = detectCloudflared(envInfo, envMap);
    if (found) return found;
  }
  console.log("[cloudflared] Package manager install unavailable or failed — downloading official binary into ./bin/ ...");
  const installed = await downloadBinaryToLocalBin(envInfo);
  setEnvValue(ENV_FILE, "CLOUDFLARED_PATH", installed.path);
  return installed;
}

async function updateCloudflared(envInfo, current, envMap) {
  if (current.path.startsWith(LOCAL_BIN_DIR)) {
    return await downloadBinaryToLocalBin(envInfo, current.path);
  }
  const pkgOk = tryPkgInstallOrUpdate(envInfo, true);
  if (pkgOk) {
    const after = detectCloudflared(envInfo, envMap);
    if (after) return after;
  }
  console.log("[cloudflared] Trying 'cloudflared update'...");
  const selfUp = runInherit(current.path, ["update"]);
  if (selfUp.status === 0) {
    const after = detectCloudflared(envInfo, envMap);
    if (after) return after;
  }
  console.log("[cloudflared] Falling back to downloading latest official binary into ./bin/ ...");
  const updated = await downloadBinaryToLocalBin(envInfo);
  setEnvValue(ENV_FILE, "CLOUDFLARED_PATH", updated.path);
  return updated;
}

function resolveUserCloudflaredPath(inputPath, envInfo) {
  let cleaned = String(inputPath || "").trim();
  if ((cleaned.startsWith('"') && cleaned.endsWith('"')) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned) return null;
  if (cleaned.startsWith("~")) {
    cleaned = path.join(os.homedir(), cleaned.slice(1));
  }
  const abs = path.resolve(cleaned);
  if (!fs.existsSync(abs)) return { error: `Path does not exist: ${abs}` };
  const st = fs.statSync(abs);
  const candidate = st.isDirectory() ? path.join(abs, envInfo.exeName) : abs;
  if (!fs.existsSync(candidate)) {
    return { error: `Could not find ${envInfo.exeName} inside: ${abs}` };
  }
  const version = getCloudflaredVersion(candidate);
  if (!version) {
    return { error: `Found file, but it failed to run '--version': ${candidate}` };
  }
  return { path: candidate, version };
}

async function handleCloudflared(envInfo, envMap, opts, prompter) {
  console.log("\n==> Checking cloudflared");
  let current = detectCloudflared(envInfo, envMap);

  if (!current) {
    console.log(`[warn] cloudflared was not found on this system (${envInfo.label}).`);
    if (prompter.interactive) {
      console.log("  [1] Auto-install cloudflared for this system");
      console.log("  [2] Enter the folder/executable path where cloudflared is located");
      console.log("  [3] Skip for now (run localhost only with TUNNEL_RUN=no)");
      const choice = await prompter.ask("Choose an option (1/2/3) [1]: ");
      const pick = choice || "1";
      if (pick === "1") {
        current = await installCloudflared(envInfo, envMap);
        console.log(`[ok] Installed cloudflared ${current.version} at ${current.path}`);
      } else if (pick === "2") {
        while (!current) {
          const userPath = await prompter.ask("Enter path to cloudflared folder or binary (blank to skip): ");
          if (!userPath) {
            console.log("[warn] Skipped cloudflared. Setting TUNNEL_RUN=no in .env.");
            setEnvValue(ENV_FILE, "TUNNEL_RUN", "no");
            return null;
          }
          const res = resolveUserCloudflaredPath(userPath, envInfo);
          if (res?.error) console.log(`[error] ${res.error}`);
          else if (res) {
            current = res;
            setEnvValue(ENV_FILE, "CLOUDFLARED_PATH", current.path);
            console.log(`[ok] Saved CLOUDFLARED_PATH=${current.path} (version ${current.version})`);
          }
        }
      } else {
        console.log("[warn] Skipped cloudflared. Setting TUNNEL_RUN=no in .env.");
        setEnvValue(ENV_FILE, "TUNNEL_RUN", "no");
        return null;
      }
    } else if (opts.installCloudflared) {
      current = await installCloudflared(envInfo, envMap);
      console.log(`[ok] Installed cloudflared ${current.version} at ${current.path}`);
    } else {
      console.log("[warn] Non-interactive mode: pass --install-cloudflared or set CLOUDFLARED_PATH in .env.");
      return null;
    }
  } else {
    console.log(`[ok] cloudflared found: ${current.path} (version ${current.version})`);
  }

  const latest = await fetchLatestCloudflaredVersion();
  if (!latest) {
    console.log("[info] Could not check latest cloudflared release (offline or rate-limited).");
    return current;
  }

  if (compareVersions(current.version, latest) >= 0) {
    console.log(`[ok] cloudflared is up to date (installed: ${current.version}, latest: ${latest}).`);
    return current;
  }

  console.log(`[warn] cloudflared is outdated!`);
  console.log(`       Installed version : ${current.version}`);
  console.log(`       Latest version    : ${latest}`);

  let shouldUpdate = opts.autoUpdateCloudflared;
  if (!shouldUpdate && prompter.interactive) {
    const ans = await prompter.ask(`Do you want to update cloudflared to ${latest} now? (yes/no) [no]: `);
    shouldUpdate = isYes(ans);
  }

  if (shouldUpdate) {
    try {
      const updated = await updateCloudflared(envInfo, current, envMap);
      console.log(`[ok] cloudflared updated to ${updated.version} (${updated.path}).`);
      return updated;
    } catch (e) {
      console.log(`[warn] Update failed: ${e.message}. Continuing with version ${current.version}.`);
    }
  } else {
    console.log("[info] Keeping current cloudflared version.");
  }
  return current;
}

// ---------------------------------------------------------------- MCP_TOKEN provisioning
function writeTokenBackup({ token, envInfo, envMap }) {
  const domain = envMap.get("TUNNEL_DOMAIN") || "https://origin.example.com/mcp";
  const port = envMap.get("PORT") || "8484";
  const content = [
    "# MCP Server Access Token Backup (KEEP SECRET — DO NOT COMMIT)",
    `Generated : ${new Date().toISOString()}`,
    `Device    : ${os.hostname()}`,
    `System    : ${envInfo.label}`,
    `Local URL : http://127.0.0.1:${port}/mcp`,
    `Public URL: ${domain}`,
    `MCP_TOKEN : ${token}`,
    "",
    "# Use this Bearer token when connecting your AI agent / MCP client:",
    `Authorization: Bearer ${token}`,
    "",
  ].join("\n");
  fs.writeFileSync(TOKEN_BACKUP_FILE, content, { encoding: "utf8", mode: 0o600 });
}

function handleDeviceToken(envInfo, envMap, opts) {
  const existingToken = (envMap.get("MCP_TOKEN") || "").trim();
  const isNewDevice = !fs.existsSync(DEVICE_MARKER);
  const needsNewToken =
    opts.newToken || existingToken.length < 32 || (isNewDevice && !opts.keepToken);

  if (needsNewToken) {
    const newToken = crypto.randomBytes(32).toString("hex");
    setEnvValue(ENV_FILE, "MCP_TOKEN", newToken);
    envMap.set("MCP_TOKEN", newToken);
    writeTokenBackup({ token: newToken, envInfo, envMap });
    fs.writeFileSync(
      DEVICE_MARKER,
      JSON.stringify(
        {
          initializedAt: new Date().toISOString(),
          hostname: os.hostname(),
          platform: envInfo.label,
        },
        null,
        2
      ) + "\n",
      { encoding: "utf8", mode: 0o600 }
    );

    console.log("\n======================================================================");
    console.log("  NEW DEVICE MCP_TOKEN GENERATED");
    console.log("  Use this token when configuring your AI agent / MCP connector:");
    console.log("");
    console.log(`  MCP_TOKEN = ${newToken}`);
    console.log("");
    console.log(`  Saved for future reference in: ${TOKEN_BACKUP_FILE}`);
    console.log("  (Also stored in .env — both files are git-ignored.)");
    console.log("======================================================================\n");
    return newToken;
  }

  if (!fs.existsSync(TOKEN_BACKUP_FILE)) {
    writeTokenBackup({ token: existingToken, envInfo, envMap });
  }
  console.log(`[ok] Existing device MCP_TOKEN kept (backup: ${TOKEN_BACKUP_FILE}).`);
  return existingToken;
}

// ---------------------------------------------------------------- main
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const envInfo = detectEnvironment();
  const prompter = createPrompter(opts.nonInteractive || opts.checkOnly);

  try {
    console.log("=== Claude Bridge MCP — Cross-Platform Setup ===");
    console.log(`System   : ${envInfo.label}`);
    console.log(`Terminal : ${envInfo.terminal}`);
    console.log(`Pkg Mgr  : ${envInfo.pkgManager}`);
    console.log(`Node.js  : ${process.version}`);
    console.log(`Folder   : ${HERE}`);

    if (!fs.existsSync(ENV_FILE)) {
      if (fs.existsSync(ENV_EXAMPLE)) {
        fs.copyFileSync(ENV_EXAMPLE, ENV_FILE);
        console.log("[info] Created .env from .env.example");
      } else {
        throw new Error("Neither .env nor .env.example was found.");
      }
    }

    const envMap = readEnvMap(ENV_FILE);

    if (opts.checkOnly) {
      const cf = detectCloudflared(envInfo, envMap);
      const latest = await fetchLatestCloudflaredVersion();
      console.log(`cloudflared : ${cf ? `${cf.path} (${cf.version})` : "NOT FOUND"}`);
      console.log(`latest      : ${latest || "unknown"}`);
      if (cf && latest) {
        console.log(`status      : ${compareVersions(cf.version, latest) < 0 ? "OUTDATED" : "UP TO DATE"}`);
      }
      return;
    }

    // Apply CLI overrides
    if (opts.projectDirs) {
      setEnvValue(ENV_FILE, "PROJECT_DIRS", opts.projectDirs);
      envMap.set("PROJECT_DIRS", opts.projectDirs);
      console.log("[ok] Updated PROJECT_DIRS in .env");
    }
    if (opts.tunnelRun) {
      setEnvValue(ENV_FILE, "TUNNEL_RUN", opts.tunnelRun);
      envMap.set("TUNNEL_RUN", opts.tunnelRun);
      console.log(`[ok] Updated TUNNEL_RUN=${opts.tunnelRun} in .env`);
    }
    if (opts.tunnelDomain) {
      setEnvValue(ENV_FILE, "TUNNEL_DOMAIN", opts.tunnelDomain);
      envMap.set("TUNNEL_DOMAIN", opts.tunnelDomain);
      console.log(`[ok] Updated TUNNEL_DOMAIN=${opts.tunnelDomain} in .env`);
    }
    if (opts.tunnelToken) {
      setEnvValue(ENV_FILE, "TUNNEL_TOKEN", opts.tunnelToken);
      envMap.set("TUNNEL_TOKEN", opts.tunnelToken);
      console.log("[ok] Updated TUNNEL_TOKEN in .env");
    }

    // Interactive first-time prompts for public users (bring your own folders / domain / tunnel)
    if (prompter.interactive) {
      const curProj = (envMap.get("PROJECT_DIRS") || envMap.get("PROJECT_DIR") || "").trim();
      if (!curProj) {
        console.log("\n==> Project Directories");
        console.log("Enter one or more folders separated by ';' (optional alias: main=/path/to/project)");
        const ans = await prompter.ask("PROJECT_DIRS: ");
        if (ans) {
          setEnvValue(ENV_FILE, "PROJECT_DIRS", ans);
          envMap.set("PROJECT_DIRS", ans);
        }
      }

      const curTunnelRun = (envMap.get("TUNNEL_RUN") || "").trim().toLowerCase();
      if (!opts.tunnelRun && (!curTunnelRun || (curTunnelRun === "no" && !envMap.get("TUNNEL_TOKEN")))) {
        console.log("\n==> Cloudflare Tunnel Configuration");
        const enableAns = await prompter.ask("Enable automatic Cloudflare Tunnel with 'npm start'? (yes/no) [no]: ");
        const runVal = isYes(enableAns) ? "yes" : "no";
        setEnvValue(ENV_FILE, "TUNNEL_RUN", runVal);
        envMap.set("TUNNEL_RUN", runVal);
      }

      if ((envMap.get("TUNNEL_RUN") || "").trim().toLowerCase() === "yes") {
        if (!envMap.get("TUNNEL_DOMAIN")) {
          const domainAns = await prompter.ask("Public MCP domain URL (e.g. https://origin.example.com/mcp): ");
          if (domainAns) {
            setEnvValue(ENV_FILE, "TUNNEL_DOMAIN", domainAns);
            envMap.set("TUNNEL_DOMAIN", domainAns);
          }
        }
        if (!envMap.get("TUNNEL_TOKEN")) {
          const tokAns = await prompter.ask("Cloudflare Tunnel token (leave blank to use config/cloudflare/config.yml): ");
          if (tokAns) {
            setEnvValue(ENV_FILE, "TUNNEL_TOKEN", tokAns);
            envMap.set("TUNNEL_TOKEN", tokAns);
          }
        }
      }
    }

    // Generate/keep unique device MCP_TOKEN
    handleDeviceToken(envInfo, envMap, opts);

    // Check / install / update cloudflared (only required when tunnel enabled, or always offer check)
    if (!opts.skipCloudflaredCheck) {
      await handleCloudflared(envInfo, envMap, opts, prompter);
    }

    // Validate PROJECT_DIRS on this machine
    const rawProj = (envMap.get("PROJECT_DIRS") || envMap.get("PROJECT_DIR") || "").trim();
    if (!rawProj) {
      console.log("[warn] PROJECT_DIRS is empty. Set PROJECT_DIRS in .env before running 'npm start'.");
    } else {
      for (const seg of rawProj.split(";")) {
        let p = seg.trim();
        if (!p) continue;
        const m = /^[a-zA-Z0-9._-]+=(.+)$/.exec(p);
        if (m) p = m[1].trim();
        if (!fs.existsSync(p)) {
          console.log(`[warn] Project folder does not exist on this device: ${p}`);
          console.log("       Update PROJECT_DIRS in .env or rerun with --project-dirs 'alias=/path/to/project'");
        }
      }
    }

    // Install npm dependencies
    if (!opts.skipNpm) {
      console.log("\n==> Installing npm dependencies");
      const npmCmd = envInfo.platform === "win32" ? "npm.cmd" : "npm";
      const npmArgs = fs.existsSync(path.join(HERE, "package-lock.json")) ? ["ci"] : ["install"];
      const res = runInherit(npmCmd, npmArgs, { shell: envInfo.platform === "win32" });
      if (res.status !== 0) throw new Error("npm install failed.");
      console.log("[ok] Dependencies installed.");
    }

    if (opts.test) {
      console.log("\n==> Running automated tests (npm test)");
      const npmCmd = envInfo.platform === "win32" ? "npm.cmd" : "npm";
      const res = runInherit(npmCmd, ["test"], { shell: envInfo.platform === "win32" });
      if (res.status !== 0) throw new Error("npm test failed.");
      console.log("[ok] All tests passed.");
    }

    if (opts.noStart) {
      console.log("\n[ok] Setup complete (--no-start specified). Start anytime with: npm start");
      return;
    }

    console.log("\n==> Starting MCP server (and Cloudflare tunnel if TUNNEL_RUN=yes)");
    console.log("Press Ctrl+C to stop both the local server and Cloudflare tunnel.\n");
    const npmCmd = envInfo.platform === "win32" ? "npm.cmd" : "npm";
    runInherit(npmCmd, ["start"], { shell: envInfo.platform === "win32" });
  } finally {
    prompter.close();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(`[setup error] ${err.message}`);
    process.exit(1);
  });
}
