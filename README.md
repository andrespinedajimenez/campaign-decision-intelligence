# Campaign Decision Intelligence

An [OWOX Data Marts](https://www.owox.com/) plugin for e-commerce teams. It answers one question first:

> **What is the chance of hitting your goal if nothing changes?**

Then it says what to do about it: where to **exploit**, **explore**, **investigate** or **stop** ad spend, channel by channel, with the reason for each. It only gives advice. It has no access to ad accounts and cannot change a live campaign.

**Status:** early release. It is tested with invented data, not yet with live data inside OWOX. Daily scheduled runs are written and tested but not switched on, because they need a server; see [Turn on daily runs](#turn-on-daily-runs).

## What it does

- **Three strategies:** maximize revenue at a minimum ROAS or maximum CPA; maximize revenue in a fixed budget; reach a revenue target with the least spend.
- **Honest forecasts:** it replays its own method on your past data and stretches its range when that was too narrow. Without enough evidence it says so and shows no percentage.
- **Isolated decisions:** a failing ad set stops that ad set, not the channel around it.
- **Controlled testing:** an exploration pool, learning caps and small spend steps.
- **Hard limits:** daily, period and per-campaign limits override every recommendation.
- **Daily runs (not switched on yet):** OWOX starts the forecast on a schedule and saves it for the team.
- **History:** every recommendation with its evidence and settings, plus who approved or overrode it.

## Data you need

One published Data Mart with a **date**, **revenue**, **ad spend** and a **channel** column. Campaign, ad set, ad and order count make the advice sharper. A percentage needs enough history: at least five past periods as long as the time that is left. About a year works well.

Optionally add a platform Data Mart, such as Meta's own reported purchases. It is compared with your revenue and never added to it.

## Run it locally

Needs Node 24.22 or later.

```sh
npm install
npm run dev
```

Open the address it prints and choose **Explore with invented demo data**.

```sh
npm run typecheck && npm test && npm run build
```

## Publish

Every push to `main` deploys the page to GitHub Pages. OWOX reads versions from GitHub releases, so create one (`vX.Y.Z`, not a pre-release) after the deployment finishes. In OWOX, open **Plugins → Publish Plugin**, choose this repository and publish it for **Only me** first.

## Turn on daily runs

Schedules call a backend, which GitHub Pages cannot run. To add one on Cloudflare Workers:

1. In the repository settings, under **Secrets and variables → Actions**, add the secret `CLOUDFLARE_API_TOKEN` and the variables `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_WORKERS_SUBDOMAIN`.
2. Run the **Deploy to Cloudflare** workflow.
3. In `plugin.json`, set `delivery.url` to the Workers address and add:

   ```json
   "backend": {
     "url": "/owox",
     "actions": {
       "run-forecast": {
         "timeoutSeconds": 300,
         "input": {
           "type": "object",
           "properties": {},
           "additionalProperties": false
         }
       }
     }
   }
   ```

4. Push, wait for the deployment, then release `v0.2.0`. It must be a new minor version: OWOX rejects a backend added within 0.1.x.
5. Open the plugin and turn on **Daily run** in **Setup**.

Saving the shared setup needs edit access to the chosen Data Mart. Without it, you can still use your settings for one session.

If the repository is recreated, update `src/repository.ts`: `gh api repos/OWNER/NAME --jq .id`. Moving it to another owner keeps the id.

## How the forecast works

1. It projects revenue and spend from recent daily levels and the weekday pattern.
2. It repeats that projection on past dates and measures how wrong it was. Those errors set the width of the range.
3. The chance is the share of simulated outcomes that meet the goal **and** its limits.
4. Each channel, campaign and ad gets a probability that its true ROAS meets the target. Small samples lean on the results of the level above.

### Known limits

- It does not anticipate Black Friday, Cyber Week or other promotions. It lowers its confidence and warns around Black Friday and Cyber Week only.
- Without an order count, the evidence is weaker because it counts days instead.
- "With these changes" is an estimate that assumes added spend earns less than current spend. It is not a measured effect.
- ROAS depends on your attribution. The plugin does not measure incrementality.
- Amounts are in US dollars.

## Where things are

| Path | What it holds |
| --- | --- |
| `src/engine/` | Forecast, decisions and settings rules. No network or UI code. |
| `src/data/` | Reading Data Marts, saving results, demo data |
| `src/ui/`, `pages/` | The plugin page |
| `routes/owox.ts` | Backend for scheduled runs |
| `static/` | Entry page for GitHub Pages |
| `plugin.json` | What OWOX reads: permissions, collections, actions |
