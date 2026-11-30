'use strict';

/**
 * My Assistant - TTD release dates and countdowns.
 *
 * Fetches two public TTD sources (no cookies or user data are sent): the
 * "Latest Updates" list on the booking site's dashboard, and release
 * announcements on news.tirumala.org, which often list a month's schedule
 * earlier. Reads the dates and times out of them and keeps the result in
 * chrome.storage.local under `releases`:
 *
 *   { checkedAt, events: [{ id, title, kind: 'opens' | 'closes', at, booking, link }] }
 *
 * Called by the full page while it is on screen, and by the background script
 * only when notifications are on (alerts.js).
 */

(function () {
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  // Full names and the short forms TTD uses ("Oct.", "Sept").
  const MONTH = '(january|february|march|april|may|june|july|august|september|october|november|december|' +
    'jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\\b\\.?';
  const UPDATES_URL = 'https://ttdevasthanams.ap.gov.in/cms/api/universal-latest-updates?populate=*';
  const DASHBOARD_URL = 'https://ttdevasthanams.ap.gov.in/home/dashboard';
  const NEWS_URL = 'https://news.tirumala.org/wp-json/wp/v2/posts' +
    '?search=quota&orderby=date&per_page=12&_fields=date,link,title,content';
  const CHECK_EVERY_MS = 3 * 3600000;
  const FETCH_TIMEOUT_MS = 30000;
  const IST_OFFSET_MS = 330 * 60000;
  const DAY_MS = 86400000;
  // How long a passed release stays listed (as "Released").
  const KEEP_PASSED_MS = 14 * DAY_MS;

  // First match wins. `booking` is the booking type (bookings.js) it belongs to.
  const SERVICES = [
    { test: /payment/i, title: 'Payment for allotted tickets' },
    { test: /sarva darshan|\bSSD\b|vaikunt\w*\s+dwara.*\b(e-?dip|electronic dip)/i, title: 'Slotted Sarva Darshan e-dip' },
    { test: /padmavathi|ammavari|tiruchanoor|\bspat\b/i, title: 'Tiruchanoor Padmavathi Temple' },
    { test: /homam/i, title: 'Divyanugraha Homam' },
    { test: /local temples/i, title: 'Local temples seva' },
    { test: /srivari seva\b|parakamani|sevaks?\b/i, title: 'Srivari Seva (volunteering)' },
    { test: /anga\s*pradakshina/i, title: 'Angapradakshinam tokens', booking: 'angapradakshinam' },
    { test: /sr[ie]vani/i, title: 'Srivani Trust darshan', booking: 'srivani' },
    { test: /senior citizen|differently/i, title: 'Senior citizens / differently-abled darshan' },
    { test: /special entry|(rs\.?|₹)\s*300/i, title: 'Special Entry Darshan (₹300)', booking: 'sed300' },
    { test: /donor/i, title: 'Donor darshan quota' },
    { test: /accommodation|\brooms?\b/i, title: 'Accommodation', booking: 'accommodation' },
    { test: /virtual seva/i, title: 'Virtual Seva' },
    { test: /kalyanotsavam|unjal|sahasra deepalankara/i, title: 'Kalyanotsavam, Unjal and other sevas', booking: 'arjitha' },
    { test: /arjitha|suprabhatam|thomala/i, title: 'Arjitha Seva (e-dip)', booking: 'arjitha' },
    { test: /electronic dip|e-?dip/i, title: 'E-dip registration', booking: 'arjitha' }
  ];
  const ABOUT_A_RELEASE = /releas|regist|available|publish|allot|payment|quota|tickets|tokens/i;

  // "November 18", "18 November", "23.11.2026", and ranges like "November 20 and 22".
  function findDates(text) {
    const found = [];
    const add = (match, month, day, year, lastDay) => found.push({
      index: match.index, end: match.index + match[0].length,
      month, day: Number(day), year: year ? Number(year) : null, lastDay: lastDay ? Number(lastDay) : null
    });
    const monthFirst = new RegExp('\\b' + MONTH + '\\s*(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:\\s*,\\s*(20\\d\\d))?' +
      '(?:\\s*(?:and|to|-|–)\\s*(\\d{1,2})(?!\\d|\\s*(?:[ap]\\.?m|noon|[:.]\\d)))?', 'gi');
    const dayFirst = new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+' + MONTH + '(?:\\s*,?\\s*(20\\d\\d))?', 'gi');
    const numeric = /\b(\d{1,2})[./-](\d{1,2})[./-](20\d\d)\b/g;
    let m;
    while ((m = monthFirst.exec(text))) add(m, MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()), m[2], m[3], m[4]);
    while ((m = dayFirst.exec(text))) add(m, MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()), m[1], m[3]);
    while ((m = numeric.exec(text))) add(m, Number(m[2]) - 1, m[1], m[3]);
    return found.filter((d) => d.month >= 0 && d.month < 12 && d.day >= 1 && d.day <= 31)
      .sort((a, b) => a.index - b.index);
  }

  // Announcements usually leave the year out; take the first one that isn't
  // well before the announcement's own date.
  function resolveYear(date, reference) {
    if (date.year) return date.year;
    const year = new Date(reference).getUTCFullYear();
    return [year - 1, year, year + 1]
      .find((y) => Date.UTC(y, date.month, date.day) >= reference - 45 * DAY_MS) || year + 1;
  }

  function knownService(text) {
    const known = SERVICES.find((s) => s.test.test(text));
    return known ? { title: known.title, booking: known.booking || '' } : null;
  }

  // `fallback` names the subject of the whole announcement, for sentences that
  // don't name a service themselves.
  function serviceFor(clause, fallback) {
    const known = knownService(clause) || fallback;
    if (known) return known;
    const text = clause.replace(/^[\s•\-–*:]+/, '').trim();
    return { title: text.length > 80 ? text.slice(0, 77) + '…' : text, booking: '' };
  }

  function makeEvent(title, kind, at, booking) {
    return { id: [at, kind, title].join('|'), title, kind, at, booking: booking || '' };
  }

  // Every dated release time mentioned in `text`. Times are Indian time.
  // `published` is the announcement's own date, used to work out the year.
  function parse(text, published, fallback) {
    const source = String(text || '').replace(/\r/g, '');
    const dateline = findDates(source).find((d) => d.year);
    const reference = published ||
      (dateline ? Date.UTC(dateline.year, dateline.month, dateline.day) : Date.now());

    const clauses = source
      .split(/\n+|(?<=[.!?])\s+(?=[A-Z•]|e-Dip\b)/)
      .flatMap((s) => s.split(/\bwhile\b|\bfollowed by\b|;|\band(?= (?:the |for )?(?:darshan quota|srivani|accommodation|senior))/i));

    const events = new Map();
    let context = null; // the last date mentioned, for "3 PM: Accommodation"
    let subject = null; // the last service named, for "The results will be..."
    for (const clause of clauses) {
      const dates = findDates(clause);
      const times = /(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?|noon)(?![a-z])/gi;
      const named = knownService(clause);
      let m;
      while ((m = times.exec(clause))) {
        const before = clause.slice(0, m.index);
        const after = clause.slice(m.index + m[0].length);
        // Either prose about a release, or a timetable line such as
        // "Oct. 23, 10 AM: Anga Pradakshina tokens" naming a known service.
        const timetable = /^\s*:/.test(after) && SERVICES.some((s) => s.test.test(clause));
        if (!timetable && !ABOUT_A_RELEASE.test(clause)) continue;
        // "10 AM on December 1" and "12 noon between November 20 and 22" name
        // their date after the time; otherwise it came earlier.
        const following = /^\s*,?\s*(?:IST\s*)?(on|between)\s+/i.exec(after);
        const offset = m.index + m[0].length + (following ? following[0].length : 0);
        const next = following && dates.find((d) => d.index >= offset && d.index <= offset + 1);
        const earlier = dates.filter((d) => d.end <= m.index).pop();
        const date = next || earlier || dates[0] || context;
        let hour = Number(m[1]);
        if (!date || hour < 1 || hour > 12) continue;
        const half = m[3].toLowerCase()[0];
        hour = half === 'n' ? 12 : (hour % 12) + (half === 'p' ? 12 : 0);
        // "till 10 AM", "till Oct. 21, 10 AM" and "until 05.12.2026 at 5 PM"
        // are all deadlines.
        const lead = earlier && /^[\s,]*(at\s*)?$/i.test(before.slice(earlier.end)) ? before.slice(0, earlier.index) : before;
        const kind = /\b(until|till|before|by|up ?to)\s*$/i.test(lead) ? 'closes' : 'opens';
        const range = date.lastDay && (kind === 'closes' || (next && following[1].toLowerCase() === 'between'));
        const day = range ? date.lastDay : date.day;
        const at = Date.UTC(resolveYear(date, reference), date.month, day, hour, Number(m[2] || 0)) - IST_OFFSET_MS;
        const isResult = /will be (allotted|published)|\bresults\b/i.test(clause) && !/payment/i.test(clause);
        // "The Electronic DIP results..." belongs to whatever was just named.
        const generic = !named || named.title === 'E-dip registration';
        const service = isResult && generic && subject ? subject : serviceFor(clause, fallback);
        const title = service.title + (isResult ? ' results' : '');
        const event = makeEvent(title, kind, at, service.booking);
        events.set(event.id, event);
      }
      if (dates.length) context = dates[dates.length - 1];
      if (named) subject = named;
    }
    return Array.from(events.values()).sort((a, b) => a.at - b.at);
  }

  // A post's HTML as plain text, one line per paragraph or list item.
  function htmlToText(html) {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return String(html || '')
      .replace(/<\s*(br|\/p|\/li|\/h\d|\/div|\/tr)\b[^>]*>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .replace(/&#(\d+);/g, (all, n) => String.fromCodePoint(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (all, n) => String.fromCodePoint(parseInt(n, 16)))
      .replace(/&([a-z]+);/gi, (all, n) => named[n.toLowerCase()] || ' ')
      .replace(/\u00a0/g, ' ');
  }

  // The release times in the posts whose titles are about releases or quotas.
  function eventsFromPosts(posts) {
    return (Array.isArray(posts) ? posts : []).flatMap((post) => {
      if (!post || !/release|quota/i.test((post.title && post.title.rendered) || '')) return [];
      const published = Date.parse(post.date + '+05:30') || Date.now();
      const link = /^https:\/\/news\.tirumala\.org\//.test(post.link) ? post.link : '';
      return parse(htmlToText(post.content && post.content.rendered), published)
        .map((event) => ({ ...event, link }));
    });
  }

  // The dashboard's "Latest Updates" entries, which use Markdown.
  function eventsFromUpdates(reply) {
    const groups = (reply && Array.isArray(reply.data)) ? reply.data : [];
    return groups
      .flatMap((g) => (g && g.attributes && g.attributes.update) || [])
      .flatMap((u) => {
        const text = String((u && u.data) || '')
          .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links, keeping their words
          .replace(/\*/g, '');
        return parse(text, 0, knownService(String((u && u.cta) || '')))
          .map((event) => ({ ...event, link: DASHBOARD_URL }));
      });
  }

  // One entry per service, so a service with several dates isn't repeated:
  // { title, next, later: [...], done }, soonest first. Services whose dates
  // have all passed follow, most recent first.
  function groupByService(events, now) {
    const at = now || Date.now();
    const groups = new Map();
    events.forEach((e) => {
      const title = e.title.replace(/ results$/, '');
      if (!groups.has(title)) groups.set(title, []);
      groups.get(title).push(e);
    });
    return Array.from(groups, ([title, list]) => {
      const upcoming = list.filter((e) => e.at > at);
      const next = upcoming[0] || list[list.length - 1];
      return { title, next, later: upcoming.slice(1), done: !upcoming.length };
    }).sort((a, b) => a.done - b.done || (a.done ? b.next.at - a.next.at : a.next.at - b.next.at));
  }

  // Drops events that passed over two weeks ago, and repeats.
  function tidy(list, now) {
    const byId = new Map();
    (Array.isArray(list) ? list : []).forEach((e) => {
      if (e && e.id && e.at > (now || Date.now()) - KEEP_PASSED_MS) byId.set(e.id, e);
    });
    return Array.from(byId.values()).sort((a, b) => a.at - b.at);
  }

  function load() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['releases'], (data) => {
        const saved = data.releases || {};
        resolve({ checkedAt: Number(saved.checkedAt) || 0, events: tidy(saved.events) });
      });
    });
  }

  function isDue(saved, now) {
    return (now || Date.now()) - saved.checkedAt >= CHECK_EVERY_MS;
  }

  async function getJson(url) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, { credentials: 'omit', signal: abort.signal });
      if (!response.ok) throw new Error(url + ' answered ' + response.status);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  // Reads both sources and replaces the saved list, so a date TTD has revised
  // doesn't linger. If only one source answers, the other's saved dates are
  // kept; rejects if neither does.
  async function refresh() {
    const sources = [
      { name: 'news', read: async () => {
        const posts = await getJson(NEWS_URL);
        if (!Array.isArray(posts)) throw new Error('Unexpected reply from TTD News');
        return eventsFromPosts(posts);
      } },
      // Last, so its link wins when both report the same release.
      { name: 'updates', read: async () => {
        const reply = await getJson(UPDATES_URL);
        if (!reply || !Array.isArray(reply.data)) throw new Error('Unexpected reply from the TTD dashboard');
        return eventsFromUpdates(reply);
      } }
    ];
    const results = await Promise.allSettled(sources.map((s) => s.read()));
    if (results.every((r) => r.status === 'rejected')) throw results[0].reason;
    const previous = (await load()).events;
    const events = results.flatMap((r, i) => r.status === 'fulfilled'
      ? r.value.map((e) => ({ ...e, source: sources[i].name }))
      : previous.filter((e) => e.source === sources[i].name));
    const missed = results.map((r, i) => r.status === 'rejected' ? sources[i].name : '').filter(Boolean);
    const saved = { checkedAt: Date.now(), events: tidy(events), missed };
    await new Promise((resolve) => chrome.storage.local.set({ releases: saved }, resolve));
    return saved;
  }

  function countdownText(event, now) {
    let seconds = Math.floor((event.at - (now || Date.now())) / 1000);
    if (seconds <= 0) return event.kind === 'closes' ? 'Closed' : 'Released';
    const days = Math.floor(seconds / 86400);
    seconds %= 86400;
    const two = (n) => String(n).padStart(2, '0');
    const clock = two(Math.floor(seconds / 3600)) + 'h ' + two(Math.floor(seconds / 60) % 60) + 'm ' + two(seconds % 60) + 's';
    return (days ? days + 'd ' : '') + clock;
  }

  function formatIst(at) {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
      hour: 'numeric', minute: '2-digit'
    }).format(new Date(at)) + ' IST';
  }

  const SERVICE_TITLES = Array.from(new Set(SERVICES.map((s) => s.title)));

  globalThis.PFAReleases = { SERVICE_TITLES, parse, eventsFromPosts, eventsFromUpdates, groupByService, tidy, load, isDue, refresh, countdownText, formatIst };
})();
