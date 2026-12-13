# Claude Bridge MCP

Give Claude (or any MCP-compatible agent) safe, scoped access to a project folder on **your own computer**, straight from the browser.

Claude can read and edit your code, run `git`, `node`, `npm` and `python`, and push to GitHub. It can only reach **one folder that you choose**, and every request must carry your secret token.

You set it up **once**. After that, connecting a new project takes a single command.

## Two ways to run it

| | Way 1: Local (your PC) | Way 2: Cloud (MCPize) |
|---|---|---|
| Agent works in | A folder on your computer | A temporary cloud workspace |
| Guide | This README, then [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md) | **[docs/MCPIZE.md](docs/MCPIZE.md)** |
| Needs your PC on | Yes | No |
| Needs a domain or tunnel | Yes | No |

The rest of this README describes **Way 1**. For the cloud route, jump straight to [docs/MCPIZE.md](docs/MCPIZE.md).

---

## How it works

```
Claude (browser)
   |
   v
Cloudflare  (HTTPS, login, secret token)
   |
   v
Cloudflare Tunnel  ---- outbound only, no open ports on your PC
   |
   v
This server  (127.0.0.1:8484, only your PC can reach it directly)
   |
   v
Your project folder  (the only place the agent can read or write)
```

## What you need

| Requirement | Why |
|---|---|
| Windows PC (macOS/Linux also work) | Runs the server |
| [Node.js](https://nodejs.org) 18 or newer (LTS) | Runs the server |
| [Git](https://git-scm.com) | Lets the agent commit and push |
| A free [Cloudflare](https://dash.cloudflare.com) account with a domain | Gives the server a safe public address |
| A Claude account that can add custom connectors | Talks to the server |

---

## One-time setup

### 1. Get the server

Put the server in a tools folder that is **outside** any project (the setup script will refuse otherwise, see [Security](docs/SECURITY.md)):

```powershell
git clone https://github.com/YOUR_USERNAME/claude-bridge-mcp.git C:\Tools\claude-bridge-mcp
cd C:\Tools\claude-bridge-mcp
```

### 2. Run the setup wizard

```powershell
npm run setup
```

It checks Node and Git, installs dependencies, creates a private `.env` file with a **random secret token**, and asks which project folder the agent may use. You can also pass the folder directly:

```powershell
npm run setup -- "C:\Projects\my-app"
```

### 3. Start the server and check it

```powershell
npm start
```

Leave that window open. In a **second** terminal:

```powershell
npm run verify
```

You should see `PASS` on every line.

### 4. Publish it with Cloudflare

Follow **[docs/CLOUDFLARE.md](docs/CLOUDFLARE.md)**. It covers creating the tunnel, the public address, and the access protection. When it is done, test your address:

```powershell
npm run check-url -- https://origin.yourdomain.com/mcp
```

### 5. Add it to Claude

In Claude go to **Settings, Connectors, Add custom connector** and paste your MCP address. Full details are in [docs/CLOUDFLARE.md](docs/CLOUDFLARE.md#step-5-add-the-connector-to-claude).

### 6. Try it

Open a new chat, switch the connector on, and say:

> Run the `environment_info` tool, then run `git status`.

If Claude answers and your server terminal prints `tools/call` lines, everything works.

---

## Connect any other project (the 10-second part)

The tunnel, token and Claude connector never change. You only change the folder:

```powershell
cd C:\Tools\claude-bridge-mcp
npm run use -- "C:\Projects\another-app"
```

Then restart the server (`Ctrl+C`, then `npm start`). Start a new Claude chat and the agent now works inside `another-app`.

To see which folder is active right now:

```powershell
npm run use
```

---

## Starting an agent session

Paste something like this at the start of a new chat:

> You are connected to my project through the Claude Bridge connector. Start by running `environment_info` and `git status`, then read `HANDOFF.md` if it exists. Work in small steps, tell me what you plan to change before you change it, and commit with clear messages.

For long projects, or when you switch between accounts or agents, keep a `HANDOFF.md` file in the project root. A ready-made template is in [templates/HANDOFF.md](templates/HANDOFF.md). Ask the agent to update it at the end of each session so the next agent can continue seamlessly.

---

## Commands

| Command | What it does |
|---|---|
| `npm run setup` | One-time wizard: installs, creates `.env`, picks your project |
| `npm start` | Starts the server |
| `npm run use -- "<folder>"` | Switches the project folder |
| `npm run verify` | Tests the local server end to end |
| `npm run check-url -- <url>` | Tests your public Cloudflare address |
| `npm test` | Runs the built-in self tests |

## Tools the agent gets

| Tool | What it does |
|---|---|
| `environment_info` | Shows OS, Node version and allowed commands |
| `list_files` | Shows the folder tree |
| `read_file` | Reads a text file |
| `write_file` | Creates or overwrites a file |
| `edit_file` | Exact find-and-replace in a file |
| `delete_file` | Deletes one file |
| `run_command` | Runs an allowed program (`git`, `node`, `npm`, `npx`, `python`, `pip`) |
| `job_output` / `job_stop` | Follows or stops a long-running command |

## Keeping it running

- **Tunnel:** installing `cloudflared` as a Windows service makes it start with your PC (covered in the Cloudflare guide).
- **Server:** double-click `start-server.cmd`, or have Windows start it at login:

  ```powershell
  schtasks /Create /TN "ClaudeBridgeMCP" /SC ONLOGON /TR "\"C:\Tools\claude-bridge-mcp\start-server.cmd\"" /RL LIMITED
  ```

  Output is written to `server.log`. To remove it: `schtasks /Delete /TN "ClaudeBridgeMCP" /F`.

## Safety first

This tool lets an AI run commands on your computer. Please read **[docs/SECURITY.md](docs/SECURITY.md)** before you connect anything important. The short version:

- Never put passwords, API keys or personal files inside the project folder.
- Never paste your `MCP_TOKEN` or Cloudflare tunnel token into a chat or commit it to Git.
- Keep the server folder outside the project folder.
- Stop the server when you are not using it.

## Something not working?

See **[docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)**.

## License

MIT
