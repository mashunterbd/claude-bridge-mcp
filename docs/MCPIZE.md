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
| Whose token | Your one `MCP_TOKEN` | **Every user brings their own** `BRIDGE_TOKEN` |
| Best for | Editing your real local project | Working on a Git repo from anywhere |

## How tokens work in the cloud (per-user mode)

The cloud version uses MCPize's `credentials_mode: per_user`. This means:

- There is **no shared secret** in the server. The publisher does not set `MCP_TOKEN` on MCPize.
- **Every user brings their own token**, called `BRIDGE_TOKEN`. MCPize asks for it when the user connects, stores it against that user's account and sends it to the server in the `X-Bridge-Token` header.
- The token must be **32 to 256 characters** (letters, digits and `. _ ~ + / = -`). Generate one with `npm run cloud:token`.
- The server turns the token into a **private workspace**: a hash of it names the user's own folder, so two users with different tokens get different folders, files and job lists.
- Use the **same token every time**. A different token opens a different, empty workspace. Your files are not lost, but you can no longer reach them from the new token.

## What you need

- Node.js 18 or newer
- An [MCPize](https://mcpize.com) account
- This repository on your computer (only the publisher needs it)

## For the publisher: deploy once

### 1. Install the MCPize CLI and log in

```powershell
npm install -g mcpize
mcpize login
mcpize whoami
```

`mcpize login` opens your browser. `whoami` should show your email.

### 2. Link and deploy

```powershell
mcpize link
mcpize deploy
```

It takes about 3 minutes. At the end you should see `Discovered 9 tools`. Your server address (the gateway) is shown, for example `https://your-server.mcpize.run`.

You do **not** set any secret. If an older version of this server used a publisher secret, delete it, then deploy again:

```powershell
mcpize secrets list
mcpize secrets delete MCP_TOKEN
mcpize deploy
```

> MCPize writes runtime secrets into the container at deploy time, whatever the credentials mode is. A secret you deleted from the dashboard stays live until you deploy again.

## For every user (including the publisher)

### 1. Create your own token

```powershell
npm run cloud:token
```

This writes a random token into a local file called `.cloud-token` (ignored by Git). Keep it private. Never paste it into a chat. You can also use any password manager to make a random string of 32 or more characters.

### 2. Connect it to Claude

1. In Claude open **Settings, Connectors, Add custom connector**.
2. Paste `https://<your-slug>.mcpize.run/mcp` and add it.
3. Sign in with MCPize when asked.
4. When MCPize asks for **BRIDGE_TOKEN**, paste **your own token**. You can also add or change it on the server page in the MCPize dashboard.

### 3. Try it

Open a new chat, switch the connector on and say:

> Run `environment_info`, then clone my repo into the workspace and run `git status`.

## How the security works

- The container is **private**. Its direct cloud address returns `403`. Only the MCPize gateway can reach it.
- The MCPize gateway requires a sign-in, and in per-user mode it asks each user for `BRIDGE_TOKEN` before any tool runs.
- The server checks that a well-formed token is present. The handshake and the tool **list** are open (names only, no data) so MCPize can discover the tools. Every tool **call** (reading, writing, deleting, running commands) needs a token, otherwise it returns `401 unauthorized`.
- The server **cannot check a token against a stored list**. It uses the token as the key of the user's workspace. Anyone who has a user's token can open that user's workspace, so treat the token like a password.
- The token is never stored, logged or passed to the commands the agent runs. Those commands get a private home folder.

### Important limits of the isolation

Users are separated by **folder**, not by a sandbox. All users share one container and one operating-system account, and the agent can run `node`, `python` and `npm`. Code run by one user could, in principle, read another user's folder if it knows where to look. Do not rely on this for mutually distrusting strangers.

Because of that:

- Do **not** list this server as a public marketplace product for strangers unless you accept that risk.
- Keep it for yourself, your team or people you trust, for example by leaving it unlisted or private in the MCPize dashboard.
- Never put real passwords or personal data into the workspace.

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
| Change your own token | Create a new one with `npm run cloud:token`, then update **BRIDGE_TOKEN** in the connector or the MCPize dashboard. You will get a new, empty workspace. |
| Take it offline | Unpublish it in the MCPize dashboard, or `mcpize delete` |

## Troubleshooting

| Problem | What to do |
|---|---|
| `Discovered 0 tools` after deploy | Check `mcpize logs`, then deploy again. |
| Tools are listed but every call returns `401` | No valid token reached the server. Re-enter **BRIDGE_TOKEN** (32 to 256 characters, only letters, digits and `. _ ~ + / = -`). |
| MCPize asks for credentials on every call | The credential is not saved. Add **BRIDGE_TOKEN** on the server page in the MCPize dashboard. |
| My files are gone | You are using a different token, or the container restarted. Use the same token, and push to Git. |
| `Server not found` from the gateway | The server is unpublished. Publish it again in the MCPize dashboard. |
| `mcpize` is not found on Windows | Use `npx mcpize ...` or reopen the terminal after the global install. |

## Safety

- Treat the cloud workspace as **public-facing infrastructure**. Never put real passwords or personal data in it.
- Remove the connector and unpublish the server when you are not using it.
