'use strict';

/**
 * My Assistant - booking selections ("who is going").
 *
 * A profile holds one list of people, plus a separate selection of them for
 * each booking type:
 *
 *   profile.pilgrims      [{ id, name, age, gender, idType, idNumber }]
 *   profile.bookings      [{ id, name, members: [pilgrim id, ...] }]
 *   profile.activeBooking booking id, or '' for no selection (first 6 people)
 *
 * Filling only ever uses selectedPilgrims(); the order people were ticked in
 * is the order they go into the form's rows. Loaded by the content scripts,
 * the popup and the full-page editor, so all three agree.
 */

(function () {
  const MAX_PEOPLE = 30;
  const MAX_PER_BOOKING = 6;

  // Offered until a profile saves its own list; they can be renamed, removed
  // or added to in the full-page editor.
  const DEFAULT_BOOKINGS = [
    { id: 'sed300', name: 'Special Entry Darshan (₹300)' },
    { id: 'arjitha', name: 'Arjitha Seva' },
    { id: 'angapradakshinam', name: 'Angapradakshinam' }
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

  // A clean copy of the profile's booking types.
  function getBookings(profile) {
    const saved = profile && Array.isArray(profile.bookings) ? profile.bookings : DEFAULT_BOOKINGS;
    return saved
      .filter((b) => b && typeof b.id === 'string' && b.id)
      .map((b) => ({
        id: b.id,
        name: String(b.name || 'Booking'),
        members: Array.isArray(b.members) ? Array.from(new Set(b.members)) : []
      }));
  }

  function getActiveBooking(profile) {
    const id = profile && profile.activeBooking;
    return id ? getBookings(profile).find((b) => b.id === id) || null : null;
  }

  // The people a booking will fill, in row order.
  function membersOf(profile, booking) {
    const byId = new Map(allPilgrims(profile).map((p) => [p.id, p]));
    return booking.members.map((id) => byId.get(id)).filter(Boolean).slice(0, MAX_PER_BOOKING);
  }

  function selectedPilgrims(profile) {
    if (!profile) return [];
    ensureIds(profile);
    const booking = getActiveBooking(profile);
    return booking ? membersOf(profile, booking) : allPilgrims(profile).slice(0, MAX_PER_BOOKING);
  }

  // Ticks or unticks one person in one booking type (changes `profile`).
  function setMember(profile, bookingId, personId, on) {
    ensureIds(profile);
    const bookings = getBookings(profile);
    const booking = bookings.find((b) => b.id === bookingId);
    if (!booking) return;
    // Drop people who have since been deleted, so they don't use up places.
    const members = membersOf(profile, booking).map((p) => p.id).filter((id) => id !== personId);
    if (on && members.length < MAX_PER_BOOKING) members.push(personId);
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
    const full = members.length >= MAX_PER_BOOKING;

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
    const options = [{ value: '', text: 'No selection (first ' + MAX_PER_BOOKING + ' people)' }]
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

  window.PFABookings = {
    MAX_PEOPLE,
    MAX_PER_BOOKING,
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
