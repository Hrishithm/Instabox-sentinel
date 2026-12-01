# Instabox Keep-Alive Bot

A lightweight, zero-cost Cloudflare Worker that runs every 5 minutes to keep a free-tier Instabox machine online 24/7 and sends phone alerts through `ntfy.sh`.

## What It Does
1. **Prevents idle pauses:** Renews a 30-minute activity lease (`keepalive-bot`) every 5 minutes while the machine is running.
2. **Avoids max-run cooldowns:** Reads `runStartedAt` and `maxRunMinutes` directly from the machine. When `MARGIN_MIN` (default `20`) minutes or fewer remain, it pauses (`suspend`) and immediately unpauses (`resume`) the machine to start a fresh run timer with zero cooldown.
3. **Recovers paused or stopped machines:** Automatically resumes a `suspended` machine or starts a `stopped` machine.
4. **Sends phone alerts:** Posts status and error alerts to your private `ntfy.sh` topic.

## Project Structure
```text
instabox-bot/
├── src/
│   └── index.js      # Cloudflare Worker cron logic
├── wrangler.toml     # Cron schedule (*/5 * * * *) and non-secret variables
├── package.json      # Wrangler CLI scripts
├── .gitignore        # Excludes node_modules, .wrangler, and .dev.vars
└── README.md         # Setup and deployment guide