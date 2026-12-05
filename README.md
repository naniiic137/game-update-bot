# PatchPing

**Website and invite: https://patchping.pages.dev**

A Discord bot that posts a message when a game gets an update, in **any server** that adds it, in **any channel** you pick. Fortnite, VALORANT, CS2 and Deadlock are built in, 21 more popular games are ready to switch on, and you can add **any Steam game** or **any RSS / Atom feed** yourself. A simple website lets server managers switch games on and off, and anyone can get updates in their **DMs**.

It runs on Cloudflare Workers + D1 on the free plan: no server to keep running, no npm dependencies.

## Add it to your server

1. Open the bot's website and press **Add to Discord** (it asks for View Channels, Send Messages and Embed Links only; a second invite adds "Mention All Roles" for pinging roles that aren't mentionable).
2. In the channel where updates should go: `/updates setup`.
3. Pick games: `/updates games` (a menu), or `/updates web` for a private page with a switch per game.

## Commands

Everything is one command, `/updates`. Every answer is only visible to you.

| Command | Who | What it does |
|---|---|---|
| `/updates setup [channel]` | Manage Server | The channel for updates (this channel by default). The bot posts a short confirmation there, so you know it can. |
| `/updates games` | Manage Server | Turn games on or off with select menus. |
| `/updates add steam:<name, app id or store link> [only] [name]` | Manage Server | Add any Steam game. Start typing to search the Steam store. `only`: patch notes and updates (default) or all official news. |
| `/updates add feed:<link> [name] [filter]` | Manage Server | Add any RSS or Atom feed. `filter`: only posts whose title has that word. |
| `/updates channel game [channel]` | Manage Server | A game's own channel (empty = back to the server channel). |
| `/updates ping game [role]` | Manage Server | Mention a role when that game updates (empty = no ping). |
| `/updates test [game]` | Manage Server | Send a test message (one every 30 seconds). |
| `/updates web [revoke]` | Manage Server | A private link to manage this server on the website (30 minutes, this server only). `revoke` cancels every older link. |
| `/updates list` | Everyone | What this server follows and where it goes (managers also see recent problems). |
| `/updates dm [game]` | Everyone, also in DMs | Your own DM updates: toggle one game, or get menus and a private page. |
| `/updates help` | Everyone | A short guide. |

## Games

**Built in** (exact same rules as the original bot):

