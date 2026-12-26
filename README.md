# Claude Bridge MCP

A **cross-platform**, self-hosted [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server that gives Claude (or any MCP-compatible AI agent) safe, scoped file and command access across **one or more project directories** — with built-in **Cloudflare Tunnel** lifecycle management, automatic per-device token generation, and **MCPize** cloud deployment support.

---

## Two Ways to Run It

| | Way 1: Self-Hosted (Your Device) | Way 2: Cloud (MCPize) |
|---|---|---|
| Runs on | Windows, Linux, Debian/Ubuntu, Kali / NetHunter, Alpine, Termux (Android), macOS | Containerized cloud workspace |
| Guide | This README + [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md) | **[docs/MCPIZE.md](docs/MCPIZE.md)** |
| Access | Multiple local project folders via `PROJECT_DIRS` | Isolated per-user cloud workspace |
| Domain / Tunnel | Bring your own Cloudflare domain & tunnel token | Managed by MCPize |

---

## Key Features

- **Cross-platform auto-detection:** Supports **Windows**, **Debian/Ubuntu/Mint**, **Kali Linux**, **Kali NetHunter** (root & non-root), **Alpine Linux**, **Termux (Android, root & non-root)**, **Stryker / unknown terminals**, and **macOS**.
- **Bring your own domain & tunnel:** Configure your own `TUNNEL_DOMAIN`, `TUNNEL_TOKEN`, `PROJECT_DIRS`, and secrets in `.env` (or interactively during setup).
- **Toggle tunnel easily:** Set `TUNNEL_RUN=yes` to start localhost + Cloudflare Tunnel together with `npm start`, or `TUNNEL_RUN=no` for localhost only. Pressing `Ctrl+C` cleanly stops both.
- **Smart `cloudflared` setup & updater:**
  - Automatically detects `cloudflared` across `PATH`, standard OS directories, Termux `$PREFIX/bin`, and `./bin/`.
  - If missing, lets you choose between **automatic installation** or **entering a custom path**.
  - If installed, checks the **latest GitHub release** (via redirect, avoiding API rate limits) and asks **yes / no** to update if outdated.
- **Automatic per-device `MCP_TOKEN`:** Generates a unique 64-character hex bearer token on every new device, prints it **once** in the terminal for connecting your AI agent, and backs it up to `MCP_TOKEN_BACKUP.txt` (git-ignored).
- **Multi-project directory access:** Expose multiple folders simultaneously using `PROJECT_DIRS` with optional aliases and target any project with the `project` tool parameter.

---

## Quick Setup (Single Command)

### Windows (PowerShell)

```powershell
git clone https://github.com/mashunterbd/claude-bridge-mcp.git "$env:USERPROFILE\claude-bridge-mcp"; powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\claude-bridge-mcp\setup.ps1" -TargetDir "$env:USERPROFILE\claude-bridge-mcp"
```

### Linux / Debian / Kali / Kali NetHunter / Alpine / Termux / Stryker / macOS

```sh
git clone https://github.com/mashunterbd/claude-bridge-mcp.git "$HOME/claude-bridge-mcp" && sh "$HOME/claude-bridge-mcp/setup.sh" --target "$HOME/claude-bridge-mcp"
```

> `setup.sh` uses pure POSIX `sh` (no Bash-only syntax), so it works on Alpine `ash`, Termux, Kali NetHunter, Debian/Ubuntu, Stryker, and unknown terminals (root & non-root). When `git` or `node` is missing, it attempts to install them using the detected package manager (`pkg`, `apk`, `apt-get`, `apt`, `dnf`, `pacman`, or `brew`).

### What the Interactive Setup Does

1. Detects your OS, architecture, terminal environment, privilege mode (root/non-root), and package manager.
2. Creates `.env` from `.env.example` and prompts for your **own** `PROJECT_DIRS`, `TUNNEL_RUN`, `TUNNEL_DOMAIN`, and `TUNNEL_TOKEN`.
3. Auto-generates a unique `MCP_TOKEN` for this device, prints it once in the terminal, and saves it to `MCP_TOKEN_BACKUP.txt`.
4. Checks for `cloudflared` (auto-install or custom path if missing; checks latest release and prompts `yes`/`no` to update if outdated).
5. Installs dependencies (`npm ci` / `npm install`) and optionally launches `npm start`.

---

## Configuration (`.env`)

Copy [`.env.example`](.env.example) to `.env` (or let `npm run setup` do it):

| Variable | Description | Example |
|---|---|---|
| `MCP_TOKEN` | Bearer secret (`>= 32` chars). Auto-generated per device and backed up to `MCP_TOKEN_BACKUP.txt`. | *(auto-generated)* |
| `PORT` | Local port bound on `127.0.0.1`. | `8484` |
| `PROJECT_DIRS` | Semicolon-separated list of project folders (optional `alias=path`). First entry is default. | `main=C:\Projects\Main;api=C:\Projects\Api` |
| `PROJECT_DIR` | Legacy single-folder fallback (used if `PROJECT_DIRS` is empty). | `/path/to/project` |
| `TUNNEL_RUN` | `yes` = start localhost + Cloudflare Tunnel together; `no` = localhost only. | `no` |
| `TUNNEL_DOMAIN` | Your public HTTPS MCP endpoint configured in Cloudflare Tunnel. | `https://origin.example.com/mcp` |
| `TUNNEL_TOKEN` | Your Cloudflare Tunnel token from Zero Trust. | *(your token)* |
| `TUNNEL_CONFIG_DIR` | Folder for optional local Cloudflare files (`cert.pem`, `<tunnel-id>.json`, `config.yml`). | `./config/cloudflare` |
| `TUNNEL_MODE` | `token` (default; dashboard ingress) or `config` (local `config.yml` template in `config/cloudflare/`). | `token` |
| `CLOUDFLARED_PATH` | Optional explicit path to `cloudflared` (auto-detected if blank). | `./bin/cloudflared` |
| `ALLOWED_COMMANDS` | Comma-separated allow-list of bare executable names permitted in `run_command`. | `git,node,npm,npx,python,python3,pip,pip3` |
| `ALLOW_ENV_FILES` | Set to `1` to allow reading/writing `.env*` files inside project directories (not recommended). | `0` |

---

## Multi-Device Setup on One Root Domain

If you want to connect **multiple devices** (for example, a Windows PC, an Android phone running Termux, and a Kali NetHunter device) under the **same root domain** (`example.com`), create a **separate Cloudflare Tunnel** and **unique subdomain** for each device:

| Device | `TUNNEL_DOMAIN` | `MCP_TOKEN` |
|---|---|---|
| Windows PC | `https://pc.example.com/mcp` | Auto-generated on PC |
| Termux / Phone | `https://phone.example.com/mcp` | Auto-generated on Phone |
| Kali NetHunter | `https://kali.example.com/mcp` | Auto-generated on Kali |

> **Why not share one tunnel token & hostname across multiple active devices?** Cloudflare Tunnel treats identical tunnel tokens on the same hostname as load-balanced replicas, routing requests to a random device. Separate subdomains guarantee deterministic routing to the exact device you choose.

---

## Commands

| Command | Description |
|---|---|
| `npm run setup` | Interactive cross-platform setup, `cloudflared` check/update, and token generator |
| `npm run setup -- --check-only` | Inspect detected OS/environment and `cloudflared` version status |
| `npm run setup -- --new-token` | Generate a new `MCP_TOKEN` and update `MCP_TOKEN_BACKUP.txt` |
| `npm start` | Start local MCP server (`127.0.0.1:PORT`) + Cloudflare Tunnel if `TUNNEL_RUN=yes` (`Ctrl+C` stops both) |
| `npm run use -- "<folder>"` | Quick-switch project directory (legacy helper) |
| `npm run verify` | Verify the running local server |
| `npm run check-url -- <url>` | Verify your public HTTPS MCP endpoint |
| `npm test` | Run the automated self-test suite |

---

## Available MCP Tools

| Tool | Description |
|---|---|
| `environment_info` | Shows configured project folders, OS, Node version, tunnel status/domain, and allowed commands |
| `list_projects` | Lists all configured project directories and indicates the default root |
| `list_files` | Lists files and folders (`project` optional; skips `node_modules`, `.git`, etc.) |
| `read_file` | Reads a UTF-8 text file with optional `start_line`/`end_line` (`project` optional) |
| `write_file` | Creates or overwrites a text file (`project` optional) |
| `edit_file` | Performs exact-match string replacement (`project` optional) |
| `delete_file` | Deletes a single regular file (`project` optional) |
| `run_command` | Runs an allow-listed program without a shell, with background job support (`project` optional) |
| `job_output` / `job_stop` | Poll or stop a running background job |

---

## Security Model

Read **[docs/SECURITY.md](docs/SECURITY.md)** before connecting sensitive workspaces.

- Strict per-project `realpath` isolation blocks `..` traversal, out-of-root absolute paths, and symlink/junction escapes.
- `.git/` writes are always blocked; `.env*` access is blocked unless `ALLOW_ENV_FILES=1`.
- Commands run without a shell (`shell: false`) from an explicit allow-list; dangerous `git` flags (`-c`, `-C`, `config` writes, force-push) are rejected.
- Neither `MCP_TOKEN` nor `TUNNEL_TOKEN` is inherited by child processes spawned by `run_command`.
- `.env`, `MCP_TOKEN_BACKUP.txt`, `.device-initialized`, `bin/`, and `config/cloudflare/*.{json,pem}` + `config.yml` are all git-ignored.

## Documentation

- [Cloudflare Tunnel Setup](docs/CLOUDFLARE.md)
- [Cloud Deployment (MCPize)](docs/MCPIZE.md)
- [Security Guide](docs/SECURITY.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Session Handoff Template](templates/HANDOFF.md)

## License

MIT
