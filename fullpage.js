'use strict';

/**
 * My Assistant - full-page editor logic.
 * All data lives in chrome.storage.local under keys: profiles, currentProfile.
 * Profile data is never sent anywhere. The one network request, in
 * releases.js, reads TTD's public release announcements.
 *
 * This is the extension's main screen, opened in a browser tab by the
 * toolbar icon (see background.js). The fill buttons switch to the open TTD
 * tab and ask its content script to fill the form.
 */

const MAX_PEOPLE = PFABookings.MAX_PEOPLE;
const FILL_MESSAGE_TYPE = 'PFA_FILL_FORM';
const TTD_URL_PATTERNS = ['https://*.tirupatibalaji.ap.gov.in/*', 'https://*.ttdevasthanams.ap.gov.in/*'];
const TTD_CHECK_INTERVAL_MS = 1500;

const FIELD_DISPLAY_NAMES = {
  email: 'Email ID', mobile: 'Mobile', city: 'City', state: 'State', country: 'Country',
  pin: 'PIN code', gothram: 'Gothram', name: 'Name', age: 'Age', gender: 'Gender',
  idType: 'Photo ID proof', idNumber: 'Photo ID number'
};

let ttdTab = null;
let releases = { checkedAt: 0, events: [] };
let releaseError = '';
let checkingReleases = false;
let lastReleaseAttempt = 0;
// After a failed check, wait this long before trying again on its own.
const RELEASE_RETRY_MS = 10 * 60000;
let fillInProgress = false;

const els = {};

let state = {
  profiles: {},
  currentProfile: null
};

// Booking selections being edited; written to the profile by Save.
let draft = { bookings: [], activeBooking: '' };

function qs(id) {
  return document.getElementById(id);
}

function cacheEls() {
  els.profileSelect = qs('profileSelect');
  els.profileNameInput = qs('profileNameInput');
  els.btnNewProfile = qs('btnNewProfile');
  els.btnDuplicateProfile = qs('btnDuplicateProfile');
  els.btnRenameProfile = qs('btnRenameProfile');
  els.btnSaveProfile = qs('btnSaveProfile');
  els.btnDeleteProfile = qs('btnDeleteProfile');
  els.tabButtons = Array.from(document.querySelectorAll('.tab-btn'));
  els.tabPanels = Array.from(document.querySelectorAll('.tab-panel'));
  els.genEmail = qs('genEmail');
  els.genMobile = qs('genMobile');
  els.genCity = qs('genCity');
  els.genState = qs('genState');
  els.genCountry = qs('genCountry');
  els.genPin = qs('genPin');
  els.genGothram = qs('genGothram');
  els.pilgrimsList = qs('pilgrimsList');
  els.pilgrimsCountLabel = qs('pilgrimsCountLabel');
  els.btnAddPilgrim = qs('btnAddPilgrim');
  els.btnExport = qs('btnExport');
  els.importFile = qs('importFile');
  els.statusLine = qs('statusLine');
  els.statusIcon = qs('statusIcon');
  els.statusText = qs('statusText');
  els.pilgrimCardTemplate = qs('pilgrimCardTemplate');
  els.activeBookingSelect = qs('activeBookingSelect');
  els.bookingsList = qs('bookingsList');
  els.btnAddBooking = qs('btnAddBooking');
  els.fillCheck = qs('fillCheck');
  els.siteBadge = qs('siteBadge');
  els.siteBadgeText = qs('siteBadgeText');
  els.btnFillContinue = qs('btnFillContinue');
  els.btnFillOnly = qs('btnFillOnly');
  els.btnGoToTtd = qs('btnGoToTtd');
  ['nextRelease', 'releaseStatus', 'btnCheckReleases', 'releaseList',
    'alertsMinutes', 'alertsServices', 'btnTestAlert', 'testResult']
    .forEach((id) => { els[id] = qs(id); });
}

const STATUS_ICON_PATHS = {
  ready: '<path d="M5 10.5l3 3 7-7.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  busy: '<circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="7 4"/>',
  error: '<path d="M10 3 2.5 16h15L10 3z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M10 8.5v3.2M10 14.2v.01" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'
};

let statusTimer = null;

function setStatus(message, kind) {
  const safeKind = kind || 'ready';
  // The message floats over the page, so good news clears itself.
  clearTimeout(statusTimer);
  els.statusLine.hidden = message === 'Ready.';
  if (safeKind === 'ready') statusTimer = setTimeout(() => { els.statusLine.hidden = true; }, 6000);
  els.statusText.textContent = message;
  els.statusLine.className = 'status status-' + safeKind;
  els.statusIcon.innerHTML = STATUS_ICON_PATHS[safeKind] || STATUS_ICON_PATHS.ready;
  if (safeKind === 'busy') {
    els.statusIcon.classList.add('spin');
  } else {
    els.statusIcon.classList.remove('spin');
  }
}

