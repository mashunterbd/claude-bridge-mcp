# Security guide

Claude Bridge MCP lets an AI agent read files and run programs on your computer. That is powerful, so please take a few minutes to understand what is protected and what is not.

## What the server protects

- **One folder only.** File tools cannot leave the project folder. `..`, absolute paths and symlinks that point outside are rejected.
- **Secret token required.** Every request must carry `Authorization: Bearer <MCP_TOKEN>`. Requests without it get `401`.
- **Localhost only.** The server listens on `127.0.0.1`. The only way in from the internet is your Cloudflare Tunnel.
- **No `.env` access.** The agent cannot read or write files whose names start with `.env`, and cannot write inside `.git`.
- **Allow-listed commands, no shell.** Only `git`, `node`, `npm`, `npx`, `python`, `python3`, `pip` and `pip3` can run, without a shell.
- **Safer git.** `git -c`, `git -C`, `git config` writes, `git credential` and force-pushes are blocked.
- **Token hidden from commands.** Programs the agent starts do not receive `MCP_TOKEN`.
- **Git credentials stay with you.** The agent pushes using the Git login already saved on your PC. It never sees a GitHub token.

## What it does NOT protect

**The command allow-list is a guardrail, not a sandbox.** `node`, `python`, `npm` and `npx` can run any code, and that code runs with your Windows user's permissions. A determined or tricked agent can do a lot with them.

Also, anyone who has your token, or who can sign in to your Cloudflare portal, can use all the tools.

## Rules to follow

1. **Keep secrets out of the project folder.** No passwords, API keys, private keys, `.env` files with real credentials, or personal documents.
2. **Keep the server outside the project.** Use something like `C:\Tools\claude-bridge-mcp`. The setup scripts refuse a project folder that contains the server.
3. **Never share your tokens.** That means `MCP_TOKEN` and the Cloudflare tunnel token. Do not paste them into chats, issues, screenshots or commits. The `.gitignore` in this repo already excludes `.env`.
4. **Restrict the Cloudflare portal** to your own email address only.
5. **Review permission prompts.** Read what Claude wants to run before you click Allow. At the start, avoid "Always allow" for `run_command`.
6. **Beware of prompt injection.** Web pages, issues and unknown files can contain hidden instructions. If an agent suddenly wants to run a command you did not ask for, say no.
7. **Look before you push.** Ask the agent to run `git status` and `git diff` first.
8. **Stop it when idle.** Close the server window, or run `Stop-Service cloudflared`, when you are not working.
9. **Use a throwaway or dedicated folder** for experiments and for any code you do not trust.

## Going further

- Run the server under a separate low-privilege Windows user.
- Or run it inside WSL or Docker so a mistake cannot touch the rest of your PC.
- Shrink the allow-list. For example, to allow only `git` and `node`, set `ALLOWED_COMMANDS=git,node` in `.env`.

## If something leaks

1. Stop the server and the tunnel.
2. Rotate the `MCP_TOKEN` and the Cloudflare tunnel token (see [CLOUDFLARE.md](CLOUDFLARE.md#rotating-the-token)).
3. Review recent changes with `git log` and `git status` in the project folder.
4. Change any password or key that was ever stored on the machine in a place the agent could reach.
