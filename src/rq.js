// Discord lets a bot add or remove reactions about once every 250 ms per channel. The game picker can need many at
// once (the bot's own reactions on a new picker, a member's reactions tidied after a swap to "All"), so they wait in
// a line per channel: one at a time, at least `gap` apart. A 429 is waited out for as long as Discord says, then
// the same call is tried again (a few times at most): no fighting, nothing dropped.
import { sleep as realSleep } from './util.js';
import { emojiPath } from './emoji.js';

export class ReactionQueue {
  constructor(dc, { gap = 260, sleep = realSleep, now = () => Date.now(), tries = 4 } = {}) {
    this.dc = dc; this.gap = gap; this.sleep = sleep; this.now = now; this.tries = tries;
    this.lines = new Map(); // channel → the end of its line (a promise)
    this.last = new Map(); // channel → when its last call went out
    this.sent = 0; this.waited429 = 0;
  }
  // one reaction call, in its channel's line → Discord's answer
  push(channel, method, path) {
    const prev = this.lines.get(channel) || Promise.resolve();
    const p = prev.then(() => this.run(channel, method, path));
    const end = p.then(() => {}, () => {});
    this.lines.set(channel, end);
    end.then(() => { if (this.lines.get(channel) === end) this.lines.delete(channel); });
    return p;
  }
  async run(channel, method, path) {
    for (let n = 0; ; n++) {
      const wait = (this.last.get(channel) ?? -Infinity) + this.gap - this.now();
      if (wait > 0) await this.sleep(wait);
      this.last.set(channel, this.now());
      this.sent++;
      const r = await this.dc(method, path);
      if (r.status === 429 && n + 1 < this.tries) { this.waited429++; await this.sleep(Math.max(r.retryAfter || 1000, this.gap)); continue; }
      return r;
    }
  }
  // every line empty
  async idle() { while (this.lines.size) await Promise.all([...this.lines.values()]); }
  addOwn(channel, message, emoji) { return this.push(channel, 'PUT', `/channels/${channel}/messages/${message}/reactions/${emojiPath(emoji)}/@me`); }
  removeOwn(channel, message, emoji) { return this.push(channel, 'DELETE', `/channels/${channel}/messages/${message}/reactions/${emojiPath(emoji)}/@me`); }
  removeUser(channel, message, emoji, user) { return this.push(channel, 'DELETE', `/channels/${channel}/messages/${message}/reactions/${emojiPath(emoji)}/${user}`); }
  clearEmoji(channel, message, emoji) { return this.push(channel, 'DELETE', `/channels/${channel}/messages/${message}/reactions/${emojiPath(emoji)}`); }
}