function emptyProfile() {
  return {
    general: { email: '', mobile: '', city: '', state: '', country: 'India', pin: '', gothram: '' },
    pilgrims: []
  };
}

function loadState() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['profiles', 'currentProfile'], (data) => {
      state.profiles = data.profiles && typeof data.profiles === 'object' ? data.profiles : {};
      const names = Object.keys(state.profiles);
      if (data.currentProfile && state.profiles[data.currentProfile]) {
        state.currentProfile = data.currentProfile;
      } else if (names.length > 0) {
        state.currentProfile = names[0];
      } else {
        state.currentProfile = null;
      }
      resolve();
    });
  });
}

function persistState() {
  return new Promise((resolve) => {
    chrome.storage.local.set(
      { profiles: state.profiles, currentProfile: state.currentProfile },
      resolve
    );
  });
}

function renderProfileSelect() {
  const names = Object.keys(state.profiles).sort((a, b) => a.localeCompare(b));
  els.profileSelect.innerHTML = '';
  if (names.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No profiles yet';
    els.profileSelect.appendChild(opt);
    els.profileSelect.disabled = true;
  } else {
    els.profileSelect.disabled = false;
    for (const name of names) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      if (name === state.currentProfile) opt.selected = true;
      els.profileSelect.appendChild(opt);
    }
  }
}

function renderGeneral(profile) {
  const g = profile.general;
  els.genEmail.value = g.email || '';
  els.genMobile.value = g.mobile || '';
  els.genCity.value = g.city || '';
  els.genState.value = g.state || '';
  els.genCountry.value = g.country || 'India';
  els.genPin.value = g.pin || '';
  els.genGothram.value = g.gothram || '';
}

function pilgrimCardFromData(pilgrim, index) {
  const frag = els.pilgrimCardTemplate.content.cloneNode(true);
  const card = frag.querySelector('.pilgrim-card');
  card.dataset.id = pilgrim.id || PFABookings.newId('p');
  card.querySelector('.pilgrim-badge').textContent = String(index + 1);
  card.querySelector('.pilgrim-index').textContent = 'Pilgrim';
  card.querySelector('.pilgrim-name').value = pilgrim.name || '';
  card.querySelector('.pilgrim-age').value = pilgrim.age || '';
  card.querySelector('.pilgrim-gender').value = pilgrim.gender || '';
  card.querySelector('.pilgrim-idtype').value = pilgrim.idType || '';
  card.querySelector('.pilgrim-idnumber').value = pilgrim.idNumber || '';
  card.querySelector('.btn-remove-pilgrim').addEventListener('click', () => {
    card.remove();
    renumberPilgrimCards();
  });
  return card;
}

function renumberPilgrimCards() {
  const cards = els.pilgrimsList.querySelectorAll('.pilgrim-card');
  cards.forEach((card, i) => {
    card.querySelector('.pilgrim-badge').textContent = String(i + 1);
  });
  els.pilgrimsCountLabel.textContent = 'PILGRIMS (' + cards.length + ' OF ' + MAX_PEOPLE + ')';
  els.btnAddPilgrim.disabled = cards.length >= MAX_PEOPLE;
}

function renderPilgrims(profile) {
  els.pilgrimsList.innerHTML = '';
  const pilgrims = PFABookings.ensureIds(profile).pilgrims;
  pilgrims.forEach((p, i) => {
    els.pilgrimsList.appendChild(pilgrimCardFromData(p, i));
  });
  renumberPilgrimCards();
}

function renderProfileIntoForm(name) {
  const profile = state.profiles[name] || emptyProfile();
  renderGeneral(profile);
  renderPilgrims(profile);
  loadDraft(profile);
}

function loadDraft(profile) {
  draft = { bookings: PFABookings.getBookingsWithNewDefaults(profile), activeBooking: profile.activeBooking || '' };
  renderBookings();
  renderReleases();
}

// The people on screen (saved or not) with the selections being edited.
function draftProfile() {
  return { pilgrims: collectPilgrimsFromForm(), bookings: draft.bookings, activeBooking: draft.activeBooking };
}

