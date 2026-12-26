// Cloudflare Tunnel lifecycle manager for claude-bridge-mcp.
// Starts cloudflared automatically when TUNNEL_RUN=yes (default: disabled if unset/no)
// and stops it cleanly when the MCP server receives Ctrl+C (SIGINT) or SIGTERM.

import fssync from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const TRUE_VALUES = new Set(["yes", "y", "true", "on", "1"]);
const FALSE_VALUES = new Set(["no", "n", "false", "off", "0", ""]);

export function isTunnelEnabled(raw) {
  const value = String(raw ?? "").trim().toLowerCase();
  if (TRUE_VALUES.has(value)) return true;
  if (FALSE_VALUES.has(value)) return false;
  console.warn(`[tunnel] Unrecognized TUNNEL_RUN value "${raw}". Use "yes" or "no". Treating as "no".`);
  return false;
}

export function extractDomainHost(rawDomain) {
  const value = String(rawDomain ?? "").trim();
  if (!value) return "";
  try {
    const withProto = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    return new URL(withProto).hostname;
  } catch {
    return value.split("/")[0];
  }
}

export function findCloudflared(explicitPath, here = process.cwd()) {
  const custom = String(explicitPath ?? "").trim();
  if (custom) {
    if (fssync.existsSync(custom)) return custom;
    console.warn(`[tunnel] CLOUDFLARED_PATH does not exist: ${custom}. Falling back to auto-detection.`);
  }

  const exeName = process.platform === "win32" ? "cloudflared.exe" : "cloudflared";
  const localBin = path.join(here, "bin", exeName);
  if (fssync.existsSync(localBin)) return localBin;

  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || "";
    const userProfile = process.env.USERPROFILE || "";
    const candidates = [
      "C:\\Program Files (x86)\\cloudflared\\cloudflared.exe",
      "C:\\Program Files\\cloudflared\\cloudflared.exe",
      "C:\\cloudflared\\cloudflared.exe",
      localAppData ? path.join(localAppData, "Microsoft", "WinGet", "Links", "cloudflared.exe") : "",
      userProfile ? path.join(userProfile, "cloudflared.exe") : "",
      userProfile ? path.join(userProfile, ".local", "bin", "cloudflared.exe") : "",
    ].filter(Boolean);

    for (const candidate of candidates) {
      if (fssync.existsSync(candidate)) return candidate;
    }
    return "cloudflared.exe";
  }

  // POSIX: Termux, Linux (Debian/Ubuntu/Kali/NetHunter/Alpine), macOS, non-root local bin
  const prefix = process.env.PREFIX || "";
  const home = process.env.HOME || "";
  const candidates = [
    prefix ? path.join(prefix, "bin", "cloudflared") : "",
    "/data/data/com.termux/files/usr/bin/cloudflared",
    home ? path.join(home, ".local", "bin", "cloudflared") : "",
    "/usr/local/bin/cloudflared",
    "/usr/bin/cloudflared",
    "/opt/homebrew/bin/cloudflared",
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fssync.existsSync(candidate)) return candidate;
  }
  return "cloudflared";
}

function redact(text, secret) {
  if (!secret || !text) return text;
  return text.split(secret).join("[REDACTED]");
}

