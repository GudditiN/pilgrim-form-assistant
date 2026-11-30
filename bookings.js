'use strict';

/**
 * My Assistant - booking selections ("who is going").
 *
 * A profile holds one list of people, plus a separate selection of them for
 * each booking type:
 *
 *   profile.pilgrims      [{ id, name, age, gender, idType, idNumber }]
 *   profile.bookings      [{ id, name, limit, members: [pilgrim id, ...] }]
 *   profile.activeBooking booking id, or '' for no selection (first 6 people)
 *
 * Filling only ever uses selectedPilgrims(); the order people were ticked in
 * is the order they go into the form's rows. Loaded by the content scripts,
 * the popup and the full-page editor, so all three agree.
 */

(function () {
  const MAX_PEOPLE = 30;
  // Places per booking: the usual number, and the most any type may be set to.
  const DEFAULT_LIMIT = 6;
  const MAX_LIMIT = 15;

  // Offered until a profile saves its own list; they can be renamed, removed
  // or added to in the full-page editor.
  // Bumped when a booking type is added to the defaults.
  const DEFAULTS_VERSION = 2;
  const ADDED_LATER = ['srivani', 'srivariGroup', 'accommodation'];

  const DEFAULT_BOOKINGS = [
    { id: 'sed300', name: 'Special Entry Darshan (₹300)' },
    { id: 'arjitha', name: 'Arjitha Seva' },
    { id: 'angapradakshinam', name: 'Angapradakshinam' },
    { id: 'srivani', name: 'Srivani Trust Darshan', limit: 9 },
    { id: 'srivariGroup', name: 'Srivari Seva (group)', limit: 15 },
    // The room form takes one applicant.
    { id: 'accommodation', name: 'Accommodation (rooms)', limit: 1 }
  ];

  function newId(prefix) {
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function allPilgrims(profile) {
    return profile && Array.isArray(profile.pilgrims) ? profile.pilgrims.slice(0, MAX_PEOPLE) : [];
  }

  // People saved by older versions have no id. The one assigned here depends
  // only on the saved list, so every part of the extension derives the same
  // id until it is written back.
  function ensureIds(profile) {
    const pilgrims = allPilgrims(profile).map((p) => p || {});
    const taken = new Set(pilgrims.map((p) => p.id).filter(Boolean));
    const seen = new Set();
    pilgrims.forEach((p, i) => {
      if (!p.id || seen.has(p.id)) {
        let n = i + 1;
        while (taken.has('p' + n)) n += 1;
        p.id = 'p' + n;
        taken.add(p.id);
      }
      seen.add(p.id);
    });
    profile.pilgrims = pilgrims;
    return profile;
  }

  function cleanLimit(value) {
    const n = Math.floor(Number(value));
    return n >= 1 ? Math.min(n, MAX_LIMIT) : DEFAULT_LIMIT;
  }

  // A clean copy of the profile's booking types.
  function getBookings(profile) {
    const saved = profile && Array.isArray(profile.bookings) ? profile.bookings : DEFAULT_BOOKINGS;
    return saved
      .filter((b) => b && typeof b.id === 'string' && b.id)
      .map((b) => ({
        id: b.id,
        name: String(b.name || 'Booking'),
        limit: cleanLimit(b.limit),
        members: Array.isArray(b.members) ? Array.from(new Set(b.members)) : []
      }));
  }

  // A list saved before some default types existed gets them once; after the
  // next Save, removing one sticks.
  function getBookingsWithNewDefaults(profile) {
    const bookings = getBookings(profile);
    if (!profile || !Array.isArray(profile.bookings) || profile.defaultsVersion >= DEFAULTS_VERSION) return bookings;
    const have = new Set(bookings.map((b) => b.id));
    const added = DEFAULT_BOOKINGS.filter((b) => ADDED_LATER.includes(b.id) && !have.has(b.id));
    return bookings.concat(getBookings({ bookings: added }));
  }

  function getActiveBooking(profile) {
    const id = profile && profile.activeBooking;
    return id ? getBookings(profile).find((b) => b.id === id) || null : null;
  }

  // The people a booking will fill, in row order.
  function membersOf(profile, booking) {
    const byId = new Map(allPilgrims(profile).map((p) => [p.id, p]));
    return booking.members.map((id) => byId.get(id)).filter(Boolean).slice(0, booking.limit);
  }

  function selectedPilgrims(profile) {
    if (!profile) return [];
    ensureIds(profile);
    const booking = getActiveBooking(profile);
    return booking ? membersOf(profile, booking) : allPilgrims(profile).slice(0, DEFAULT_LIMIT);
  }

  // Ticks or unticks one person in one booking type (changes `profile`).
  function setMember(profile, bookingId, personId, on) {
    ensureIds(profile);
    const bookings = getBookings(profile);
    const booking = bookings.find((b) => b.id === bookingId);
    if (!booking) return;
    // Drop people who have since been deleted, so they don't use up places.
    const members = membersOf(profile, booking).map((p) => p.id).filter((id) => id !== personId);
    if (on && members.length < booking.limit) members.push(personId);
    booking.members = members;
    profile.bookings = bookings;
  }

  function hasDetails(p) {
    return !!(p && (p.name || p.age || p.gender || p.idType || p.idNumber));
  }

  // A tick list of the profile's people for one booking type. Each checkbox
  // carries data-person; the number beside a name is the form row it fills.
  function buildPeopleList(profile, booking) {
    ensureIds(profile);
    const list = document.createElement('div');
    list.className = 'people-list';
    const members = membersOf(profile, booking).map((p) => p.id);
    const full = members.length >= booking.limit;

    allPilgrims(profile).forEach((p, i) => {
      if (!hasDetails(p)) return;
      const at = members.indexOf(p.id);
      const row = document.createElement('label');
      row.className = 'person-row' + (at >= 0 ? ' on' : '');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.dataset.person = p.id;
      box.checked = at >= 0;
      box.disabled = at < 0 && full;
      const name = document.createElement('span');
      name.className = 'person-name';
      name.textContent = p.name || 'Person ' + (i + 1) + ' (no name)';
      const meta = document.createElement('span');
      meta.className = 'person-meta';
      meta.textContent = [p.age, p.gender].filter(Boolean).join(' · ');
      const order = document.createElement('span');
      order.className = 'person-order';
      order.textContent = at >= 0 ? '#' + (at + 1) : '';
      row.append(box, name, meta, order);
      list.appendChild(row);
    });

    if (!list.firstChild) {
      const empty = document.createElement('div');
      empty.className = 'people-empty';
      empty.textContent = 'No people saved yet. Add them under Pilgrims.';
      list.appendChild(empty);
    }
    return list;
  }

  // Fills a <select> with "no selection" plus each booking type and its count.
  function fillBookingOptions(select, profile) {
    ensureIds(profile);
    const options = [{ value: '', text: 'No selection (first ' + DEFAULT_LIMIT + ' people)' }]
      .concat(getBookings(profile).map((b) => ({
        value: b.id,
        text: b.name + ' · ' + membersOf(profile, b).length + ' selected'
      })));
    select.replaceChildren(...options.map((o) => {
      const el = document.createElement('option');
      el.value = o.value;
      el.textContent = o.text;
      return el;
    }));
    const active = getActiveBooking(profile);
    select.value = active ? active.id : '';
  }

  // Aadhaar numbers end in a Verhoeff check digit, which catches a mistyped
  // or swapped digit.
  function passesVerhoeff(digits) {
    const multiply = (a, b) => {
      if (a < 5) return b < 5 ? (a + b) % 5 : ((a + b) % 5) + 5;
      return b < 5 ? ((a - b + 5) % 5) + 5 : (a - b + 5) % 5;
    };
    const permutation = [1, 5, 7, 6, 2, 8, 3, 0, 9, 4];
    let check = 0;
    Array.from(digits).reverse().forEach((ch, i) => {
      let n = Number(ch);
      for (let k = 0; k < i % 8; k++) n = permutation[n];
      check = multiply(check, n);
    });
    return check === 0;
  }

  function idNumberProblem(idType, idNumber) {
    const value = String(idNumber);
    if (/aadh?aa?r/i.test(idType)) {
      if (!/^\d{12}$/.test(value)) return 'Aadhaar number should be 12 digits with no spaces';
      if (value[0] < '2' || !passesVerhoeff(value)) return 'Aadhaar number looks mistyped';
    } else if (/passport/i.test(idType) && !/^[a-z0-9]{6,12}$/i.test(value)) {
      return 'passport number looks wrong';
    }
    return '';
  }

  // What to put right in the selected people's details before booking. These
  // are warnings only; nothing is blocked.
  function findProblems(profile) {
    const problems = [];
    const seen = new Map();
    selectedPilgrims(profile).forEach((p, i) => {
      if (!hasDetails(p)) return;
      const who = p.name || 'Pilgrim ' + (i + 1);
      const missing = [['name', 'name'], ['age', 'age'], ['gender', 'gender'], ['idType', 'ID proof'], ['idNumber', 'ID number']]
        .filter(([key]) => !p[key])
        .map(([, label]) => label);
      if (missing.length) problems.push(who + ': add ' + missing.join(', ') + '.');
      if (!p.idNumber) return;
      const wrong = idNumberProblem(p.idType || '', p.idNumber);
      if (wrong) problems.push(who + ': ' + wrong + '.');
      const key = String(p.idNumber).toLowerCase();
      if (seen.has(key)) problems.push(who + ' and ' + seen.get(key) + ' have the same ID number.');
      else seen.set(key, who);
    });
    return problems;
  }

  // The readiness check as a list, or a single "ready" line.
  function buildProblemList(profile) {
    const box = document.createElement('div');
    const problems = findProblems(profile);
    const count = selectedPilgrims(profile).filter(hasDetails).length;
    box.className = 'ready-check' + (problems.length || !count ? ' warn' : ' ok');
    const lines = problems.length ? problems
      : [count ? '\u2713 Details look complete for ' + count + (count === 1 ? ' person.' : ' people.') : 'No one to check yet.'];
    box.append(...lines.map((text) => {
      const line = document.createElement('div');
      line.textContent = text;
      return line;
    }));
    return box;
  }

  // Re-reads storage before writing, so a change made here never overwrites
  // newer edits saved from another tab. Resolves with all saved profiles.
  function updateStoredProfile(name, change) {
    return new Promise((resolve) => {
      chrome.storage.local.get(['profiles'], (data) => {
        const profiles = data.profiles && typeof data.profiles === 'object' ? data.profiles : {};
        if (!profiles[name]) {
          resolve(profiles);
          return;
        }
        ensureIds(profiles[name]);
        change(profiles[name]);
        chrome.storage.local.set({ profiles }, () => resolve(profiles));
      });
    });
  }

  globalThis.PFABookings = {
    MAX_PEOPLE,
    DEFAULT_LIMIT,
    MAX_LIMIT,
    DEFAULTS_VERSION,
    getBookingsWithNewDefaults,
    cleanLimit,
    findProblems,
    buildProblemList,
    newId,
    ensureIds,
    getBookings,
    getActiveBooking,
    membersOf,
    selectedPilgrims,
    setMember,
    buildPeopleList,
    fillBookingOptions,
    updateStoredProfile
  };
})();