function renderBookings() {
  const profile = draftProfile();
  PFABookings.fillBookingOptions(els.activeBookingSelect, profile);
  els.fillCheck.replaceChildren(PFABookings.buildProblemList(profile));
  els.bookingsList.replaceChildren(...draft.bookings.map((booking) => {
    const card = document.createElement('div');
    card.className = 'pilgrim-card booking-edit';
    card.dataset.booking = booking.id;
    const header = document.createElement('div');
    header.className = 'pilgrim-card-header';
    const name = document.createElement('input');
    name.type = 'text';
    name.className = 'booking-name';
    name.value = booking.name;
    name.setAttribute('aria-label', 'Booking type name');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'chip-btn chip-btn-danger btn-remove-booking';
    remove.textContent = 'Remove';
    const limit = document.createElement('input');
    limit.type = 'number';
    limit.className = 'booking-limit';
    limit.min = '1';
    limit.max = String(PFABookings.MAX_LIMIT);
    limit.value = String(booking.limit);
    limit.title = 'Most people for this booking type';
    limit.setAttribute('aria-label', limit.title);
    header.append(name, limit, remove);
    card.append(header, PFABookings.buildPeopleList(profile, booking));
    // The readiness check for this type's ticked people.
    if (booking.members.length) {
      card.appendChild(PFABookings.buildProblemList({ ...profile, activeBooking: booking.id }));
    }
    return card;
  }));
}

function bookingFor(el) {
  const card = el.closest('.booking-edit');
  return card ? draft.bookings.find((b) => b.id === card.dataset.booking) : null;
}

function handleBookingsChange(e) {
  const booking = bookingFor(e.target);
  if (!booking) return;
  if (e.target.classList.contains('booking-name')) {
    booking.name = e.target.value.trim() || 'Booking';
    e.target.value = booking.name;
    // Only the dropdown is refreshed: rebuilding the cards here would
    // swallow the click that moved focus out of the name box.
    PFABookings.fillBookingOptions(els.activeBookingSelect, draftProfile());
  } else if (e.target.classList.contains('booking-limit')) {
    booking.limit = PFABookings.cleanLimit(e.target.value);
    renderBookings();
  } else if (e.target.dataset.person) {
    const personId = e.target.dataset.person;
    const profile = draftProfile();
    PFABookings.setMember(profile, booking.id, personId, e.target.checked);
    draft.bookings = profile.bookings;
    renderBookings();
    const again = els.bookingsList.querySelector(
      '[data-booking="' + CSS.escape(booking.id) + '"] input[data-person="' + CSS.escape(personId) + '"]'
    );
    if (again) again.focus();
  }
  setStatus('Click Save to keep these selections.', 'busy');
}

function handleBookingsClick(e) {
  if (!e.target.closest('.btn-remove-booking')) return;
  const booking = bookingFor(e.target);
  if (!booking) return;
  draft.bookings = draft.bookings.filter((b) => b !== booking);
  if (draft.activeBooking === booking.id) draft.activeBooking = '';
  renderBookings();
  setStatus('Removed "' + booking.name + '". Click Save to keep the change.', 'busy');
}

function handleAddBooking() {
  draft.bookings.push({ id: PFABookings.newId('b'), name: 'New booking type', limit: PFABookings.DEFAULT_LIMIT, members: [] });
  renderBookings();
  const inputs = els.bookingsList.querySelectorAll('.booking-name');
  inputs[inputs.length - 1].select();
  setStatus('Name it, tick who is going, then click Save.', 'busy');
}

// Accepts "+91 98765 43210", "091-9876543210", etc. and normalizes to a
// plain 10-digit number, since that's what most TTD form mobile fields
// expect and what our 10-digit validation checks against.
function normalizeMobile(raw) {
  let digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  return digits;
}

function collectGeneralFromForm() {
  return {
    email: els.genEmail.value.trim(),
    mobile: normalizeMobile(els.genMobile.value.trim()),
    city: els.genCity.value.trim(),
    state: els.genState.value.trim(),
    country: els.genCountry.value.trim() || 'India',
    pin: els.genPin.value.trim(),
    gothram: els.genGothram.value.trim()
  };
}

function collectPilgrimsFromForm() {
  const cards = els.pilgrimsList.querySelectorAll('.pilgrim-card');
  const pilgrims = [];
  cards.forEach((card) => {
    pilgrims.push({
      id: card.dataset.id,
      name: card.querySelector('.pilgrim-name').value.trim(),
      age: card.querySelector('.pilgrim-age').value.trim(),
      gender: card.querySelector('.pilgrim-gender').value,
      idType: card.querySelector('.pilgrim-idtype').value,
      idNumber: card.querySelector('.pilgrim-idnumber').value.trim()
    });
  });
  return pilgrims;
}

function validateGeneral(general) {
  const errors = [];
  if (general.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(general.email)) {
    errors.push('Email ID looks invalid.');
  }
  if (general.mobile && !/^\d{10}$/.test(general.mobile)) {
    errors.push('Mobile should be a 10-digit number.');
  }
  if (general.pin && !/^\d{6}$/.test(general.pin)) {
    errors.push('PIN code should be 6 digits.');
  }
  return errors;
}

