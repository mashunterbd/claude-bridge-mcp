# Run Claude Bridge on MCPize (cloud)

This is the **second way** to run Claude Bridge. Instead of your own computer, the server runs in the cloud on [MCPize](https://mcpize.com). You do not need a tunnel, a domain or an open PC.

> **Read this first.** In the cloud the agent works inside a **temporary workspace in the cloud**, not on your computer. It cannot see your local files. The workspace is wiped when the container restarts, so anything the agent should keep must be pushed to Git.

## Which way should I use?

| | Local (Cloudflare Tunnel) | Cloud (MCPize) |
|---|---|---|
| Where the agent works | A folder on **your PC** | A temporary **cloud** folder |
| Needs your PC on | Yes | No |
| Needs a domain / tunnel | Yes | No |
| Files survive restarts | Yes (they are on your PC) | **No**, push to Git |
| Best for | Editing your real local project | Working on a Git repo from anywhere |

## What you need

- Node.js 18 or newer
- An [MCPize](https://mcpize.com) account
- This repository on your computer

## One-time setup

### 1. Install the MCPize CLI and log in

```powershell
npm install -g mcpize
mcpize login
mcpize whoami
```

`mcpize login` opens your browser. `whoami` should show your email.

### 2. Create your secret token

```powershell
npm run cloud:token
```

This writes a random token into a local file called `.cloud-token` (it is ignored by Git). Keep it private. Never paste it into a chat.

### 3. Link the project and store the token as a secret

```powershell
mcpize link
mcpize secrets set MCP_TOKEN
```

Paste the token when asked. The server refuses to start without `MCP_TOKEN`, and it must be at least 32 characters.

### 4. Deploy

```powershell
mcpize deploy
```

It takes about 3 minutes. At the end you should see `Discovered 9 tools`. Your server address (the gateway) is shown, for example `https://your-server.mcpize.run`.

### 5. Connect it to Claude

1. In Claude open **Settings, Connectors, Add custom connector**.
2. Paste `https://<your-slug>.mcpize.run/mcp` and add it.
3. Sign in with MCPize when asked.
4. When MCPize asks for the **BRIDGE_TOKEN** connection credential, paste the **same token** you stored as `MCP_TOKEN`. MCPize sends it to the server in the `X-Bridge-Token` header.

### 6. Try it

Open a new chat, switch the connector on and say:

> Run `environment_info`, then clone my repo into the workspace and run `git status`.

## How the security works

- The container is **private**. Its direct cloud address returns `403`. Only the MCPize gateway can reach it.
- The MCPize gateway requires a sign-in.
- On top of that, the server checks your token. The handshake and the tool **list** are open (names only, no data) so MCPize can discover the tools. Every tool **call** (reading, writing, deleting, running commands) needs the token.
- The server never passes `MCP_TOKEN` to the commands it runs.

If the token is missing or wrong, tool calls fail with `401 unauthorized`. That is the safe default.

## Working with Git in the cloud workspace

The workspace starts empty. Ask the agent to clone a repository into it:

```text
git clone https://github.com/YOUR_USERNAME/YOUR_REPO.git
```

Public repositories work directly. Private repositories need credentials, and you should think carefully before putting any credential into a cloud workspace. Prefer a **fine-grained token limited to one repository**, and revoke it afterwards. Always push your work before the session ends.

## Update or change things

| Task | Command |
|---|---|
| Deploy a new version | `mcpize deploy` |
| See status | `mcpize status` |
| Read logs | `mcpize logs` |
| Roll back | `mcpize rollback` |
| Rotate the token | `npm run cloud:token`, then `mcpize secrets set MCP_TOKEN`, then `mcpize deploy` |
| Take it offline | Unpublish it in the MCPize dashboard, or `mcpize delete` |

After rotating, update the **BRIDGE_TOKEN** credential in the connector too.

## Troubleshooting

| Problem | What to do |
|---|---|
| `Discovered 0 tools` after deploy | Check `mcpize logs`. Make sure `MCP_TOKEN` is set and has 32+ characters, then deploy again. |
| Tools are listed but every call returns `401` | The connector is not sending the token. Re-enter **BRIDGE_TOKEN** and make sure it equals `MCP_TOKEN` exactly. |
| `Server not found` from the gateway | The server is unpublished. Publish it again in the MCPize dashboard. |
| Container exits at start | `mcpize logs` shows `MCP_TOKEN must be set`. Set the secret and redeploy. |
| `mcpize` is not found on Windows | Use `npx mcpize ...` or reopen the terminal after the global install. |

## Safety

- Treat the cloud workspace as **public-facing infrastructure**. Never put real passwords or personal data in it.
- Do not list the server as a public paid product. It can run commands, so keep access limited to you.
- Remove the connector and unpublish the server when you are not using it.
