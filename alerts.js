'use strict';

/**
 * My Assistant - release notifications.
 *
 * Settings live in chrome.storage.local under `alerts`:
 *   { minutes: how early, chosen: [service names the user ticked] }
 *
 * Nothing is ticked to begin with. Only ticked services get an alarm, and TTD
 * News is re-read every 3 hours only while something is ticked. With nothing
 * ticked there are no alarms, no requests and no notifications. Loaded by the
 * background script and the full page.
 */

(function () {
  const PORTAL_URL = 'https://ttdevasthanams.ap.gov.in/';
  const TTD_URL_PATTERNS = ['https://*.tirupatibalaji.ap.gov.in/*', 'https://*.ttdevasthanams.ap.gov.in/*'];
  const REFRESH_ALARM = 'pfa-refresh';
  const EVENT_PREFIX = 'pfa-ev:';
  const SUMMARY_ID = 'pfa-summary';
  const TEST_ID = 'pfa-test';
  const REFRESH_MINUTES = 180;
  const MINUTE_CHOICES = [5, 10, 15, 30];
  const OTHER = 'Other announcements';
  // A reminder delayed by a sleeping computer is still shown this long after.
  const LATE_MS = 15 * 60000;
  const DAY_MS = 86400000;

  const get = (keys) => new Promise((resolve) => chrome.storage.local.get(keys, resolve));
  const set = (values) => new Promise((resolve) => chrome.storage.local.set(values, resolve));
  const allAlarms = () => new Promise((resolve) => chrome.alarms.getAll(resolve));
  const clearAlarm = (name) => new Promise((resolve) => chrome.alarms.clear(name, resolve));

  function services() {
    return PFAReleases.SERVICE_TITLES.concat(OTHER);
  }

  function serviceOf(event) {
    const title = event.title.replace(/ results$/, '');
    return PFAReleases.SERVICE_TITLES.includes(title) ? title : OTHER;
  }

  function clean(saved) {
    const s = saved || {};
    return {
      minutes: MINUTE_CHOICES.includes(s.minutes) ? s.minutes : 10,
      chosen: Array.isArray(s.chosen) ? s.chosen : []
    };
  }

  function isOn(settings) {
    return settings.chosen.length > 0;
  }

  async function load() {
    return clean((await get(['alerts'])).alerts);
  }

  async function save(changes) {
    const alerts = clean({ ...(await load()), ...changes });
    await set({ alerts });
    return alerts;
  }

  function wanted(events, settings) {
    return events.filter((e) => settings.chosen.includes(serviceOf(e)));
  }

  function describe(event, now) {
    const minutes = Math.round((event.at - now) / 60000);
    const closes = event.kind === 'closes';
    const when = minutes > 0
      ? (closes ? ' closes in ' : ' opens in ') + minutes + (minutes === 1 ? ' minute' : ' minutes')
      : (closes ? ' has closed' : ' is open now');
    return {
      title: event.title + when,
      message: PFAReleases.formatIst(event.at) + '. Click to open the TTD site.'
    };
  }

  function show(id, content) {
    const options = {
      type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: content.title, message: content.message
    };
    // Keeps the reminder on screen until dealt with; Firefox rejects the option.
    if (typeof browser === 'undefined') options.requireInteraction = true;
    // Resolves with the browser's error message, or '' if it was accepted.
    return new Promise((resolve) => chrome.notifications.create(id, options, () => {
      resolve(chrome.runtime.lastError ? chrome.runtime.lastError.message : '');
    }));
  }

  // One job at a time, so an alarm and a re-plan can't both announce a release.
  let queue = Promise.resolve();
  function queued(job) {
    queue = queue.then(job).catch((e) => console.warn('My Assistant alerts:', e));
    return queue;
  }

  async function notifyOnce(event, settings) {
    const key = event.id + '|' + settings.minutes;
    const done = (await get(['notified'])).notified || [];
    if (done.includes(key)) return;
    await set({ notified: done.concat(key).slice(-100) });
    await show(EVENT_PREFIX + event.id, describe(event, Date.now()));
  }

  // Sets the alarms to match the saved releases and settings.
  function sync() {
    return queued(async () => {
      const settings = await load();
      const { events } = await PFAReleases.load();
      const existing = await allAlarms();
      await Promise.all(existing
        .filter((a) => a.name.startsWith(EVENT_PREFIX) || (!isOn(settings) && a.name === REFRESH_ALARM))
        .map((a) => clearAlarm(a.name)));
      if (!isOn(settings)) return;
      if (!existing.some((a) => a.name === REFRESH_ALARM)) {
        chrome.alarms.create(REFRESH_ALARM, { periodInMinutes: REFRESH_MINUTES });
      }
      const now = Date.now();
      for (const event of wanted(events, settings)) {
        const fireAt = event.at - settings.minutes * 60000;
        if (fireAt > now) chrome.alarms.create(EVENT_PREFIX + event.id, { when: fireAt });
        else if (now - event.at < LATE_MS) await notifyOnce(event, settings);
      }
    });
  }

  // A failure here just leaves the saved dates in place until the next try.
  function refreshQuietly() {
    return PFAReleases.refresh().catch(() => null);
  }

  async function handleAlarm(name) {
    if (name === REFRESH_ALARM) {
      if (isOn(await load())) await refreshQuietly();
      return sync();
    }
    if (!name.startsWith(EVENT_PREFIX)) return null;
    return queued(async () => {
      const settings = await load();
      const { events } = await PFAReleases.load();
      const event = wanted(events, settings).find((e) => EVENT_PREFIX + e.id === name);
      if (event && Date.now() - event.at < LATE_MS) await notifyOnce(event, settings);
    });
  }

  // When the browser starts: fresh dates, then what is due in the next day.
  async function startup() {
    if (!isOn(await load())) return;
    if (PFAReleases.isDue(await PFAReleases.load())) await refreshQuietly();
    await sync();
    const now = Date.now();
    const soon = wanted((await PFAReleases.load()).events, await load())
      .filter((e) => e.at > now && e.at - now <= DAY_MS);
    if (!soon.length) return;
    await show(SUMMARY_ID, {
      title: soon.length + (soon.length === 1 ? ' TTD release' : ' TTD releases') + ' in the next 24 hours',
      message: soon.slice(0, 3)
        .map((e) => e.title + (e.kind === 'closes' ? ' closes ' : ' ') + PFAReleases.formatIst(e.at))
        .join('\n')
    });
  }

  // Goes to the TTD tab already open (so a place in a queue isn't lost), or
  // opens the booking site.
  function openTtd() {
    return new Promise((resolve) => {
      chrome.tabs.query({ url: TTD_URL_PATTERNS }, (tabs) => {
        const tab = (tabs || []).slice().sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
        if (!tab) {
          chrome.tabs.create({ url: PORTAL_URL }, () => resolve());
          return;
        }
        chrome.tabs.update(tab.id, { active: true }, () => {
          if (chrome.windows) chrome.windows.update(tab.windowId, { focused: true });
          resolve();
        });
      });
    });
  }

  // Switches to the people ticked for this service, if any are.
  async function usePreset(bookingId) {
    const { currentProfile } = await get(['currentProfile']);
    if (!currentProfile) return;
    await PFABookings.updateStoredProfile(currentProfile, (profile) => {
      const booking = PFABookings.getBookings(profile).find((b) => b.id === bookingId);
      if (booking && PFABookings.membersOf(profile, booking).length) profile.activeBooking = bookingId;
    });
  }

  async function handleClick(id) {
    if (!id.startsWith('pfa-')) return;
    chrome.notifications.clear(id);
    if (id === SUMMARY_ID) {
      chrome.runtime.openOptionsPage();
      return;
    }
    if (id.startsWith(EVENT_PREFIX)) {
      const { events } = await PFAReleases.load();
      const event = events.find((e) => EVENT_PREFIX + e.id === id);
      if (event && event.booking) await usePreset(event.booking);
    }
    await openTtd();
  }

  // Resolves with what stopped a test notification, or '' once the browser has
  // accepted it. Whether the computer then displays it can't be detected.
  async function sendTest() {
    if (!chrome.notifications) {
      return 'Notifications aren\u2019t available yet. Reload the extension on your browser\u2019s extensions page, then reopen this page.';
    }
    const level = await new Promise((resolve) => {
      if (chrome.notifications.getPermissionLevel) chrome.notifications.getPermissionLevel(resolve);
      else resolve('granted');
    });
    if (level !== 'granted') return 'Your browser is blocking notifications from this extension.';
    // A new id each time: reusing one updates the old notification silently.
    const error = await show(TEST_ID + '-' + Date.now(),
      { title: 'My Assistant notifications work', message: 'Click to open the TTD site.' });
    return error ? 'The browser refused it: ' + error : '';
  }

  globalThis.PFAAlerts = {
    MINUTE_CHOICES, services, isOn, load, save, wanted, describe,
    sync, handleAlarm, startup, handleClick, sendTest
  };
})();