function validatePilgrims(pilgrims) {
  const errors = [];
  pilgrims.forEach((p, i) => {
    const hasAnyField = p.name || p.age || p.gender || p.idType || p.idNumber;
    if (!hasAnyField) return;
    if (!p.name) errors.push('Pilgrim ' + (i + 1) + ': name is required.');
    if (p.age && (!/^\d+$/.test(p.age) || Number(p.age) < 0 || Number(p.age) > 120)) {
      errors.push('Pilgrim ' + (i + 1) + ': age must be between 0 and 120.');
    }
  });
  return errors;
}

function switchTab(tabName) {
  els.tabButtons.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  els.tabPanels.forEach((panel) => {
    panel.classList.toggle('active', panel.id === 'tab-' + tabName);
  });
  // Pick up people added or edited on the Pilgrims tab.
  if (tabName === 'bookings') renderBookings();
  if (tabName === 'releases') renderReleases();
}

function generateUniqueName(baseName, pool) {
  const existing = pool || state.profiles;
  let candidate = baseName;
  let suffix = 2;
  while (existing[candidate]) {
    candidate = baseName + ' (' + suffix + ')';
    suffix += 1;
  }
  return candidate;
}

async function handleNewProfile() {
  const typed = els.profileNameInput.value.trim();
  const baseName = typed || 'New Profile';
  const name = generateUniqueName(baseName);
  state.profiles[name] = emptyProfile();
  state.currentProfile = name;
  await persistState();
  renderProfileSelect();
  renderProfileIntoForm(name);
  els.profileNameInput.value = '';
  setStatus('Created profile "' + name + '".', 'ready');
}

async function handleDuplicateProfile() {
  if (!state.currentProfile) {
    setStatus('No profile selected to duplicate.', 'error');
    return;
  }
  const typed = els.profileNameInput.value.trim();
  const baseName = typed || state.currentProfile + ' copy';
  const name = generateUniqueName(baseName);
  state.profiles[name] = JSON.parse(JSON.stringify(state.profiles[state.currentProfile]));
  state.currentProfile = name;
  await persistState();
  renderProfileSelect();
  renderProfileIntoForm(name);
  els.profileNameInput.value = '';
  setStatus('Duplicated as "' + name + '".', 'ready');
}

async function handleRenameProfile() {
  if (!state.currentProfile) {
    setStatus('No profile selected to rename.', 'error');
    return;
  }
  const newName = els.profileNameInput.value.trim();
  if (!newName) {
    setStatus('Type the new name in the box above, then click Rename.', 'error');
    return;
  }
  if (newName === state.currentProfile) {
    setStatus('That is already the profile’s name.', 'error');
    return;
  }
  if (state.profiles[newName]) {
    setStatus('A profile named "' + newName + '" already exists.', 'error');
    return;
  }
  const oldName = state.currentProfile;
  state.profiles[newName] = state.profiles[oldName];
  delete state.profiles[oldName];
  state.currentProfile = newName;
  await persistState();
  renderProfileSelect();
  els.profileNameInput.value = '';
  setStatus('Renamed "' + oldName + '" to "' + newName + '".', 'ready');
}

async function handleSaveProfile() {
  const general = collectGeneralFromForm();
  const pilgrims = collectPilgrimsFromForm();
  const errors = [...validateGeneral(general), ...validatePilgrims(pilgrims)];
  if (errors.length > 0) {
    setStatus(errors[0], 'error');
    return false;
  }
  let justCreated = false;
  if (!state.currentProfile) {
    const typed = els.profileNameInput.value.trim();
    state.currentProfile = generateUniqueName(typed || 'My Profile');
    els.profileNameInput.value = '';
    justCreated = true;
  }
  const profile = { general, pilgrims, activeBooking: draft.activeBooking, defaultsVersion: PFABookings.DEFAULTS_VERSION };
  // Leave out anyone who has been removed from the list.
  profile.bookings = draft.bookings.map((b) => ({
    ...b,
    members: PFABookings.membersOf(profile, b).map((p) => p.id)
  }));
  draft.bookings = profile.bookings;
  state.profiles[state.currentProfile] = profile;
  await persistState();
  if (justCreated) renderProfileSelect();
  renderBookings();
  renderReleases();
  setStatus('Saved "' + state.currentProfile + '".', 'ready');
  return true;
}

// The most recently used open TTD tab, or null.
function findTtdTab() {
  return new Promise((resolve) => {
    chrome.tabs.query({ url: TTD_URL_PATTERNS }, (tabs) => {
      const list = (tabs || []).slice().sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
      resolve(list[0] || null);
    });
  });
}

