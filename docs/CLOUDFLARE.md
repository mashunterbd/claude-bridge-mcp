# Publishing with Cloudflare

This guide gives your local server a safe public address, so Claude in the browser can reach it. You do this **once**. Menu names in the Cloudflare dashboard change from time to time, so if a label looks slightly different, look for the closest match.

```
Claude  -->  mcp.yourdomain.com     Cloudflare MCP Server Portal (login + OAuth)
                 |
                 v
             origin.yourdomain.com  Cloudflare Tunnel (adds your secret token)
                 |
                 v
             127.0.0.1:8484         this server, on your PC
```

Replace `yourdomain.com` with your own domain everywhere below. You will use two subdomains: `origin` for the tunnel and `mcp` for the portal. You can pick other names.

**Why a portal?** The server requires `Authorization: Bearer <token>` on every request, but Claude's custom connector form does not let you type a custom header. The Cloudflare MCP Server Portal solves this: it holds the token for you and gives Claude a normal login flow. If your MCP client lets you set headers directly, you can skip the portal and use the tunnel address.

---

## Step 1: Start the server locally

```powershell
cd C:\Tools\claude-bridge-mcp
npm start
```

Keep this window open. You should see `claude-bridge-mcp listening on http://127.0.0.1:8484/mcp`.

## Step 2: Create the tunnel

1. Open the Cloudflare dashboard, then **Zero Trust**, then **Networks**, then **Tunnels**.
2. Click **Create a tunnel**, choose **Cloudflared**, and give it a name such as `claude-bridge`.
3. Choose **Windows**. Cloudflare shows an install command that contains a long token.
4. Open **PowerShell as Administrator** and run that command. It looks like this:

   ```powershell
   cloudflared.exe service install <YOUR_TUNNEL_TOKEN>
   ```

   This installs the tunnel as a Windows service, so it starts automatically with your PC. Check it any time:

   ```powershell
   Get-Service cloudflared
   ```

   The status should be `Running`. If not, run `Start-Service cloudflared`.

   > The tunnel token is a secret. Anyone with it can run your tunnel. Do not share it or commit it. If it leaks, rotate it in the Cloudflare dashboard.

   If you do not want a service and only want a quick test, you can run `cloudflared.exe tunnel run --token <YOUR_TUNNEL_TOKEN>` instead. The tunnel stops when you close that window.

## Step 3: Add the public address

Still in the tunnel settings, add a **Published application route** (older dashboards call it **Public hostname**):

| Field | Value |
|---|---|
| Subdomain | `origin` |
| Domain | your domain |
| Service type | `HTTP` |
| URL | `127.0.0.1:8484` |

Do **not** add `/mcp` to the service URL. The path is added by the client.

Cloudflare creates the DNS record for you. It should show as **Proxied** (orange cloud).

**Test it** in your browser: open `https://origin.yourdomain.com/mcp`. You should see:

```json
{"error":"unauthorized"}
```

That is the correct result. It means the tunnel reaches your server and the server is refusing strangers. For a fuller test that also checks your token:

```powershell
npm run check-url -- https://origin.yourdomain.com/mcp
```

Tip: one tunnel can serve many addresses. You never need a new tunnel for a new project.

## Step 4: Create the MCP Server Portal

In Zero Trust, open **Access controls**, then **MCP Portals** (the name may differ slightly).

**A. Add your server**

- Name: `bridge`
- HTTP URL: `https://origin.yourdomain.com/mcp`
- Authentication: **Custom headers**
  - Header name: `Authorization`
  - Header value: `Bearer YOUR_MCP_TOKEN`

`YOUR_MCP_TOKEN` is the value of `MCP_TOKEN` in your `.env` file. Open it with `notepad .env` in the server folder. Write the word `Bearer`, one space, then the token, with no extra spaces or line breaks.

**B. Create the portal**

- Name: anything, for example `claude-bridge`
- Custom domain: `mcp.yourdomain.com`
- MCP servers: select `bridge`
- Access policy: **Allow**, then **Emails**, then add only your own email address
- Advanced settings: turn on **Managed OAuth**

## Step 5: Add the connector to Claude

1. In Claude, go to **Settings**, then **Connectors**, then **Add custom connector**.
2. Name: `Claude Bridge` (or anything you like).
3. URL: `https://mcp.yourdomain.com/mcp`
4. Click **Add**, then **Connect**. Sign in through Cloudflare (a code is emailed to you) and click **Allow**.
5. In a new chat, make sure the connector is switched on.

Some Claude plans limit how many custom connectors you can add. If you hit the limit, remove one you no longer use.

## Step 6: Test it end to end

In a new chat:

> Run the `environment_info` tool, then run `git status`.

Your server terminal should print lines such as `tools/call environment_info`. If it does, the whole chain works.

---

## Starting automatically

- The tunnel service already starts with Windows.
- To start the server at login, use the `schtasks` command in the [README](../README.md#keeping-it-running).

## Rotating the token

Do this if the token might have leaked, or every few months:

1. Delete `.env` and run `npm run setup -- "C:\path\to\project"` again to generate a new token. (Or edit `MCP_TOKEN` in `.env` to a new 64-character random value.)
2. Update the `Authorization` header value on the `bridge` server in the portal.
3. Restart the server.

## Emergency stop

Any one of these cuts access immediately:

- Press `Ctrl+C` in the server window.
- Stop the tunnel: `Stop-Service cloudflared`.
- Remove the portal's access policy in Cloudflare.
