// /updates: every subcommand, its permission check, and that every answer is ephemeral.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, ownerServer, G, G2, OWNER, MEMBER, CH1, CH2, CH3, VOICE, ROLE, ROLE_QUIET, MANAGE, NOTHING, ADMIN } from './kit/world.js';
import { COMMAND, COMMANDS } from '../src/commands.js';

const EPH = 64;
const opt = (name, value, type = 3) => ({ type, name, value });
const chanOpt = (id, type = 0) => ({ options: [opt('channel', id, 7)], resolved: { channels: { [id]: { id, type, name: 'c' } } } });
const isEphemeral = (r) => r.json.type === 5 ? (r.json.data.flags & EPH) === EPH : r.json.type === 4 ? (r.json.data.flags & EPH) === EPH : true;
const content = (w, r) => (r.json.type === 5 ? w.lastEdit().content : r.json.data.content);

describe('the command definition', () => {
  test('one /updates command with its fifteen subcommands, usable in servers and DMs; /games for everyone', () => {
    assert.equal(COMMAND.name, 'updates');
    assert.deepEqual(COMMAND.options.map((o) => o.name), ['setup', 'games', 'add', 'channel', 'ping', 'test', 'latest', 'panel', 'picks', 'server', 'list', 'web', 'leave', 'dm', 'help']);
    assert.deepEqual(COMMANDS.map((c) => c.name), ['updates', 'games', 'mysettings', 'help']);
    for (const c of COMMANDS.slice(1)) { // /games and (08/12) /mysettings: every member sees them, anywhere
      assert.equal(c.default_member_permissions, undefined, `/${c.name}: every member sees it`);
      assert.deepEqual(c.contexts, [0, 1, 2]);
      assert.deepEqual(c.integration_types, [0, 1]);
      assert.ok(c.description.length <= 100);
    }
    assert.equal(COMMANDS[1].options, undefined, '/games: no options');
    const dms = COMMANDS[2].options; // /mysettings dms:on|off (optional)
    assert.deepEqual(dms.map((o) => [o.name, o.type, !!o.required, o.choices.map((c) => c.value)]), [['dms', 3, false, ['on', 'off']], ['pings', 3, false, ['on', 'off']]]);
    assert.ok(dms[0].description.length <= 100);
    assert.deepEqual(COMMAND.options.find((s) => s.name === 'panel').options.map((o) => o.name), ['channel', 'lock', 'dm', 'ping_all', 'button', 'staff', 'repair', 'create']);
    assert.deepEqual(COMMAND.options.find((s) => s.name === 'setup').options.map((o) => o.name), ['channel', 'create', 'category']);
    assert.deepEqual(COMMAND.options.find((s) => s.name === 'ping').options.map((o) => o.name), ['game', 'role', 'make']);
    assert.deepEqual(COMMAND.contexts, [0, 1, 2]);
    assert.deepEqual(COMMAND.integration_types, [0, 1]);
    assert.equal(COMMAND.default_member_permissions, '32', '05/12: hidden in servers for members without Manage Server');
    const test = COMMAND.options.find((s) => s.name === 'test');
    assert.deepEqual(test.options.map((o) => [o.name, o.type]), [['game', 3], ['ping', 5], ['where', 3]]);
    assert.deepEqual(test.options[2].choices.map((c) => c.value), ['channel', 'dm']);
    for (const s of COMMAND.options) {
      assert.ok(s.description.length <= 100 && s.name.length <= 32);
      let optional = false;
      for (const o of s.options || []) { assert.ok(o.description.length <= 100); if (!o.required) optional = true; else assert.ok(!optional, 'required options come first'); }
    }
  });
});