async function refreshTtdStatus() {
  ttdTab = await findTtdTab();
  const text = ttdTab
    ? 'TTD page found: ' + (ttdTab.title || 'open tab')
    : 'Open a TTD registration page in another tab to enable filling.';
  if (els.siteBadgeText.textContent !== text) els.siteBadgeText.textContent = text;
  els.siteBadge.className = 'site-badge ' + (ttdTab ? 'site-badge-on' : 'site-badge-off');
  const disabled = !ttdTab || fillInProgress;
  [els.btnFillContinue, els.btnFillOnly, els.btnGoToTtd].forEach((b) => { b.disabled = disabled; });
}

function showTab(tab) {
  return new Promise((resolve) => {
    chrome.tabs.update(tab.id, { active: true }, () => {
      if (chrome.windows) chrome.windows.update(tab.windowId, { focused: true });
      resolve();
    });
  });
}

// Saves first, so the TTD page always gets what is on this screen.
async function saveAndFindTtdTab() {
  if (!state.currentProfile) {
    setStatus('Create a profile first.', 'error');
    return null;
  }
  if (!(await handleSaveProfile())) return null;
  const tab = await findTtdTab();
  if (!tab) setStatus('No TTD page is open. Open it in another tab first.', 'error');
  return tab;
}

async function handleGoToTtd() {
  const tab = await saveAndFindTtdTab();
  if (tab) await showTab(tab);
}

function sendFillMessage(tabId, payload, continueAfter) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, { type: FILL_MESSAGE_TYPE, payload, continueAfter }, (response) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(response);
    });
  });
}

async function runFill(continueAfter) {
  const tab = await saveAndFindTtdTab();
  if (!tab) return;
  const profile = state.profiles[state.currentProfile];
  const pilgrims = PFABookings.selectedPilgrims(profile);
  const booking = PFABookings.getActiveBooking(profile);
  if (booking && pilgrims.length === 0) {
    setStatus('No one is selected for ' + booking.name + '. Tick who is going under Bookings.', 'error');
    return;
  }
  setStatus('Filling form...', 'busy');
  // Switched to first: browsers slow down pages that aren't on screen.
  await showTab(tab);
  try {
    const response = await sendFillMessage(tab.id, { general: profile.general, pilgrims }, continueAfter);
    if (!response) {
      setStatus('No response from the page. Reload the TTD tab and try again.', 'error');
      return;
    }
    const names = Array.from(new Set((response.unmatchedKeys || []).map((k) => FIELD_DISPLAY_NAMES[k] || k)));
    const note = names.length ? ' Please set manually: ' + names.join(', ') + '.' : '';
    const continued = !continueAfter ? '' : response.continued ? ' Clicked Continue.' : ' No safe Continue button found.';
    setStatus('Filled ' + response.filled + (response.filled === 1 ? ' field.' : ' fields.') + continued + note,
      note ? 'busy' : 'ready');
  } catch (err) {
    setStatus('Could not reach the TTD page. Reload that tab and try again.', 'error');
  }
}

async function handleFill(continueAfter) {
  if (fillInProgress) return;
  fillInProgress = true;
  try {
    await runFill(continueAfter);
  } finally {
    fillInProgress = false;
    refreshTtdStatus();
  }
}

async function handleDeleteProfile() {
  if (!state.currentProfile) return;
  const name = state.currentProfile;
  delete state.profiles[name];
  const remaining = Object.keys(state.profiles);
  state.currentProfile = remaining.length > 0 ? remaining[0] : null;
  await persistState();
  renderProfileSelect();
  renderProfileIntoForm(state.currentProfile || '');
  setStatus('Deleted "' + name + '".', 'ready');
}

async function handleProfileSelectChange() {
  state.currentProfile = els.profileSelect.value || null;
  await persistState();
  renderProfileIntoForm(state.currentProfile || '');
  setStatus('Switched to "' + state.currentProfile + '".', 'ready');
}

function handleAddPilgrim() {
  const cards = els.pilgrimsList.querySelectorAll('.pilgrim-card');
  if (cards.length >= MAX_PEOPLE) return;
  const card = pilgrimCardFromData({}, cards.length);
  els.pilgrimsList.appendChild(card);
  renumberPilgrimCards();
}

