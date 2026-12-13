# Troubleshooting

Start with the two built-in checks. They tell you which link in the chain is broken.

```powershell
npm run verify                                            # is the local server healthy?
npm run check-url -- https://origin.yourdomain.com/mcp    # does the public address work?
```

| What you see | Likely cause and fix |
|---|---|
| `[config error] MCP_TOKEN must be set...` when starting | `.env` is missing or the token is under 32 characters. Run `npm run setup`. |
| `[config error] PROJECT_DIR is not a usable folder` | The folder was moved or deleted. Run `npm run use -- "C:\path\to\project"`. |
| `EADDRINUSE` (port already in use) | Another copy of the server is running. Close it, or set a different `PORT` in `.env` and update the tunnel's service URL to match. |
| Browser shows `{"error":"unauthorized"}` at your `origin` address | Good news. The tunnel works and the server is refusing strangers. |
| Browser shows a Cloudflare error such as 502 or 1033 | The tunnel cannot reach the server or is not running. Check that `npm start` is running, that the tunnel's service URL is `127.0.0.1:8484` (HTTP), and that `Get-Service cloudflared` says `Running`. |
| `check-url` says "with token: 401" | The token in `.env` differs from the one the server was started with. Restart the server after editing `.env`. |
| Portal shows 401 from the `bridge` server | The `Authorization` header value is wrong. It must be `Bearer`, one space, then the token, with no trailing spaces or line breaks. |
| Claude's **Connect** button fails | Check that **Managed OAuth** is on for the portal, and that your email is in the portal's access policy. If Cloudflare's bot or WAF protection blocks the request, add a bypass rule for the `mcp` hostname. |
| Claude connects but shows no tools | Start a new chat and make sure the connector is switched on. Then remove and re-add the connector. |
| `Could not find npm-cli.js next to node.exe` | Reinstall Node.js from nodejs.org with the standard installer. The `npm` folder must sit next to `node.exe`. |
| `git push` hangs or asks for a password | Git has no saved login. In a normal terminal run `git push` once and sign in. The agent will reuse it. |
| A command "times out" in Claude | Normal for slow commands. They keep running as background jobs, and the agent checks on them with `job_output`. |
| Agent says it cannot read `.env` | By design. Secrets stay out of the agent's reach. |
| Agent cannot see files outside the project | By design. Use `npm run use` to switch folders. |
| It stopped working after a reboot | Make sure the tunnel service is running and start the server again (or set up the login task from the README). |

## Still stuck?

1. Run `npm test` in the server folder. All checks should pass.
2. Look at the server window or `server.log`. Every request is logged, and `DENIED` lines mean the token did not match.
3. Do not paste your tokens anywhere when asking for help. Copy only the error messages.
