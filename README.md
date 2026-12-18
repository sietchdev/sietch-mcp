<p align="center">
  <img src="https://sietch.works/site/mark.svg" width="72" height="72" alt="Sietch">
</p>

<h1 align="center">Sietch</h1>

<p align="center">
  <b>A desktop that stays on for your AI agents, on your own machine.</b><br>
  Your agent drives it over MCP. You watch it live and take over any time.
</p>

<p align="center">
  <a href="https://sietch.works">Website</a> ·
  <a href="https://sietch.works/docs">Docs</a> ·
  <a href="#connect-your-agent">Connect</a> ·
  <a href="#security">Security</a>
</p>

---

```bash
npx sietch-mcp
```

Works on **Windows, macOS and Linux**. Needs **Node.js 22.13+** and a Chromium browser (Chrome, Edge, Chromium or Brave).

The console opens in your browser, already signed in. Your agent gets a browser whose tabs, cookies and sign-ins survive restarts, a home folder for its files, and a way to ask you for help when it hits a 2FA code or a captcha.

## Why

Agents lose their place. Every new session starts from a blank browser, signed out of everything. Sietch gives an agent one place that stays: the same tabs, the same logins, the same files, tomorrow and next week. And you can see exactly what it does.

- **Persistent** – browser profile, sign-ins and files stay between sessions. Idle desktops pause and wake on the next call.
- **Watched** – a live view of the screen and an audit trail of every action.
- **Yours to take over** – click *Take control*, finish a step yourself, hand it back. The agent waits.
- **Human in the loop** – the agent can ask you for a code or an approval; you answer in the console. Codes never reach the log.
- **Any MCP client** – Claude Code, Claude Desktop, Cursor, and anything else that speaks MCP over HTTP.

## Connect your agent

In a second terminal:

```bash
npx sietch-mcp connect
```

It makes an API token and prints a ready config:

```bash
# Claude Code
claude mcp add --transport http sietch http://localhost:8787/mcp --header "Authorization: Bearer <token>"
```

```jsonc
// Cursor: ~/.cursor/mcp.json
{ "mcpServers": { "sietch": { "url": "http://localhost:8787/mcp", "headers": { "Authorization": "Bearer <token>" } } } }

// Claude Desktop: Settings → Developer → Edit config
{ "mcpServers": { "sietch": { "command": "npx", "args": ["-y", "mcp-remote", "http://localhost:8787/mcp", "--header", "Authorization: Bearer <token>"] } } }
```

## Tools

| Tool | What it does |
|---|---|
| `desktop_browser` | Open tabs, navigate, click, fill, press keys, read text, screenshot |
| `desktop_file` | Read and write files in the desktop's home folder |
| `desktop_screenshot` | See the screen |
| `desktop_click`, `desktop_type` | Click at a point, type text |
| `desktop_ui` | Accessibility outline of the screen |
| `desktop_snapshot` | Save and restore the whole desktop |
| `desktop_status`, `desktop_pause` | State, quota, and pausing |
| `request_human`, `check_human_status`, `submit_code` | Ask you for 2FA, captchas, approvals |
| `desktop_shell` | Run commands – **off** unless you start with `--allow-shell` |

## Commands

```
sietch [start]        start and open the console
  --port 8787           port (localhost only)
  --no-open             print the sign-in link instead of opening a browser
  --headed              show the agent's browser window
  --allow-shell         let agents run commands on this computer
  --chrome <path>       use a specific Chromium-family browser
sietch open           open the console again, signed in
sietch connect        make a token and print client configs
sietch token [name]   make another token
```

Install it globally to keep the `sietch` command: `npm install -g sietch-mcp`.
Data lives in `~/.sietch` (set `SIETCH_HOME` to move it).

## Verify it yourself

```sh
npx sietch-mcp verify
```

Starts a throwaway engine and has a real MCP client drive real Chrome, end to end:

1. the client connects over HTTP and lists the desktop tools
2. the agent signs in to a site and saves a file
3. the desktop pauses, then wakes on the next call still signed in, with the file still there
4. a person takes control and the agent's next change is refused; control goes back and it continues
5. every step is on the audit trail

It prints PASS or FAIL and keeps nothing. The same check runs on every commit on Windows, macOS and Linux in [GitHub Actions](https://github.com/sietchdev/sietch-mcp/actions).

## Plans

Sietch is free on your own computer. Pro and Team are paid in a stablecoin from your wallet, 30 days at a time:

| | Free | Pro | Team |
|---|---|---|---|
| Price / 30 days | $0 | $50 | $100 |
| Snapshots | 1 | 10 | 50 |
| Audit trail | 7 days | 30 days | 90 days |
| Tool calls / day | 1,000 | 10,000 | 100,000 |
| Idle pause | 20 min | 5 min to 4 h | 5 min to 24 h |

In the console, press **Connect wallet** and sign once (no gas), then **Pay**. Sietch reads the transaction from the chain and unlocks the plan when it shows a transfer of at least the price from your linked wallet to the Sietch wallet. Each transaction counts once; paying again extends the plan. Wallet, chain, token and prices are in [`web/landing/plans.json`](web/landing/plans.json) and can be overridden with `SIETCH_PAY_TO`, `SIETCH_PAY_CHAIN_ID`, `SIETCH_PAY_RPC`, `SIETCH_PAY_TOKEN`, `SIETCH_PRO_USD`, `SIETCH_TEAM_USD` and `SIETCH_PLAN_DAYS`.

## Security

- Listens on **127.0.0.1 only** and refuses requests addressed to any other host name, so other computers and other websites (DNS rebinding) cannot reach it.
- **One account: yours.** No email, no password. `sietch open` writes a one-time sign-in key to a file only you can read.
- The agent's browser uses **its own profile**, apart from your everyday browser.
- **Shell is off by default.** With `--allow-shell` commands run on your computer as you – turn it on only for agents you trust.
- While you hold control, the agent cannot click or type. Tokens are stored hashed; revoke them in the console.

Found a problem? See [SECURITY.md](SECURITY.md).

## Development

```bash
pnpm install
pnpm dev          # engine with hot reload on http://localhost:8787
pnpm test         # unit, MCP, OAuth and real-browser tests
pnpm build        # compile to dist/
```

Architecture, the Docker runtime for hosted desktops, and OAuth notes: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## License

[MIT](LICENSE)