function download(filename, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function handleExport() {
  const payload = {
    profiles: state.profiles,
    currentProfile: state.currentProfile,
    exportedAt: new Date().toISOString(),
    format: 'pilgrim-form-assistant-backup-v1'
  };
  download('pilgrim-form-assistant-backup.json', JSON.stringify(payload, null, 2));
  setStatus('Exported backup.', 'ready');
}

const GENERAL_FIELD_ALIASES = {
  email: ['email'],
  mobile: ['mobile', 'phone'],
  city: ['city'],
  state: ['state'],
  country: ['country'],
  pin: ['pin', 'pincode', 'zip'],
  gothram: ['gothram', 'gotram']
};

const PILGRIM_FIELD_ALIASES = {
  id: ['id'],
  name: ['name', 'fullName', 'fullname'],
  age: ['age'],
  gender: ['gender'],
  idType: ['idType', 'idProof', 'idproof'],
  idNumber: ['idNumber', 'idNo', 'idnumber']
};

function firstDefined(obj, keys) {
  for (const key of keys) {
    if (obj && obj[key] !== undefined && obj[key] !== null) return obj[key];
  }
  return '';
}

function normalizeGeneral(rawGeneral) {
  const src = rawGeneral && typeof rawGeneral === 'object' ? rawGeneral : {};
  const general = {};
  for (const key of Object.keys(GENERAL_FIELD_ALIASES)) {
    general[key] = String(firstDefined(src, GENERAL_FIELD_ALIASES[key]) || '');
  }
  general.country = general.country || 'India';
  return general;
}

function normalizePilgrims(rawPilgrims) {
  if (!Array.isArray(rawPilgrims)) return [];
  return rawPilgrims.slice(0, MAX_PEOPLE).map((rawPilgrim) => {
    const src = rawPilgrim && typeof rawPilgrim === 'object' ? rawPilgrim : {};
    const pilgrim = {};
    for (const key of Object.keys(PILGRIM_FIELD_ALIASES)) {
      pilgrim[key] = String(firstDefined(src, PILGRIM_FIELD_ALIASES[key]) || '');
    }
    return pilgrim;
  });
}

/**
 * Accepts our own export shape (profiles keyed by profile name, each with
 * {general, pilgrims}) as well as other reasonably-shaped pilgrim-profile
 * backups (profiles keyed by an id with the display name inside the
 * profile, or pilgrim fields named fullName/idProof instead of
 * name/idType). Returns null if the file isn't a recognizable backup at
 * all.
 */
function normalizeBackup(data) {
  if (!data || typeof data !== 'object') return null;
  if (!data.profiles || typeof data.profiles !== 'object') return null;

  const profiles = {};
  const keyToName = {};

  for (const key of Object.keys(data.profiles)) {
    const rawProfile = data.profiles[key];
    if (!rawProfile || typeof rawProfile !== 'object') continue;

    const displayName =
      (typeof rawProfile.name === 'string' && rawProfile.name.trim()) || key;
    const uniqueName = generateUniqueName(displayName, profiles);

    profiles[uniqueName] = {
      general: normalizeGeneral(rawProfile.general),
      pilgrims: normalizePilgrims(rawProfile.pilgrims)
    };
    if (Array.isArray(rawProfile.bookings)) {
      profiles[uniqueName].bookings = PFABookings.getBookings(rawProfile);
      profiles[uniqueName].activeBooking = String(rawProfile.activeBooking || '');
      profiles[uniqueName].defaultsVersion = Number(rawProfile.defaultsVersion) || 1;
    }
    keyToName[key] = uniqueName;
  }

  if (Object.keys(profiles).length === 0) return null;

  const activeKeyCandidate = data.currentProfile || data.activeProfileId;
  let currentProfile = null;
  if (activeKeyCandidate && keyToName[activeKeyCandidate]) {
    currentProfile = keyToName[activeKeyCandidate];
  } else if (activeKeyCandidate && profiles[activeKeyCandidate]) {
    currentProfile = activeKeyCandidate;
  } else {
    currentProfile = Object.keys(profiles)[0];
  }

  return { profiles, currentProfile };
}

function handleImportFile(file) {
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const data = JSON.parse(String(reader.result));
      const normalized = normalizeBackup(data);
      if (!normalized) {
        setStatus('Import failed: file is not a recognizable backup.', 'error');
        return;
      }
      state.profiles = normalized.profiles;
      state.currentProfile = normalized.currentProfile;
      await persistState();
      renderProfileSelect();
      renderProfileIntoForm(state.currentProfile || '');
      setStatus('Import successful.', 'ready');
    } catch (e) {
      setStatus('Import failed: invalid JSON file.', 'error');
    }
  };
  reader.onerror = () => setStatus('Import failed: could not read file.', 'error');
  reader.readAsText(file);
}