describe('permissions and ephemeral answers', () => {
  // 05/12, the owner: in a server nobody but its admins can use the bot, for anything
  const ALL = [
    ['setup', []], ['games', []], ['add', [opt('steam', '892970')]], ['channel', [opt('game', 'cs2')]], ['ping', [opt('game', 'cs2')]],
    ['test', []], ['test', [opt('game', 'fortnite'), opt('ping', true, 5)]], ['test', [opt('where', 'dm')]], ['list', []], ['web', []],
    ['dm', []], ['dm', [opt('game', 'cs2')]], ['help', []], ['latest', []], ['latest', [opt('game', 'cs2'), opt('ping', true, 5), opt('where', 'here')]],
  ];
  const snapshot = (w) => JSON.stringify(['guilds', 'subs', 'dm_users', 'dm_subs', 'sources', 'cooldowns'].map((t) => w.rows(`SELECT * FROM ${t}`)));
  for (const [sub, options] of ALL) {
    test(`a member without Manage Server: /updates ${sub} ${options.map((o) => o.name).join(' ')} is refused, nothing changes`, async () => {
      const w = await world();
      await ownerServer(w);
      const before = snapshot(w), msgs = w.discord.messages.length, edits = w.discord.edits.length;
      const r = await w.cmd(sub, options, { user: MEMBER, perms: NOTHING });
      assert.equal(r.json.type, 4);
      assert.ok(isEphemeral(r));
      assert.match(r.json.data.content, /managed by this server's admins/);
      assert.match(r.json.data.content, /\/updates dm/, 'tells them where they can get updates');
      assert.equal(snapshot(w), before, 'nothing saved');
      assert.equal(w.discord.messages.length, msgs, 'nothing posted');
      assert.equal(w.discord.edits.length, edits);
    });
  }
  test('the permission matrix: nothing / Manage Server / Administrator, in a server and in DMs', async () => {
    const w = await world();
    await ownerServer(w);
    const cases = [
      // [where, perms, sub, options, allowed]
      ['server', NOTHING, 'games', [], false], ['server', MANAGE, 'games', [], true], ['server', ADMIN, 'games', [], true],
      ['server', String(0x400 | 0x800), 'list', [], false], ['server', MANAGE, 'list', [], true], ['server', ADMIN, 'help', [], true],
      ['server', NOTHING, 'help', [], false], ['server', MANAGE, 'dm', [], true], ['server', NOTHING, 'dm', [], false],
      ['dm', null, 'dm', [], true], ['dm', null, 'help', [], true], ['dm', null, 'games', [], false], ['dm', null, 'list', [], false],
    ];
    for (const [where, perms, sub, options, allowed] of cases) {
      const r = await w.cmd(sub, options, where === 'dm' ? { guild: null, user: MEMBER } : { user: MEMBER, perms });
      const text = r.json.data?.content || '';
      const refused = /managed by this server's admins|works in a server, for its admins/.test(text);
      assert.equal(!refused, allowed, `${where} ${perms} /updates ${sub}: ${text.slice(0, 80)}`);
    }
  });
  test("a member pressing an admin's old menus and buttons: refused privately, the message is never changed", async () => {
    const w = await world();
    await ownerServer(w);
    const before = snapshot(w), msgs = w.discord.messages.length;
    // (08/12: a person's OWN DM games menu "d:..." and the test DM button are theirs in a server too: /mysettings)
    for (const [cid, values] of [['g:cat:0', ['rust']], ['g:own:0', []], ['zzz', []]]) {
      const r = await w.post(w.payload({ type: 3, custom_id: cid, values, user: MEMBER, perms: NOTHING, message: { components: [] } }));
      assert.equal(r.json.type, 4, `${cid}: a new private answer, never an edit (type 7) of the admin's message`);
      assert.ok(isEphemeral(r));
      assert.match(r.json.data.content, /managed by this server's admins/);
    }
    assert.equal(snapshot(w), before);
    assert.equal(w.discord.messages.length, msgs, 'no test DM either');
  });
  test('autocomplete for a member: nothing (no server games, no Steam search)', async () => {
    const w = await world();
    await ownerServer(w);
    w.net.calls.length = 0;
    for (const [sub, name] of [['channel', 'game'], ['test', 'game'], ['dm', 'game'], ['add', 'steam']]) {
      const r = await w.auto(sub, [{ type: 3, name, value: 'va', focused: true }], { user: MEMBER, perms: NOTHING });
      assert.deepEqual(r.json, { type: 8, data: { choices: [] } }, sub);
    }
    assert.equal(w.net.calls.length, 0);
  });
  test('Administrator counts as Manage Server', async () => {
    const w = await world();
    const r = await w.cmd('games', [], { perms: ADMIN });
    assert.ok(r.json.data.components.length >= 1);
  });
  for (const [sub, options] of [['dm', []], ['help', []], ['test', [opt('where', 'dm')]], ['latest', []]]) {
    test(`in DMs with the bot, /updates ${sub} ${options.map((o) => o.value).join(' ')} is for everyone, and ephemeral`, async () => {
      const w = await world();
      const r = await w.cmd(sub, options, { guild: null, user: MEMBER });
      assert.ok([4, 5].includes(r.json.type));
      assert.ok(isEphemeral(r));
      assert.doesNotMatch(content(w, r), /managed by this server's admins|works in a server, for its admins/);
    });
  }
  test('every answer of every subcommand is ephemeral', async () => {
    const w = await world();
    await ownerServer(w);
    for (const [sub, options] of [['setup', []], ['games', []], ['add', [opt('steam', 'valheim')]], ['channel', [opt('game', 'cs2')]], ['ping', [opt('game', 'cs2')]], ['test', []], ['list', []], ['web', []], ['dm', []], ['help', []], ['latest', []]]) {
      const r = await w.cmd(sub, options);
      assert.ok([4, 5].includes(r.json.type), sub);
      assert.ok(isEphemeral(r), `${sub} is ephemeral`);
      if (r.json.type === 4) assert.deepEqual(r.json.data.allowed_mentions, { parse: [] }, `${sub} never pings`);
    }
  });
  test('server commands in a DM point to /updates dm', async () => {
    const w = await world();
    const r = await w.cmd('setup', [], { guild: null });
    assert.match(r.json.data.content, /works in a server/);
    assert.ok(isEphemeral(r));
  });
  test('a server where only the user installed the app: asks to add the bot', async () => {
    const w = await world();
    const r = await w.cmd('games', [], { installed: false });
    assert.match(r.json.data.content, /isn't in this server yet/);
    // 05/12: the invite is a button (with this server picked), no longer a raw link in the text
    const url = r.json.data.components[0].components[0].url;
    assert.match(url, /discord\.com\/oauth2\/authorize\?client_id=/);
    assert.match(url, /guild_id=\d+&disable_guild_select=true/);
  });
});

describe('/updates setup', () => {
  test('defaults to this channel, posts a confirmation there, shows the game menus', async () => {
    const w = await world();
    const r = await w.cmd('setup', []);
    assert.equal(r.json.type, 5);
    assert.equal(w.discord.messages[0].channel, CH1);
    assert.equal(w.rows('SELECT channel_id FROM guilds WHERE id = ?', G)[0].channel_id, CH1);
    const e = w.lastEdit();
    assert.match(e.content, new RegExp(`<#${CH1}>`));
    assert.equal(e.components[0].components[0].custom_id, 'g:cat:0');
    assert.equal(e.components[0].components[0].options.length, 25);
  });
  test('a picked channel; a voice channel is refused', async () => {
    const w = await world();
    await w.cmd('setup', ...[[]].concat([]), {});
    const r = await w.post(w.payload({ sub: 'setup', ...chanOpt(CH3, 5) }));
    assert.equal(r.json.type, 5);
    assert.equal(w.rows('SELECT channel_id FROM guilds WHERE id = ?', G)[0].channel_id, CH3);
    const v = await w.post(w.payload({ sub: 'setup', ...chanOpt(VOICE, 2) }));
    assert.match(v.json.data.content, /text or announcement channel/);
  });
  test("a channel the bot can't post in is not saved, and says why", async () => {
    const w = await world();
    w.discord.refuse.set(CH2, 50013);
    await w.post(w.payload({ sub: 'setup', ...chanOpt(CH2) }));
    assert.match(w.lastEdit().content, /can't post in .*Send Messages/s);
    assert.equal(w.rows('SELECT * FROM guilds').length, 0);
  });
});

describe('/updates games (select menus)', () => {
  test('picking games turns them on; unpicking turns them off; other groups stay', async () => {
    const w = await world();
    await w.cmd('setup', []);
    let r = await w.select('g:cat:0', ['fortnite', 'rust']);
    assert.equal(r.json.type, 7);
    assert.deepEqual(w.rows('SELECT source_id FROM subs WHERE enabled = 1 ORDER BY source_id').map((x) => x.source_id), ['fortnite', 'rust']);
    const opts = r.json.data.components[0].components[0].options;
    assert.deepEqual(opts.filter((o) => o.default).map((o) => o.value), ['fortnite', 'rust']);
    assert.match(r.json.data.content, /Fortnite, Rust/);
    r = await w.select('g:cat:0', ['rust']);
    assert.deepEqual(w.rows('SELECT source_id FROM subs WHERE enabled = 1').map((x) => x.source_id), ['rust']);
    // the catalogue rows exist for games someone turned on (they get read from now on)
    assert.ok(w.rows("SELECT id FROM sources WHERE id = 'rust'").length === 1);
  });
  test('a member can not use the menu', async () => {
    const w = await world();
    await w.cmd('setup', []);
    const r = await w.select('g:cat:0', ['fortnite'], { user: MEMBER, perms: NOTHING });
    assert.match(r.json.data.content, /Manage Server/);
    assert.equal(r.json.type, 4);
    assert.equal(w.rows('SELECT * FROM subs').length, 0);
  });
  test('/updates games with no channel yet uses this channel', async () => {
    const w = await world();
    const r = await w.cmd('games', []);
    assert.match(r.json.data.content, new RegExp(`<#${CH1}>`));
  });
  test('an old or odd menu id is answered politely', async () => {
    const w = await world();
    const r = await w.select('zzz', []);
    assert.match(r.json.data.content, /out of date/);
  });
});

describe('/updates add', () => {
  test('a Steam game by name: searched, primed (nothing old posted), turned on', async () => {
    const w = await world();
    await w.cmd('setup', []);
    w.discord.messages.length = 0;
    const r = await w.cmd('add', [opt('steam', 'Valheim')]);
    assert.equal(r.json.type, 5);
    // Valheim is in the catalogue: the catalogue entry is used (one source for everyone)
    assert.match(w.lastEdit().content, /Valheim\*\* is on.*catalogue/s);
    assert.equal(w.rows("SELECT enabled FROM subs WHERE source_id = 'valheim'")[0].enabled, 1);
  });
  test('a Steam game by app id that is not in the catalogue', async () => {
    const w = await world();
    await w.cmd('setup', []);
    w.net.apps[620] = { 620: { success: true, data: { type: 'game', name: 'Portal 2' } } };
    w.net.steam['620'] = { appnews: { newsitems: [{ gid: '5', title: 'Portal 2 Update', date: 1764000000, tags: ['patchnotes'], url: 'https://store.steampowered.com/news/5' }] } };
    await w.cmd('add', [opt('steam', 'https://store.steampowered.com/app/620/Portal_2/'), opt('only', 'patch')]);
    assert.match(w.lastEdit().content, /Portal 2\*\* is on.*only new posts/s);
    const s = w.rows("SELECT * FROM sources WHERE id = 'steam:620'")[0];
    assert.equal(s.primed, 1);
    assert.deepEqual(JSON.parse(s.seen), ['n:5']);
    assert.equal(w.discord.messages.length, 1, 'only the setup message: nothing old posted');
    // all official news is another source
    await w.cmd('add', [opt('steam', '620'), opt('only', 'all')]);
    assert.ok(w.rows("SELECT id FROM sources WHERE id = 'steam:620:all'").length === 1);
  });
  test('an RSS feed, with a word filter and a name', async () => {
    const w = await world();
    await w.cmd('setup', []);
    await w.cmd('add', [opt('feed', 'https://store.steampowered.com/feeds/news/app/892970/'), opt('name', 'Valheim blog'), opt('filter', 'hotfix')]);
    assert.match(w.lastEdit().content, /Valheim blog\*\* is on/);
    const s = w.rows("SELECT * FROM sources WHERE kind = 'rss'")[0];
    assert.equal(JSON.parse(s.config).match, 'hotfix');
    assert.equal(JSON.parse(s.seen).length, 2);
  });
  test('wrong input is explained', async () => {
    const w = await world();
    await w.cmd('setup', []);
    assert.match((await w.cmd('add', [])).json.data.content, /either/);
    assert.match((await w.cmd('add', [opt('steam', '1'), opt('feed', 'https://x.example/f')])).json.data.content, /either/);
    await w.cmd('add', [opt('feed', 'http://localhost/feed')]);
    assert.match(w.lastEdit().content, /doesn't look right/);
    await w.cmd('add', [opt('feed', 'https://nothing.example/feed')]);
    assert.match(w.lastEdit().content, /couldn't be read/);
    w.net.feeds['https://page.example/'] = '<html><body>Not a feed</body></html>';
    await w.cmd('add', [opt('feed', 'https://page.example/')]);
    assert.match(w.lastEdit().content, /isn't an RSS or Atom feed/);
    await w.cmd('add', [opt('steam', '999999')]);
    assert.match(w.lastEdit().content, /Steam has no app 999999/);
    await w.cmd('add', [opt('steam', 'no such game')]);
    assert.match(w.lastEdit().content, /found no game/);
    assert.equal(w.rows("SELECT * FROM sources WHERE id LIKE 'steam:%' OR id LIKE 'rss:%'").length, 0);
  });
  test('at most 25 added games per server', async () => {
    const w = await world();
    await w.cmd('setup', []);
    for (let n = 0; n < 25; n++) w.db.db.prepare('INSERT INTO subs (guild_id, source_id, enabled, created_at, updated_at) VALUES (?, ?, 1, 0, 0)').run(G, 'rss:' + n);
    const r = await w.cmd('add', [opt('feed', 'https://store.steampowered.com/feeds/news/app/892970/')]);
    assert.match(r.json.data.content, /already has 25/);
  });
});

describe('/updates channel and /updates ping', () => {
  test('a game gets its own channel (and is turned on); empty goes back to the server channel', async () => {
    const w = await world();
    await ownerServer(w);
    let r = await w.post(w.payload({ sub: 'channel', options: [opt('game', 'rust'), opt('channel', CH2, 7)], resolved: { channels: { [CH2]: { id: CH2, type: 0 } } } }));
    assert.match(r.json.data.content, new RegExp(`Rust\\*\\* updates now go to <#${CH2}>`));
    assert.deepEqual(w.rows("SELECT enabled, channel_id FROM subs WHERE source_id = 'rust'")[0], { enabled: 1, channel_id: CH2 });
    r = await w.cmd('channel', [opt('game', 'rust')]);
    assert.match(r.json.data.content, /server's update channel again/);
    assert.equal(w.rows("SELECT channel_id FROM subs WHERE source_id = 'rust'")[0].channel_id, null);
    assert.match((await w.cmd('channel', [opt('game', 'nope')])).json.data.content, /Pick a game/);
  });
  test('a role ping; @everyone and bot roles refused; a role nobody can mention gets a warning', async () => {
    const w = await world();
    await ownerServer(w);
    const role = (id, extra = {}) => ({ options: [opt('game', 'fortnite'), opt('role', id, 8)], resolved: { roles: { [id]: { id, name: 'r', mentionable: true, ...extra } } } });
    let r = await w.post(w.payload({ sub: 'ping', ...role(ROLE) }));
    assert.match(r.json.data.content, new RegExp(`mention <@&${ROLE}>`));
    assert.doesNotMatch(r.json.data.content, /silent/);
    assert.equal(w.rows("SELECT role_id FROM subs WHERE source_id = 'fortnite'")[0].role_id, ROLE);
    r = await w.post(w.payload({ sub: 'ping', ...role(ROLE_QUIET, { mentionable: false }) }));
    assert.match(r.json.data.content, /silent/);
    r = await w.post(w.payload({ sub: 'ping', ...role(ROLE_QUIET, { mentionable: false }), appPerms: String(19456 + 131072) }));
    assert.doesNotMatch(r.json.data.content, /silent/);
    assert.match((await w.post(w.payload({ sub: 'ping', ...role(G) }))).json.data.content, /not @everyone/);
    assert.match((await w.post(w.payload({ sub: 'ping', ...role('600000000000000009', { managed: true }) }))).json.data.content, /bot or integration/);
    r = await w.cmd('ping', [opt('game', 'fortnite')]);
    assert.match(r.json.data.content, /No ping/);
    assert.equal(w.rows("SELECT role_id FROM subs WHERE source_id = 'fortnite'")[0].role_id, null);
  });
});

describe('/updates test, list, web, help', () => {
  test('test: a sample for a game in its channel, then a 30-second wait', async () => {
    const w = await world();
    await ownerServer(w);
    w.discord.messages.length = 0;
    await w.cmd('test', [opt('game', 'fortnite')]);
    assert.equal(w.discord.messages.length, 1);
    assert.match(w.discord.messages[0].embeds[0].title, /TEST .*Fortnite/);
    assert.deepEqual(w.discord.messages[0].allowed_mentions, { parse: [] });
    assert.match(w.lastEdit().content, /Test sent/);
    const again = await w.cmd('test', []);
    assert.match(again.json.data.content, /30 seconds/);
    assert.equal(w.discord.messages.length, 1);
  });
  test('test: without a channel', async () => {
    const w = await world();
    w.db.db.prepare('INSERT INTO guilds (id, created_at, updated_at) VALUES (?, 0, 0)').run(G);
    const r = await w.cmd('test', [], { channelType: 2 });
    assert.match(r.json.data.content, /Pick an update channel/);
  });
  test('test: a refused post says why', async () => {
    const w = await world();
    await ownerServer(w);
    w.discord.refuse.set(CH1, 50001);
    await w.cmd('test', []);
    assert.match(w.lastEdit().content, /couldn't be posted.*View Channel/);
  });
  test('list: channels, games, pings, problems; members get nothing', async () => {
    const w = await world();
    await ownerServer(w);
    w.db.db.prepare("INSERT INTO failures (guild_id, error, at) VALUES (?, 'Couldn''t post in <#1>', ?)").run(G, Date.now());
    const m = await w.cmd('list', []);
    assert.match(m.json.data.content, /Games on \(4\)/);
    assert.match(m.json.data.content, /Recent problems/);
    const p = await w.cmd('list', [], { user: MEMBER, perms: NOTHING });
    assert.doesNotMatch(p.json.data.content, /Recent problems|Games on/);
    const empty = await world();
    assert.match((await empty.cmd('list', [], { perms: MANAGE })).json.data.content, /Nothing set up/);
  });
  test('web: a private link button for this server', async () => {
    const w = await world();
    await ownerServer(w);
    const r = await w.cmd('web', []);
    const b = r.json.data.components[0].components[0];
    assert.equal(b.style, 5);
    assert.match(b.url, /^https:\/\/gub\.example\/manage#t=v1\./);
    assert.match(r.json.data.content, /30 minutes/);
    const token = new URL(b.url).hash.slice(3);
    assert.equal((await w.api('/api/manage', { token })).json.guild.id, G);
  });
  test('web: without LINK_SECRET it says so', async () => {
    const w = await world();
    delete w.env.LINK_SECRET;
    assert.match((await w.cmd('web', [])).json.data.content, /LINK_SECRET/);
  });
  test('help works in DMs', async () => {
    const w = await world();
    const r = await w.cmd('help', [], { guild: null });
    assert.match(r.json.data.content, /\/updates setup/);
    assert.ok(r.json.data.content.length <= 2000, 'Discord refuses a message over 2000 characters');
  });
});

describe('/updates dm', () => {
  test('toggle one game, in DMs (anyone) or in a server (its admins)', async () => {
    const w = await world();
    let r = await w.cmd('dm', [opt('game', 'cs2')], { guild: null, user: MEMBER });
    assert.match(r.json.data.content, /You'll get \*\*Counter-Strike 2\*\*/);
    assert.deepEqual(w.rows('SELECT user_id, source_id FROM dm_subs'), [{ user_id: MEMBER, source_id: 'cs2' }]);
    r = await w.cmd('dm', [opt('game', 'cs2')], { guild: null, user: MEMBER });
    assert.match(r.json.data.content, /No more/);
    assert.equal(w.rows('SELECT * FROM dm_subs').length, 0);
    r = await w.cmd('dm', [opt('game', 'cs2')], { user: OWNER, perms: MANAGE });
    assert.deepEqual(w.rows('SELECT user_id, source_id FROM dm_subs'), [{ user_id: OWNER, source_id: 'cs2' }]);
  });
  test('no game: menus + a personal page link + a test DM button; the menu saves; the link opens the personal page', async () => {
    const w = await world();
    const r = await w.cmd('dm', [], { guild: null, user: MEMBER });
    const rows = r.json.data.components;
    assert.equal(rows[0].components[0].custom_id, 'd:cat:0');
    const link = rows[rows.length - 1].components[0];
    assert.match(link.url, /\/me#t=v1\./);
    assert.equal(rows[rows.length - 1].components[1].custom_id, 'dmtest');
    const s = await w.select('d:cat:0', ['valorant', 'deadlock'], { guild: null, user: MEMBER, message: { components: rows } });
    assert.equal(s.json.type, 7);
    assert.deepEqual(w.rows('SELECT source_id FROM dm_subs ORDER BY source_id').map((x) => x.source_id), ['deadlock', 'valorant']);
    assert.equal(s.json.data.components[s.json.data.components.length - 1].components[0].url, link.url, 'the page button stays');
    const token = new URL(link.url).hash.slice(3);
    const me = await w.api('/api/me', { token });
    assert.equal(me.json.user.id, MEMBER);
    assert.deepEqual(me.json.games.filter((g) => g.enabled).map((g) => g.id).sort(), ['deadlock', 'valorant']);
  });
  test('using /updates dm again lifts a DM pause', async () => {
    const w = await world();
    w.db.db.prepare('INSERT INTO dm_users (user_id, blocked_at, created_at) VALUES (?, 1, 0)').run(MEMBER);
    await w.cmd('dm', [], { guild: null, user: MEMBER });
    assert.equal(w.rows('SELECT blocked_at FROM dm_users')[0].blocked_at, null);
  });
  test("in a server, its admins can follow that server's added games in their DMs too", async () => {
    const w = await world();
    await w.cmd('setup', []);
    await w.cmd('add', [opt('feed', 'https://store.steampowered.com/feeds/news/app/892970/'), opt('name', 'Valheim blog')]);
    const id = w.rows("SELECT id FROM sources WHERE kind = 'rss'")[0].id;
    const r = await w.cmd('dm', [opt('game', id)], { user: OWNER, perms: MANAGE });
    assert.match(r.json.data.content, /Valheim blog/);
    const elsewhere = await w.cmd('dm', [], { guild: null, user: FRIEND_ID });
    assert.ok(!JSON.stringify(elsewhere.json.data.components).includes(id), "not offered outside that server to someone who doesn't follow it");
  });
});
const FRIEND_ID = '200000000000000005';

describe('/updates test: ping:True and where:dm', () => {
  const roleOpt = (id, extra = {}) => ({ options: [opt('game', 'fortnite'), opt('role', id, 8)], resolved: { roles: { [id]: { id, name: 'r', mentionable: true, ...extra } } } });
  test("ping:True with a ping role: the test really mentions it (and only it), and says so", async () => {
    const w = await world();
    await ownerServer(w);
    await w.post(w.payload({ sub: 'ping', ...roleOpt(ROLE) }));
    w.discord.messages.length = 0;
    await w.cmd('test', [opt('game', 'fortnite'), opt('ping', true, 5)]);
    const m = w.discord.messages[0];
    assert.equal(m.channel, CH1);
    assert.equal(m.content, `<@&${ROLE}> (test ping)`);
    assert.deepEqual(m.allowed_mentions, { roles: [ROLE] });
    assert.match(m.embeds[0].title, /TEST .*Fortnite/);
    assert.match(w.lastEdit().content, new RegExp(`Test sent.*mentioned <@&${ROLE}>`, 's'));
    assert.doesNotMatch(w.lastEdit().content, /may not notify/);
  });
  test('ping:True with a role nobody can mention: sent, with a warning', async () => {
    const w = await world();
    await ownerServer(w);
    await w.post(w.payload({ sub: 'ping', ...roleOpt(ROLE_QUIET, { mentionable: false }) }));
    await w.cmd('test', [opt('game', 'fortnite'), opt('ping', true, 5)]);
    assert.match(w.lastEdit().content, /may not notify/);
    // the bot may mention every role: no warning
    await w.db.db.prepare('DELETE FROM cooldowns').run();
    await w.cmd('test', [opt('game', 'fortnite'), opt('ping', true, 5)], { appPerms: String(19456 + 131072) });
    assert.doesNotMatch(w.lastEdit().content, /may not notify/);
  });
  test('ping:True without a ping role: no mention, it says none is set', async () => {
    const w = await world();
    await ownerServer(w);
    w.discord.messages.length = 0;
    await w.cmd('test', [opt('game', 'valorant'), opt('ping', true, 5)]);
    const m = w.discord.messages[0];
    assert.equal(m.content, undefined);
    assert.deepEqual(m.allowed_mentions, { parse: [] });
    assert.match(w.lastEdit().content, /No ping role is set for VALORANT.*\/updates ping/s);
  });
  test('ping:True: a deleted role is not mentioned; no game asks for one', async () => {
    const w = await world();
    await ownerServer(w);
    await w.post(w.payload({ sub: 'ping', ...roleOpt('600000000000000077') }));
    w.discord.messages.length = 0;
    await w.cmd('test', [opt('game', 'fortnite'), opt('ping', true, 5)]);
    assert.equal(w.discord.messages[0].content, undefined);
    assert.match(w.lastEdit().content, /no longer exists/);
    const r = await w.cmd('test', [opt('ping', true, 5)]);
    assert.match(r.json.data.content, /Add `game:`/);
  });
  test('test messages show the real game icon (catalogue) or Steam\'s image (added Steam games)', async () => {
    const w = await world();
    await ownerServer(w);
    w.discord.messages.length = 0;
    await w.cmd('test', [opt('game', 'valorant')]);
    assert.equal(w.discord.messages[0].embeds[0].thumbnail.url, 'https://gub.example/icons/valorant.png');
    w.net.apps[620] = { 620: { success: true, data: { type: 'game', name: 'Portal 2' } } };
    w.net.steam['620'] = { appnews: { newsitems: [] } };
    await w.cmd('add', [opt('steam', '620')]);
    await w.db.db.prepare('DELETE FROM cooldowns').run();
    await w.cmd('test', [opt('game', 'steam:620')]);
    assert.equal(w.discord.messages.at(-1).embeds[0].thumbnail.url, 'https://shared.steamstatic.com/store_item_assets/steam/apps/620/header.jpg');
  });
  test('where:dm sends a labelled test DM to the person who asked, remembers the DM, lifts a pause; 30 s between', async () => {
    const w = await world();
    w.db.db.prepare('INSERT INTO dm_users (user_id, blocked_at, created_at) VALUES (?, 1, 0)').run(MEMBER);
    const r = await w.cmd('test', [opt('where', 'dm'), opt('game', 'cs2')], { guild: null, user: MEMBER });
    assert.equal(r.json.type, 5);
    const m = w.discord.messages.at(-1);
    assert.equal(m.dmUser, MEMBER);
    assert.match(m.content, /This is a test DM from PatchPing/);
    assert.match(m.embeds[0].title, /TEST .*CS2/);
    assert.equal(m.embeds[0].thumbnail.url, 'https://gub.example/icons/cs2.png');
    assert.match(w.lastEdit().content, /Test DM sent/);
    assert.deepEqual(w.rows('SELECT dm_channel_id, blocked_at FROM dm_users')[0], { dm_channel_id: m.channel, blocked_at: null });
    const again = await w.cmd('test', [opt('where', 'dm')], { guild: null, user: MEMBER });
    assert.match(again.json.data.content, /30 seconds/);
  });
  test('where:dm with closed DMs: says why and how to fix it', async () => {
    const w = await world();
    w.discord.closedDms.add(MEMBER);
    await w.cmd('test', [opt('where', 'dm')], { guild: null, user: MEMBER });
    assert.match(w.lastEdit().content, /❌ Discord refused the DM: your DMs are closed.*add PatchPing to your apps/s);
    assert.equal(w.discord.messages.length, 0);
  });
  test('an admin in a server: where:dm goes to their own DMs, not the channel; the "Send me a test DM" button too', async () => {
    const w = await world();
    await ownerServer(w);
    w.discord.messages.length = 0;
    await w.cmd('test', [opt('where', 'dm')]);
    assert.equal(w.discord.messages[0].dmUser, OWNER);
    w.db.db.prepare('DELETE FROM cooldowns').run();
    const b = await w.post(w.payload({ type: 3, custom_id: 'dmtest', guild: null, user: MEMBER }));
    assert.equal(b.json.type, 5);
    assert.ok(isEphemeral(b));
    assert.equal(w.discord.messages.at(-1).dmUser, MEMBER);
  });
  test('in DMs, a channel test points to the server', async () => {
    const w = await world();
    const r = await w.cmd('test', [], { guild: null, user: MEMBER });
    assert.match(r.json.data.content, /works in a server/);
  });
});

describe('autocomplete', () => {
  test('Steam games from the store search, catalogue games marked', async () => {
    const w = await world();
    const r = await w.auto('add', [{ type: 3, name: 'steam', value: 'valheim', focused: true }]);
    assert.equal(r.json.type, 8);
    assert.ok(r.json.data.choices.some((c) => c.value === '892970' && /catalogue/.test(c.name)));
    const n = await w.auto('add', [{ type: 3, name: 'steam', value: '620', focused: true }]);
    assert.equal(n.json.data.choices[0].value, '620');
    const e = await w.auto('add', [{ type: 3, name: 'steam', value: '', focused: true }]);
    assert.ok(e.json.data.choices.length > 5);
  });
  test('games: the server games, turned-on ones first, filtered by what is typed', async () => {
    const w = await world();
    await ownerServer(w);
    const r = await w.auto('channel', [{ type: 3, name: 'game', value: '', focused: true }]);
    assert.deepEqual(r.json.data.choices.slice(0, 4).map((c) => c.value).sort(), ['cs2', 'deadlock', 'fortnite', 'valorant']);
    const f = await w.auto('ping', [{ type: 3, name: 'game', value: 'mine', focused: true }]);
    assert.deepEqual(f.json.data.choices.map((c) => c.value).sort(), ['minecraft', 'minecraft-snapshots']);
    const d = await w.auto('dm', [{ type: 3, name: 'game', value: 'deadl', focused: true }], { guild: null });
    assert.deepEqual(d.json.data.choices.map((c) => c.value), ['deadlock']);
  });
});
