# PatchPing

**Website and invite: https://patchping.pages.dev**

A Discord bot that posts a message when a game gets an update, in **any server** that adds it, in **any channel** you pick. Fortnite, VALORANT, CS2 and Deadlock are built in, 21 more popular games are ready to switch on, and you can add **any Steam game** or **any RSS / Atom feed** yourself. Every message shows the game's real icon. A website dashboard lets server admins switch games on and off, a **game picker** lets members react to get pinged only for the games they play (or use `/games`), and anyone can get updates in their **DMs**.

It runs on Cloudflare Workers + D1 + one Durable Object (the gateway listener, for the picker's reactions) on the free plan: no server to keep running, no npm dependencies.

## Add it to your server

1. Open the bot's website and press **Add to Discord**. It asks for View Channels, Send Messages, Embed Links, and for the game picker Add Reactions, Read Message History, Manage Messages (tidying members' reactions), Manage Channels (making the update channel) and Manage Roles (making and giving the game roles), Pin Messages (pinning the picker): permissions integer `2251800082213968`. A second invite adds "Mention All Roles" (`2251800082345040`) for pinging roles that aren't mentionable.
2. In the channel where updates should go: `/updates setup`. Or let PatchPing make one: `/updates setup create:True` (a #game-updates channel where members read and react but never type).
3. Pick games: `/updates games` (a menu), or the dashboard: **Sign in with Discord** on the website → Your servers (when sign-in is turned on), or `/updates web` in your server → **Open the dashboard**.
4. Optional, the game picker: `/updates panel` (it makes a role per game and an All role, then posts the picker). For new members, give it its own channel at the top: `/updates panel create:True` (or **Make a picker channel** on the dashboard).

**Added PatchPing before 06/12/2026?** It needs the new permissions once: open the invite again (the **Re-invite PatchPing** button in `/updates panel`'s answer or on the dashboard, or the link in `/updates help`), pick your server, press **Authorize**. Discord updates PatchPing's own role; every setting stays. (Or switch them on by hand: Server Settings → Roles → PatchPing.) Whenever one is missing, PatchPing says which one, with that button.

## Who can use it

**In a server, PatchPing is for its admins only** (Manage Server or Administrator):

- `/updates` is registered with `default_member_permissions` = Manage Server, so members without it don't even see the command in a server.
- A server owner can change who sees it in **Server Settings → Integrations → PatchPing**. Even then, the bot itself checks Manage Server / Administrator on **every** command, select menu, button and autocomplete in a server, and answers anyone else (privately) that PatchPing is managed by the server's admins. A member pressing the menu of an admin's old message gets that answer; the message is never changed.
- The website dashboard only opens with a link an admin got from `/updates web`, or after **Sign in with Discord** for a server where Discord says the person has Manage Server or Administrator right now (checked again each time a dashboard is opened).

**Everyone, anywhere: `/mysettings`** (and `/games`, the same thing; separate commands, visible to all members): their own picks, with the same roles and rules as the game picker's reactions, and their DMs on or off. **The picker's staff role** (optional) may also use `/updates picks`, nothing else.

### For members: your games and your DMs

- **`/mysettings`** (private, in a server or in your DMs with PatchPing; the picker's **Pick my games** button and `/games` open the same place). In a server: your games there (a menu to add or remove them: your roles follow, and your picker reactions that no longer match are removed), what **All games** means (one role pinged for every game), **DM me my games** for that server, **Stop all DMs / Turn DMs back on**, and **My DM games**. In DMs: your DM games and the same DMs switch. If the staff locked picks, the games menu is greyed out and says so; DMs on or off still works (it's your inbox).
- **Every DM PatchPing sends** (game updates, the "DM me" hello, test DMs, `/updates latest` in DMs) ends with buttons: **Stop these DMs** (one tap: nothing more from PatchPing, from any server; your games are kept), **Change my games**, and on an update **Mute <game>** (just that game; a server's picker won't add it back). Each answer has an **Undo** / **Turn DMs back on** button. All DMs go through `src/dm.js`, which checks the switch first (`dm_prefs`, `dm_mutes`, migration 0007).

**In DMs with PatchPing, everyone** can use `/games` (their DM games), `/updates dm` (their own DM updates and the personal page), `/updates test where:dm` (a test DM), `/updates latest` (the latest update of each of their DM games again, in their DMs) and `/updates help`. Members get the server's updates in its channels like everyone else.

### Round 2 (08/12): switches for the whole server, leaving, and one guide

- **Staff: `/updates server [dms:on|off] [pings:on|off]`** (or the dashboard's **Server switches**). **DMs from this server: off** = PatchPing sends no DM that comes from this server: the game picker's **DM me** games, its hello DM, `/updates test where:dm` used there; the picker hides **DM me**. Games a member turned on in their own DM games (`/mysettings` → My DM games, `/updates dm`, their page) are theirs and keep coming. On again = the picker's DM games come back (nothing is deleted; each DM game remembers the server that added it, `dm_subs.via_server`). **Pings in this server: off** = update posts still go to the channels but mention nobody (no ping role, no All games role, `allowed_mentions` empty), and so do the test ping and `/updates latest ping:True`.
- **Members: Ping me here** (a button in `/mysettings` in a server, or `/mysettings pings:on|off`). Off = PatchPing takes this server's game roles from you in one call, so role pings don't reach you; your picks are kept and **on** gives the same roles back in one call. It works when picks are locked (your notifications, not your picks). Roles an admin gave you by hand come back too (your picks are read from them first). If Discord asks to slow down for too long, the change is saved and the heal pass finishes it.
- **Staff: `/updates leave`** (or **Leave server** on the website's **Your servers**): PatchPing asks first (a **Leave this server** / **Cancel** confirm), then leaves. Only the server's staff (Manage Server or Administrator) or the bot's owner (optional `OWNER_ID` variable). The owner's way is `/updates leave` in Discord (in any server the bot is in); the website's **Leave server** lists only the servers the signed-in person manages, the owner included. Its settings are **kept 30 days**: add PatchPing back before then and they come back (any command, the dashboard, or the listener seeing the server); after that the hourly tidy-up deletes them.
- **Everyone: `/help`**: the guide in two sections, **For members** and **For staff** (+ **Staff settings**), with buttons to switch. `/updates help` opens it on the staff section. The website's **Commands and settings** shows the same words: everything comes from `src/help.js` (also every slash-command description), and a test checks it against the registered commands.

### Web round 3 (08/12): the website is a full control panel, and leaving cleans up

- **The server dashboard** (`/manage`) is an app with a side menu (a tab bar on phones): **Overview** (what PatchPing may do here, every permission ✓/✗ with a re-invite button, the update channel, games on, last post, the picker, quick switches and actions, problems), **Games** (switch on/off, search, add a Steam game or feed, each game's channel, ping role, tests, re-send, remove), **Channel & pings** (the update channel, **Make a #game-updates channel**, the server switches, every game's ping role with **+ New**, the All games role), **Game picker** (as before), **DMs** (DMs from this server, the picker's DM me, counts, **Send me a test DM**), **Latest updates** (the list, and re-send: all or one game, in each game's channel or all in one channel, ping or not), **Test** (a post, a ping, a DM, each with its answer under the button), **Members** (counts only: who follows which game, never who) and **Danger zone** (**Leave server** and **Reset settings**: **the switches** = only the server switches and the picker's lock, DM me, ping All and staff role; **everything** = also every game off and its own channel, ping role and picker reaction, the update channel, the All games role and the picker's reactions cleared; members' picks are kept and nothing is deleted in Discord). Anyone with a server link can use the danger zone until the link runs out (the page says so; `/updates web revoke:True` cancels every link). Every control has its line from `src/help.js`, says **Saved ✓** or what went wrong right under it, and is greyed out with the missing permission and a fix when PatchPing lacks one. Signed in with several servers: a server switcher in the header.
- **The member page** (`/me`) does everything `/mysettings` does: **Your servers** (tap games to add or remove them: the same roles and rules as the game picker, the lock included; **Ping me here**; **DM me my games**), **DMs** (on/off for every DM, test), **My DM games**, **Muted games** (Unmute), **Servers I manage** (open their dashboards) and **Latest updates**. Signed in, it lists every server you share with PatchPing (sign-in keeps your servers' names, migration 0009); with only a `/updates dm` link, the servers where you already picked games. Discord is asked that you are a member before any change.
- **Leaving deletes what PatchPing made** (owner, 08/12): `/updates leave`, the dashboard's Danger zone and **Your servers → Leave server** first list exactly what will be deleted ("1 channel and 26 roles PatchPing made, and the game picker message"), then, after the confirm, delete only the channels, categories and roles PatchPing **created** (recorded since 08/12 in `made_items`, migration 0010; the channels it made before are known from the picker's settings; a role of the same name it reused, or one the staff made and picked, is never touched), and the picker message when its channel stays. Then it leaves. Whatever Discord refuses (no Manage Channels / Manage Roles, a role above PatchPing's) stays, PatchPing still leaves, and the answer names it. Workers allow 50 requests per go, so one Leave makes at most 40 (counting every retry); when more is left, or Discord keeps saying "slow down", PatchPing deletes what fits, does **not** leave yet, and says "press Leave again": the next Leave carries on. If the channel list can't be read, no channel is deleted blind (they are named). What was deleted is always forgotten by the database, even if something fails half way. Roles made before 08/12 weren't recorded: they stay and are named ("can't be sure it made"). Re-added within 30 days, the settings come back; `/updates setup` and `/updates panel` make new channels and roles.
- **New website APIs** (same links as before; JSON only; another site's `Origin` is refused): `POST /api/manage/test-dm`, `/latest` with `channel`, `/leave` (`preview` or `confirm`), `/reset` (`confirm`, `scope`); the two danger-zone actions ask Discord again, right then, that the link's person still manages the server (or is `OWNER_ID`). `GET /api/me/servers`, `GET /api/me/server?g=`, `POST /api/me/picks`, `/pings`, `/dmme`, `/unmute`. The same waits as the commands: a test DM every 30 s, Ping me here every 5 s, a member's picks every 2 s, one server's view for a member every 5 s (in between, the last answer; "PatchPing isn't there" and "you aren't a member" are the same answer), re-send once a minute, leave/reset every 10 s.
- **Releasing this round:** apply the migrations **before** deploying: `npx wrangler d1 migrations apply game-update-bot --remote` (0009 adds a column sign-in writes, 0010 the `made_items` table), then `npx wrangler deploy`, then `node scripts/register.mjs` (the new `/updates leave` description). Deployed first, sign-in would fail until 0009 is in (making channels and roles keeps working without 0010: it is only not recorded, and logged).

## Commands

Four commands: `/updates` (staff), `/mysettings`, `/games` and `/help` (everyone). Every answer is only visible to you. The full list with examples: `/help`, or **Commands and settings** on the website.

| Command | Who | What it does |
|---|---|---|
| `/updates setup [channel]` | Admins | The channel for updates (this channel by default). The bot posts a short confirmation there, so you know it can. |
| `/updates setup create:True [category:True]` | Admins | PatchPing makes a #game-updates channel (optionally in a new "Game updates" category) and uses it: @everyone may view, read the history and react, but not send messages, make threads or talk in threads; PatchPing may view, post, embed, react, read the history and manage messages. Asked twice, it keeps the one it made. |
| `/updates games` | Admins | Turn games on or off with select menus. |
| `/updates add steam:<name, app id or store link> [only] [name]` | Admins | Add any Steam game. Start typing to search the Steam store. `only`: patch notes and updates (default) or all official news. |
| `/updates add feed:<link> [name] [filter]` | Admins | Add any RSS or Atom feed. `filter`: only posts whose title has that word. |
| `/updates channel game [channel]` | Admins | A game's own channel (empty = back to the server channel). |
| `/updates ping game [role] [make]` | Admins | Mention a role when that game updates (empty = no ping). `make:True` makes a role "<game> updates" and uses it (a role of that name already there is reused). `game:All games` sets the picker's All role. |
| `/updates panel [channel] [lock] [dm] [ping_all] [staff] [repair] [create]` | Admins | Saves the settings, then posts the game picker (or updates it where it is) and pins it. Makes the missing game roles and the All role first, and the channel if there is none. `lock:on` members pick once; `dm:off` hides the 📩 reaction; `ping_all:off` update posts don't mention the All role; `staff` a role that may change members' picks; `repair:True` makes every member's roles and reactions match their saved picks again; `create:True` moves the picker to its own read-only channel **🎮・pick-your-games** at the top (see below). When the picker shares its channel with update posts, the answer says so and suggests `create:True` (nothing moves by itself). |
| `/updates picks member` | Admins and the staff role | A member's picks, with a menu to change them (works when they are locked). |
| `/updates test [game] [ping] [where]` | Admins; `where:dm` anyone in DMs | Send a test message (one every 30 seconds). `ping:True` really mentions that game's ping role (or says none is set, or that the role was deleted or can't be mentioned). `where:dm` sends a test DM, clearly labelled as a test, to the person who asks, and says why if Discord refuses (DMs closed). |
| `/updates latest [game] [ping] [where]` | Admins; anyone in DMs | Re-sends the latest update of every game that is on (or only `game`), each in its update channel, looking exactly like the real post plus a clear marker: **🔁 Re-sent** before the title, a first line **Dropped** *date* (*how long ago*) in Discord timestamps (the source's own release time when it gives one: Steam and feed posts, Minecraft; otherwise when PatchPing first saw it) and the footer **Re-sent by an admin · not a new update**. Nobody is pinged unless `ping:True` (then the game's role and the picker's All role, like a real update). `where:here` posts them all in this channel. Nothing is announced as new and nobody gets a DM. The private answer lists what was re-sent and when it dropped, games with no update seen yet, sources that couldn't be read and channels PatchPing can't post in. One a minute per server. In DMs with PatchPing: the person's DM games, to their DMs. On the dashboard: **Re-send latest** in a game's sheet, **Re-send all latest** (with a **Ping** switch) under the update channel. |
| `/updates web [revoke]` | Admins | A private link to manage this server on the website (30 minutes, this server only). `revoke` cancels every older link. |
| `/updates list` | Admins | What this server follows, where it goes, and recent problems. |
| `/updates dm [game]` | Anyone in DMs; admins in servers | Your own DM updates: toggle one game, or get menus, a private page and a **Send me a test DM** button. |
| `/updates server [dms] [pings]` | Admins | The server switches: DMs from this server, pings in this server (empty = show them). |
| `/updates leave` | Admins (and the bot's owner) | After a confirm that lists them, deletes the channels and roles PatchPing made here, then leaves; settings kept 30 days. |
| `/updates help` | Anyone in DMs; admins in servers | The guide, on its staff section. |
| `/help` | Everyone | The guide: For members, For staff, Staff settings. |
| `/games` | Everyone | In a server: your own picks (a menu with every game on the picker and All games, and a **DM me my games** button). The picker's **Pick my games** button opens the same menu. In DMs with PatchPing: your DM games (like `/updates dm`). |
| `/mysettings [dms:on/off] [pings:on/off]` | Everyone | The same as `/games`, plus **Ping me here** (`pings`, this server), DMs from PatchPing on or off (every server), **My DM games** (with an **Unmute a game** menu for muted games) and, in a server without PatchPing, your DM settings. `dms:off` / `dms:on` turns every DM off or on as a command. See "For members" above. |

## The game picker

A message (in the update channel by default) listing the games the server follows, each with its emoji and role. Members **react** to get that game's role (its updates mention it); removing the reaction takes the role back. Members can do the same with **`/games`**: both are the same picks (reacting changes what `/games` shows; `/games` removes their reactions that no longer match).

**For new members** (06/12/2026): they shouldn't have to scroll past update posts to find it.

- **Pick my games**: a button under the picker. Anyone who presses it gets the same private menu as `/games` (every game with its emoji, their picks already selected, All games, **DM me my games**), with the same rules (picking every game = All games, the lock, staff).
- **Its own channel** (`/updates panel create:True`, or **Make a picker channel** on the dashboard): PatchPing makes **🎮・pick-your-games** (topic: "Pick the games you want updates for: react below, press Pick my games, or type /mysettings anywhere (your games, DMs on or off)."), read-only like the update channel PatchPing makes (members read, react and press the button, never type or make threads; PatchPing posts and manages messages), puts it at the **top** of the update channel's category (or at the top of the channel list when there is no category), moves the picker there and pins it. Run again, it keeps the same channel.
- **Pinned**: wherever the picker is posted or updated, PatchPing pins it (once per picker message; `/updates panel` and the dashboard's **Update the picker** try again), so it's one click away under **Pins**. It needs **Pin Messages** (or **Manage Messages**) there; without it the pin is skipped and the answer and the dashboard say why.
- **Shared channel**: when the picker sits in a channel that update posts also go to (the setup before 06/12), `/updates panel` and the dashboard say so, with **Move the picker to its own channel at the top**. Nothing moves until an admin asks.
- **Update posts** in a server that has a picker end their footer with "Pick your games: /games".

- **All games** (⭐): the All role. Update posts mention it with the game's role (switch off: `ping_all:off`).
- **Picking every game = All games**: the reaction (or `/games` choice) that completes the set swaps the member to All games: their game reactions and game roles go, the All role comes. Discord never lets a bot react for someone, so no ⭐ reaction appears for them; they simply have the All role. Picking a game while on All games switches them back to just that game.
- **📩 DM me** (on by default): the games they pick also come to their DMs. PatchPing sends a short DM first: if their DMs are closed, the 📩 reaction is removed (nothing is posted in the channel; the reason is in the dashboard's problems), and `/games` says so plainly. Only the DM games the picker added are ever removed (games they follow with `/updates dm` stay).
- **Lock** (off by default): each member has 10 minutes from their first pick, then their picks are final: a reaction they add is removed again, one they remove changes nothing (they keep the role), and `/games` answers "Your picks are locked by the server's staff. Ask a moderator to change them." Staff (Manage Server, Administrator, the owner, or the staff role) are not locked and change anyone's picks with `/updates picks` or on the dashboard. "DM me" stays each member's own choice.
- **Emoji**: every catalogue game has a default (Fortnite 🦙, VALORANT 🎯, CS2 💣, Deadlock 🎩, ...), games a server added get a coloured shape; any of them can be changed on the dashboard to another emoji or one of the server's own emojis. A reaction that isn't on the picker is removed.
- **20 reactions**: Discord allows 20 different reactions on a message, so the picker shows at most 18 games (19 without 📩). Hide games from it on the dashboard; the answer to `/updates panel` names the ones that don't fit.
- **Dashboard** ("Game picker"): a preview (with the **Pick my games** button), whether it is pinned, its own channel at the top (**Make a picker channel**), the switches (lock, DM me, ping All), the picker's channel and staff role, each game's emoji and "on the picker" switch, **Post / Update the picker**, **Make update channel**, **Make roles**, **Repair picker roles**, a **+ New role** button per game, and **Member picks** (find a member by name or ID, change their picks).
- **Roles follow the saved picks** (since 06/12/2026): after each change PatchPing compares the member's picks with the roles they really hold and fixes the difference in **one** call (the picker's roles = every game role on the picker + the All role; every other role they have is kept exactly, managed ones too). Their reactions on the picker stay a subset of their picks (PatchPing removes the ones that no longer match; it can't add one for them). The audit log shows "PatchPing game picker".
- **It heals itself**: the new picks are saved together with a "to fix" mark before Discord is called, and the mark goes once Discord matches. A change Discord didn't take (it asked to slow down for longer than about a minute, PatchPing's role is below a game role, the listener restarted mid-change) stays marked and is tried again by the listener, waiting 1, 2, 4 ... minutes (at most an hour) between tries, for 24 hours; then the dashboard's problems say so. A role PatchPing isn't allowed to give is named in the problems at once.
- **Repair picker roles** (the dashboard, or `/updates panel repair:True`): every member with saved picks gets their roles and reactions made to match those picks, a few at a time. Discord doesn't let PatchPing list a server's members (that needs the privileged Server Members intent), so someone holding a game role who never used the picker or `/games` can't be found, and people who reacted while the listener was away (no saved picks) are left as they are; the answer says how many. Once after the 06/12 update, every picker posted before it was repaired by itself, trusting the roles members held where their saved picks had drifted to nothing (the All role → All games, else the game roles they held).
- **Rate limits**: Discord allows about one reaction call per 250 ms per channel: every reaction PatchPing adds or removes waits in one line per channel, and a 429 is waited out for as long as Discord says (its retry_after, or the bucket's reset when longer), then tried again (8 tries, a minute of waiting at most; what is still left goes on the "to fix" list). Role changes wait the same way.
- **Roles PatchPing makes** have no permissions. They are mentionable by everyone when PatchPing can't mention every role itself (otherwise update posts couldn't ping them); with "Mention All Roles" they are not. PatchPing's own role must stay above the game roles to give them (it says so in the dashboard's problems otherwise).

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

Add an entry to `CATALOG` in `src/catalog.js`. A Steam game needs only its app id and which posts count (`tag: true` for Steam's `patchnotes` tag, `title:` a pattern for the post title). Another kind of source is a `read` + `diff` pair in `src/sources.js`. Add a recorded response to `tests/kit/fixtures` and a test. Add its pictures too (the tests check every catalogue game has them): `public/icons/<id>.png` (128 x 128, the official icon) and `public/art/<id>.webp` (460 x 215, the official artwork).

### Pictures

Every catalogue game shows its real icon and artwork: on the website (copies in `public/icons` and `public/art`; the site only loads its own files) and as the thumbnail of its Discord messages (`<SITE_URL>/icons/<id>.png`). A Steam game added later with `/updates add` shows Steam's own store image: straight from Steam in Discord, and through `/api/img/steam/<app id>` on the website (the Worker fetches it from Steam's image server; server icons and avatars come through `/api/img` the same way). Feeds show their letters.

## Credits

Game names, logos, icons and artwork belong to their owners (Epic Games, Riot Games, Valve, Mojang / Microsoft, Roblox Corporation, and each game's studio and publisher). PatchPing shows small copies only to identify which game an update is about; it is not affiliated with any of them. Where they come from (05/12/2026):

- **Steam games** (CS2, Deadlock, Dota 2, TF2, Rust, PUBG, Apex Legends, Rainbow Six Siege, Marvel Rivals, THE FINALS, Dead by Daylight, Valheim, Rocket League, Baldur's Gate 3, Helldivers 2, Call of Duty, Palworld, Terraria, Hunt: Showdown 1896): the icon is the game's own Steam client icon (Steam's community image server); Dota 2's is the emblem of its Steam logo, and Helldivers 2, Valheim and Hunt (whose client icons are 32 px or missing) use the top of their Steam library capsule. The artwork is each game's Steam store header image.
- **Fortnite**: Epic's key art from the Fortnite page of the Epic Games Store (fortnite.com refuses automated requests).
- **VALORANT**: the icon and artwork of playvalorant.com.
- **League of Legends**: the icon and share image of leagueoflegends.com.
- **Roblox**: the app icon and share image of roblox.com.
- **Minecraft** (and its snapshots): the icon and key art of minecraft.net.

## How it works

- **One read per game, whatever the number of servers.** A cron every 5 minutes reads the games that are due (each one every 15 minutes, only if someone follows it), and turns each new update into one row and one queued message per server channel and per DM.
- **Never twice.** One update per game and key, one delivery per update and place (both enforced by the database). The first read of a newly followed game only saves what is there; so does a read after more than 2 days without one. A post older than 7 days is never "new".
- **Never a flood.** At most 3 messages per channel and 5 per server in one run, 20 per server an hour; the rest follow in the next runs. Discord's rate limits are respected (a short `retry_after` is waited out, a long one waits for the next run, a global one stops the run). Each run stays under the free plan's 50 requests.
- **Cleaning up.** A deleted channel is forgotten and the server is told (in `/updates list` and on the website). After 3 refused posts in a row the bot asks Discord whether it is still in the server; if not, nothing is sent there and its settings are removed after 30 days. A person whose DMs are closed is paused until they use `/updates dm` again.
- **Re-sending the latest** (`/updates latest`, the dashboard): the cron keeps each game's last update message and when it dropped (`sources.last_post`, `last_post_at`, migration 0005). A game whose last update came before that is rebuilt from its source once (the same read and message code as the cron, without touching what counts as new), then kept. A re-send never touches `state`, `seen`, `updates` or `deliveries`. At most 20 web reads and 44 requests per re-send (the free plan allows 50), Discord's rate limits waited out for 20 seconds at most; whatever doesn't fit is named in the answer.
- **The gateway listener** (`src/gateway.js`): reactions only arrive over Discord's gateway, so ONE always-on Durable Object (SQLite-backed, the free plan's kind) keeps that connection: intents GUILDS + GUILD_MESSAGE_REACTIONS only (no privileged intent, never message content), heartbeats on the object's alarm, resume after a drop, identify again when Discord ends the session, a stop on a bad token or intents (tried again 6 hours later). The cron pokes it every 5 minutes, so it comes back if it ever died; `/health` shows it. It only looks at reactions on pickers (a set lookup), one member at a time. Free plan note: an always-on Durable Object uses about 11,000 of the 13,000 GB-s of Durable Object time the free plan gives an account a day, so it should be the only always-on one on that account.
- **The website** is served by the same Worker: a landing page, the game catalogue, the server dashboard (a compact grid of game tiles; a tap opens the game's channel, ping role, test, test ping and last update), the personal DM page (with **Test my DMs**) and "Your servers". The dashboard opens with a signed link (HMAC) that works for 30 minutes and only for that server or person, from `/updates web` and `/updates dm`, or from "Your servers" after signing in. The link sits after `#` in the address, so it is never sent to a server or in a referrer, and the page removes it from the address bar.
- **Sign in with Discord** (optional, off until `DISCORD_CLIENT_SECRET` is set): OAuth2 with a state value and PKCE, scopes `identify guilds`. Discord's access token is used once to read who you are and which servers you manage, then dropped. The session is a random value in a signed HttpOnly, SameSite=Lax (Secure on https) cookie; the database keeps only its SHA-256, for 7 days. Opening a server asks Discord again (with the bot) whether you still have Manage Server or Administrator there. The session API takes JSON only and refuses another site's Origin.

```
src/
  worker.js        routes: /interactions, /api/*, the website, the cron
  verify.js        Discord's Ed25519 signature check
  interactions.js  /updates, /games and /mysettings (every subcommand, menus, buttons, the DM buttons, autocomplete; who may use what)
  commands.js      the commands as registered with Discord (/updates: default_member_permissions = Manage Server; /games, /mysettings: everyone)
  dm.js            every DM goes through sendDm(): the "Stop these DMs" switch, mutes, the server's DM switch, the buttons under each DM
  help.js          the one source of truth: every command, option and setting (slash descriptions, /help, the website)
  server.js        the server switches (DMs from this server, pings in this server) and leaving a server
  gateway.js       the gateway listener (a Durable Object): the picker's reactions, the heal pass, the one-time repair
  panel.js         the game picker: its message, reactions → roles (one call, healed until they match), All games, the lock, DM me, repair, making channels and roles
  rq.js            the line for reaction calls (one per channel, 250 ms apart, 429s waited out)
  emoji.js         the picker's emoji (defaults, parsing, comparing)
  api-picker.js    the dashboard's game picker API
  api-web.js       web round 3: the dashboard's new controls (test DM, leave, reset, permissions, counts) and the member page's (picks, Ping me here, DM me, unmute)
  cleanup.js       leaving: what PatchPing made (made_items), deleted before it leaves
  auth.js          optional "Sign in with Discord" for the website
  checker.js       the cron: read, queue, send, clean up
  latest.js        /updates latest and the dashboard's Re-send latest: each game's last update again, marked as old
  sources.js       each kind of source (Fortnite, VALORANT, Steam, RSS, Minecraft, Roblox, League)
  embeds.js        the messages
  catalog.js       the game catalogue
  store.js         the database
  api.js           the website's API
  links.js         the signed website links
public/            the website (HTML, CSS, JS; no outside scripts), icons/ and art/ (the games' pictures)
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
4. **Deploy**: `npx wrangler deploy` (it also creates the gateway listener's Durable Object, from `[[migrations]] new_sqlite_classes = ["Gateway"]` in `wrangler.toml`). The listener connects at the next cron run (within 5 minutes); `/health` then shows `listener.connected: true`. Note the address (`https://game-update-bot.<you>.workers.dev`).
5. **Commands and endpoint**: create a git-ignored `SECRETS.txt` next to this README with two lines, `DISCORD_TOKEN=...` and `APP_ID=...`, then run `node scripts/register.mjs https://game-update-bot.<you>.workers.dev`. It registers `/updates` and sets the Interactions Endpoint URL (Discord checks the signature right away).
6. Open the address: the **Add to Discord** button is ready.
7. Optional, **the bot owner** (may make PatchPing leave any server it is in with `/updates leave`): add `OWNER_ID = "<your Discord user id>"` under `[vars]` in `wrangler.toml`.
8. Optional, **Sign in with Discord** on the website: Developer Portal → your application → **OAuth2** → **Redirects** → add `https://<your site>/auth/callback` (for PatchPing: `https://patchping.pages.dev/auth/callback`) and save; on the same page, **Client Secret** → **Reset Secret** → copy it, then `npx wrangler secret put DISCORD_CLIENT_SECRET` and paste it. Apply the new table first: `npx wrangler d1 migrations apply game-update-bot --remote`. Without the secret the sign-in button stays hidden and `/updates web` is the way in.

After changing the command (new options, who sees it), run `node scripts/register.mjs` again: Discord keeps the old version until then.

Local copy, with a pretend Discord and recorded game data (nothing is sent anywhere): `npm run dev`, then open the dashboard link it prints.

## Tests

```powershell
npm test                    # Node tests: signatures, every command, every source, the cron, links, the API, migrations
npm run check-site          # headless Chrome: every page (and every dashboard / member page section) at 1280 and 390 px, light and dark, screenshots in your temp folder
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