function bindEvents() {
  els.tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  els.profileSelect.addEventListener('change', handleProfileSelectChange);
  els.btnNewProfile.addEventListener('click', handleNewProfile);
  els.btnDuplicateProfile.addEventListener('click', handleDuplicateProfile);
  els.btnRenameProfile.addEventListener('click', handleRenameProfile);
  els.btnSaveProfile.addEventListener('click', handleSaveProfile);
  els.btnDeleteProfile.addEventListener('click', handleDeleteProfile);

  els.btnAddPilgrim.addEventListener('click', handleAddPilgrim);

  els.btnAddBooking.addEventListener('click', handleAddBooking);
  els.bookingsList.addEventListener('change', handleBookingsChange);
  els.bookingsList.addEventListener('click', handleBookingsClick);
  // Saved straight away, so the TTD page's Om icon uses the same choice.
  els.activeBookingSelect.addEventListener('change', () => {
    draft.activeBooking = els.activeBookingSelect.value;
    if (state.currentProfile) handleSaveProfile();
    else renderBookings();
  });

  els.btnFillContinue.addEventListener('click', () => handleFill(true));
  els.btnFillOnly.addEventListener('click', () => handleFill(false));
  els.btnGoToTtd.addEventListener('click', handleGoToTtd);

  els.btnCheckReleases.addEventListener('click', checkReleases);
  [els.alertsMinutes, els.alertsServices].forEach((node) => node.addEventListener('change', handleAlertsChange));
  els.btnTestAlert.addEventListener('click', async () => {
    let problem;
    try {
      problem = await PFAAlerts.sendTest();
    } catch (e) {
      problem = 'Couldn\u2019t send it: ' + e.message;
    }
    els.testResult.textContent = problem || 'Sent to your computer. If nothing popped up: on a Mac, open ' +
      'System Settings \u2192 Notifications, allow them for your browser (for Chrome, also ' +
      '\u201cGoogle Chrome Helper (Alerts)\u201d if listed), and turn off Focus / Do Not Disturb.';
  });

  chrome.storage.onChanged.addListener(handleStorageChange);

  els.btnExport.addEventListener('click', handleExport);
  els.importFile.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) handleImportFile(file);
    e.target.value = '';
  });
}

// Selections can also be changed from the popup or the TTD page while this
// editor is open; take them in so a later Save doesn't undo them.
function handleStorageChange(changes, area) {
  if (area !== 'local') return;
  // Dates refreshed by the background script while this page is open.
  if (changes.releases && changes.releases.newValue) {
    releases = { checkedAt: changes.releases.newValue.checkedAt, events: PFAReleases.tidy(changes.releases.newValue.events) };
    renderReleases();
  }
  if (!changes.profiles) return;
  state.profiles = changes.profiles.newValue || {};
  const before = (changes.profiles.oldValue || {})[state.currentProfile];
  const after = state.profiles[state.currentProfile];
  if (!before || !after) return;
  const selections = (p) => JSON.stringify([p.bookings, p.activeBooking || '']);
  if (selections(before) !== selections(after)) loadDraft(after);
}

// ---------- Release dates and countdowns ----------