function killProcessTree(proc) {
  return new Promise((resolve) => {
    if (!proc || proc.pid === undefined || proc.exitCode !== null || proc.killed) {
      resolve();
      return;
    }
    let settled = false;
    const done = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    const timer = setTimeout(done, 3000);
    proc.once("close", () => {
      clearTimeout(timer);
      done();
    });

    if (process.platform === "win32") {
      const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
      const taskkill = path.join(root, "System32", "taskkill.exe");
      try {
        const killer = spawn(taskkill, ["/pid", String(proc.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
        killer.on("error", () => {
          try { proc.kill("SIGTERM"); } catch { /* ignore */ }
        });
      } catch {
        try { proc.kill("SIGTERM"); } catch { /* ignore */ }
      }
    } else {
      try {
        proc.kill("SIGTERM");
      } catch {
        done();
      }
    }
  });
}

function shouldPrintTunnelLine(line) {
  return (
    line.includes("Registered tunnel connection") ||
    line.includes("Starting tunnel") ||
    line.includes("Updated to new configuration") ||
    line.includes("ERR ") ||
    line.includes("FTL ") ||
    line.includes("failed") ||
    line.includes("Unable to") ||
    line.includes("error")
  );
}

export function startTunnel({ here, port, env = process.env }) {
  const enabled = isTunnelEnabled(env.TUNNEL_RUN);
  const publicUrl = String(env.TUNNEL_DOMAIN || "").trim();
  const host = extractDomainHost(publicUrl);

  if (!enabled) {
    console.log(`[tunnel] disabled (TUNNEL_RUN=${env.TUNNEL_RUN || "no"}) - running localhost only`);
    return {
      active: false,
      mode: "disabled",
      publicUrl,
      stop: async () => {},
    };
  }

  const configDir = path.resolve(here, String(env.TUNNEL_CONFIG_DIR || "./config/cloudflare").trim());
  const configFile = path.join(configDir, "config.yml");
  const certFile = path.join(configDir, "cert.pem");
  const token = String(env.TUNNEL_TOKEN || "").trim();
  const requestedMode = String(env.TUNNEL_MODE || "token").trim().toLowerCase();
  const cloudflared = findCloudflared(env.CLOUDFLARED_PATH, here);

  let mode = requestedMode;
  if (mode === "token" && !token) {
    if (fssync.existsSync(configFile)) {
      console.log("[tunnel] TUNNEL_TOKEN is empty; switching to config.yml mode.");
      mode = "config";
    } else {
      console.error(`[tunnel error] TUNNEL_RUN=yes, but neither TUNNEL_TOKEN nor ${configFile} was found.`);
      return { active: false, mode: "error", publicUrl, stop: async () => {} };
    }
  }

  if (mode === "config" && !fssync.existsSync(configFile)) {
    console.error(`[tunnel error] TUNNEL_MODE=config, but config file not found: ${configFile}`);
    return { active: false, mode: "error", publicUrl, stop: async () => {} };
  }

  if (mode !== "token" && mode !== "config") {
    console.error(`[tunnel error] Unknown TUNNEL_MODE "${requestedMode}". Use "token" or "config".`);
    return { active: false, mode: "error", publicUrl, stop: async () => {} };
  }

  const args =
    mode === "token"
      ? ["tunnel", "--no-autoupdate", "run", "--token", token]
      : ["tunnel", "--no-autoupdate", "--config", configFile, "run"];

  const childEnv = { ...env };
  delete childEnv.MCP_TOKEN;
  delete childEnv.TUNNEL_TOKEN;

  console.log(`[tunnel] starting Cloudflare tunnel (mode: ${mode})`);
  console.log(`[tunnel] binary : ${cloudflared}`);
  console.log(`[tunnel] config : ${configDir}${fssync.existsSync(certFile) ? " (cert.pem found)" : ""}`);
  if (publicUrl) {
    console.log(`[tunnel] domain : ${publicUrl} -> http://127.0.0.1:${port}`);
  } else if (host) {
    console.log(`[tunnel] domain : https://${host} -> http://127.0.0.1:${port}`);
  }

  let stopping = false;
  let connected = false;

  const child = spawn(cloudflared, args, {
    cwd: here,
    env: childEnv,
    shell: false,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const handleChunk = (chunk) => {
    const safe = redact(chunk.toString("utf8"), token);
    for (const rawLine of safe.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (!connected && line.includes("Registered tunnel connection")) {
        connected = true;
        console.log(`[tunnel] connected!${publicUrl ? ` Public endpoint: ${publicUrl}` : ""}`);
      } else if (shouldPrintTunnelLine(line)) {
        console.log(`[tunnel] ${line}`);
      }
    }
  };

  child.stdout.on("data", handleChunk);
  child.stderr.on("data", handleChunk);

  child.on("error", (err) => {
    if (!stopping) {
      console.error(`[tunnel error] Failed to start "${cloudflared}": ${err.message}`);
    }
  });

  child.on("close", (code, signal) => {
    if (stopping) {
      console.log("[tunnel] stopped cleanly.");
    } else {
      console.warn(`[tunnel] exited unexpectedly (code=${code}, signal=${signal || "none"}). Localhost server is still running.`);
    }
  });

  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await killProcessTree(child);
  };

  return {
    active: true,
    mode,
    publicUrl,
    isConnected: () => connected,
    stop,
  };
}