| Game | Source (public, no key) | What counts as an update |
|---|---|---|
| Fortnite | Epic's live `fortnite/api/version` + fortnite-api.com `/v2/aes` | A new release (seen on release day from Epic), or a new client build of the same release (hotfix). A build number that only arrives later says nothing. |
| VALORANT | valorant-api.com `/v1/version` | A new client version |
| CS2 | Steam `ISteamNews/GetNewsForApp` (app 730) | A new post tagged `patchnotes` |
| Deadlock | Steam `ISteamNews/GetNewsForApp` (app 1422450, Valve's announcements only) | A new official Valve post |

**Ready to switch on**: Minecraft: Java Edition and Minecraft snapshots (Mojang's launcher version manifest), Roblox (Roblox's client-version endpoint), League of Legends (Riot's Data Dragon version list), and from Steam's official announcements with a patch-notes filter checked on real posts: Dota 2, Team Fortress 2, Rust, PUBG: Battlegrounds, Apex Legends, Rainbow Six Siege, Marvel Rivals, THE FINALS, Dead by Daylight, Valheim, Rocket League, Baldur's Gate 3, Helldivers 2, Call of Duty, Palworld, Terraria, Hunt: Showdown 1896. The website's **Games** page shows each source.

**Not included**, because they have no public key-less source (only a web page to scrape, or an API key): Genshin Impact, Honkai: Star Rail, Zenless Zone Zero, Minecraft Bedrock, GTA Online, Escape from Tarkov, Clash Royale, Brawl Stars. Overwatch 2, Warframe, Destiny 2 and Path of Exile 2 are on Steam but don't post their patch notes there; add them with `/updates add` and "All official news" to get their Steam announcements.

### Adding a game to the catalogue (for the code)

Add an entry to `CATALOG` in `src/catalog.js`. A Steam game needs only its app id and which posts count (`tag: true` for Steam's `patchnotes` tag, `title:` a pattern for the post title). Another kind of source is a `read` + `diff` pair in `src/sources.js`. Add a recorded response to `tests/kit/fixtures` and a test.

## How it works

- **One read per game, whatever the number of servers.** A cron every 5 minutes reads the games that are due (each one every 15 minutes, only if someone follows it), and turns each new update into one row and one queued message per server channel and per DM.
- **Never twice.** One update per game and key, one delivery per update and place (both enforced by the database). The first read of a newly followed game only saves what is there; so does a read after more than 2 days without one. A post older than 7 days is never "new".
- **Never a flood.** At most 3 messages per channel and 5 per server in one run, 20 per server an hour; the rest follow in the next runs. Discord's rate limits are respected (a short `retry_after` is waited out, a long one waits for the next run, a global one stops the run). Each run stays under the free plan's 50 requests.
- **Cleaning up.** A deleted channel is forgotten and the server is told (in `/updates list` and on the website). After 3 refused posts in a row the bot asks Discord whether it is still in the server; if not, nothing is sent there and its settings are removed after 30 days. A person whose DMs are closed is paused until they use `/updates dm` again.
- **The website** is served by the same Worker: a landing page, the game catalogue, the server dashboard and the personal DM page. There is no Discord sign-in: `/updates web` and `/updates dm` give a signed link (HMAC) that works for 30 minutes and only for that server or person. The link sits after `#` in the address, so it is never sent to a server or in a referrer, and the page removes it from the address bar.

```
src/
  worker.js        routes: /interactions, /api/*, the website, the cron
  verify.js        Discord's Ed25519 signature check
  interactions.js  /updates (every subcommand, menus, autocomplete)
  commands.js      the command as registered with Discord
  checker.js       the cron: read, queue, send, clean up
  sources.js       each kind of source (Fortnite, VALORANT, Steam, RSS, Minecraft, Roblox, League)
  embeds.js        the messages
  catalog.js       the game catalogue
  store.js         the database
  api.js           the website's API
  links.js         the signed website links
public/            the website (HTML, CSS, JS; no outside scripts)
migrations/        the D1 database
scripts/           register.mjs, import-legacy.mjs, dev.mjs, check-site.mjs
tests/             Node tests (a fake D1 on node:sqlite, a pretend Discord, recorded game responses)
check_update.py    the old single-server bot (kept until the move is done, see below)
```

## Self-hosting

You need Node 22.13 or newer and a Cloudflare account. Nothing below puts a secret in the repository.

1. **Discord application**: create one at https://discord.com/developers/applications. Note the **Application ID** and **Public Key** (General Information) and the bot **token** (Bot > Reset Token). Under Installation, allow **Guild Install** (scopes `bot` + `applications.commands`) and **User Install** (`applications.commands`, for DMs).
2. **Database**: `npx wrangler d1 create game-update-bot`, then put the printed `database_id` in `wrangler.toml`. Apply the tables: `npx wrangler d1 migrations apply game-update-bot --remote`.
3. **Secrets**: `npx wrangler secret put DISCORD_TOKEN`, then the same for `DISCORD_PUBLIC_KEY`, `APP_ID` and `LINK_SECRET` (any random string of 32+ characters).
4. **Deploy**: `npx wrangler deploy`. Note the address (`https://game-update-bot.<you>.workers.dev`).
5. **Commands and endpoint**: create a git-ignored `SECRETS.txt` next to this README with two lines, `DISCORD_TOKEN=...` and `APP_ID=...`, then run `node scripts/register.mjs https://game-update-bot.<you>.workers.dev`. It registers `/updates` and sets the Interactions Endpoint URL (Discord checks the signature right away).
6. Open the address: the **Add to Discord** button is ready.

Local copy, with a pretend Discord and recorded game data (nothing is sent anywhere): `npm run dev`, then open the dashboard link it prints.

## Tests

```powershell
npm test                    # Node tests: signatures, every command, every source, the cron, links, the API, migrations
npm run check-site          # headless Chrome: every page at 1280 and 390 px, light and dark, screenshots in your temp folder
python -m unittest discover tests -v   # the old Python bot's tests (still used by the old workflow)
```

## Moving from the old single-server bot

Until now the bot was `check_update.py`, run by GitHub Actions every 30 minutes (`.github/workflows/game-update-check.yml`), posting to one channel (secrets `DISCORD_TOKEN` + `CHANNEL_ID`) and keeping its versions on the `state` branch. The Worker replaces all of that:

1. Set up and deploy the Worker (Self-hosting, steps 1 to 6). The same Discord application and token can be used: the bot stays in your server.
2. Import the old setup as the first server, with Fortnite, VALORANT, CS2 and Deadlock on, starting from the versions the old bot already announced:
   ```powershell
   git fetch origin state
   git show origin/state:version_data.json > version_data.json
   node scripts/import-legacy.mjs --guild <your server id> --channel <the CHANNEL_ID secret's channel id> --state version_data.json > import.sql
   npx wrangler d1 execute game-update-bot --remote --file import.sql
   ```
   (`version_data.json` and `import.sql` are git-ignored.) Without `--state`, the Worker's first run just saves the current versions.
3. Wait for the Worker's first cron run (5 minutes) and check `/updates list` in your server.
4. **Only then turn the old workflow off**: GitHub > Actions > *Game Update Check* > **Disable workflow**. Until it is disabled both bots may post the same update once. Don't delete the workflow, `check_update.py` or the `state` branch: they are the way back if needed.

> **Old workflow still on:** `.github/workflows/game-update-check.yml` keeps running every 30 minutes until it is disabled in the Actions tab, after the Worker is live.

## License

© 2026 Hamza Ben Ismail. All rights reserved.