function el(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function releaseLine(event) {
  const passed = event.at <= Date.now();
  const verb = / results$/.test(event.title) ? 'Results '
    : event.kind === 'closes' ? (passed ? 'Closed ' : 'Closes ') : (passed ? 'Opened ' : 'Opens ');
  return verb + PFAReleases.formatIst(event.at);
}

// One row per service: the countdown is to its next date; later ones sit below.
function releaseRow(group) {
  const event = group.next;
  const row = el('div', 'release-row');
  const info = el('div', 'release-info');
  info.append(el('div', 'release-title', group.title), el('div', 'release-when', releaseLine(event)));
  if (group.later.length) {
    info.appendChild(el('div', 'release-later', 'Then: ' + group.later.map(releaseLine).join(' \u00b7 ')));
  }
  const status = el('div', 'release-status-col');
  // A deadline still ahead means the booking itself has already opened.
  if (!group.done && event.kind === 'closes') status.appendChild(el('div', 'release-open', 'Released \u00b7 closes in'));
  const count = el('div', 'release-count' + (group.done ? ' done' : ''), PFAReleases.countdownText(event));
  count.dataset.id = event.id;
  status.appendChild(count);
  const actions = el('div', 'release-actions');
  if (event.link) {
    const source = el('a', 'release-source', event.source === 'updates' ? 'TTD updates' : 'Announcement');
    source.href = event.link;
    source.target = '_blank';
    source.rel = 'noopener';
    actions.appendChild(source);
  }
  row.append(info, status, actions);
  return row;
}

function renderReleaseStatus() {
  const checked = releases.checkedAt ? 'Last checked ' + PFAReleases.formatIst(releases.checkedAt) + '.' : 'Not checked yet.';
  els.releaseStatus.textContent = checkingReleases ? 'Checking TTD\u2026' : releaseError ? releaseError + ' ' + checked : checked;
  els.releaseStatus.classList.toggle('warn', !checkingReleases && !!releaseError);
  els.btnCheckReleases.disabled = checkingReleases;
}

function renderReleases() {
  renderReleaseStatus();
  els.releaseList.replaceChildren(...(releases.events.length
    ? PFAReleases.groupByService(releases.events).map(releaseRow)
    : [el('div', 'people-empty', releases.checkedAt
      ? 'TTD\u2019s latest announcements have no upcoming release times.'
      : 'Release times appear here once TTD has been checked.')]));
  renderNextRelease();
}

let nextShown = '';

function renderNextRelease() {
  const next = releases.events.find((e) => e.at > Date.now());
  nextShown = next ? next.id : '';
  if (!next) {
    els.nextRelease.replaceChildren(el('div', 'people-empty', checkingReleases ? 'Checking TTD\u2026' : 'No upcoming release announced.'));
    return;
  }
  const count = el('div', 'release-count', PFAReleases.countdownText(next));
  count.dataset.id = next.id;
  els.nextRelease.replaceChildren(
    el('div', 'release-title', next.title + (next.kind === 'closes' ? ' closes' : '')),
    count,
    el('div', 'release-when', PFAReleases.formatIst(next.at))
  );
}

// Once a second, only while this tab is on screen: updates the numbers in
// place, and checks TTD News again when the saved dates are a few hours old.
function tickCountdowns() {
  if (document.hidden) return;
  autoCheckReleases();
  if (!releases.events.length) return;
  const next = releases.events.find((e) => e.at > Date.now());
  if ((next ? next.id : '') !== nextShown) renderReleases();
  const byId = new Map(releases.events.map((e) => [e.id, e]));
  document.querySelectorAll('.release-count').forEach((node) => {
    const event = byId.get(node.dataset.id);
    if (event) node.textContent = PFAReleases.countdownText(event);
  });
}

async function checkReleases() {
  if (checkingReleases) return;
  checkingReleases = true;
  lastReleaseAttempt = Date.now();
  releaseError = '';
  renderReleases();
  try {
    releases = await PFAReleases.refresh();
    if (releases.missed.length) {
      releaseError = (releases.missed[0] === 'news' ? 'TTD News' : 'The TTD dashboard') + ' didn\u2019t answer this time.';
    }
  } catch (e) {
    releaseError = 'Couldn\u2019t reach TTD; it will try again later.';
  }
  checkingReleases = false;
  renderReleases();
}

function autoCheckReleases() {
  if (PFAReleases.isDue(releases) && Date.now() - lastReleaseAttempt >= RELEASE_RETRY_MS) checkReleases();
}

// ---------- Notifications ----------

// Saved as soon as they change; the background script sets the alarms.
async function renderAlerts() {
  const settings = await PFAAlerts.load();
  els.alertsMinutes.replaceChildren(...PFAAlerts.MINUTE_CHOICES.map((n) => {
    const option = el('option', '', n + ' minutes before');
    option.value = String(n);
    return option;
  }));
  els.alertsMinutes.value = String(settings.minutes);
  els.alertsServices.replaceChildren(...PFAAlerts.services().map((name) => {
    const label = el('label', 'alert-check');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = name;
    box.checked = settings.chosen.includes(name);
    label.append(box, name);
    return label;
  }));
}

async function handleAlertsChange() {
  const chosen = Array.from(els.alertsServices.querySelectorAll('input:checked')).map((box) => box.value);
  await PFAAlerts.save({ minutes: Number(els.alertsMinutes.value), chosen });
  setStatus(chosen.length
    ? 'Reminders set for ' + chosen.length + (chosen.length === 1 ? ' service.' : ' services.')
    : 'Nothing ticked, so notifications are off.', 'ready');
}

function initialTabFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get('tab');
  return ['general', 'pilgrims', 'bookings', 'releases', 'settings'].includes(tab) ? tab : 'general';
}

async function init() {
  cacheEls();
  bindEvents();
  await loadState();
  releases = await PFAReleases.load();
  await renderAlerts();
  renderProfileSelect();
  renderProfileIntoForm(state.currentProfile || '');
  switchTab(initialTabFromUrl());
  setStatus('Ready.', 'ready');
  autoCheckReleases();
  setInterval(tickCountdowns, 1000);
  await refreshTtdStatus();
  setInterval(() => { if (!document.hidden) refreshTtdStatus(); }, TTD_CHECK_INTERVAL_MS);
}

document.addEventListener('DOMContentLoaded', init);
