'use strict';

/**
 * Background script: opens the full page from the toolbar icon, and runs the
 * release notifications (alerts.js) when the user has turned them on. The
 * extension never executes remote code - all logic ships inside this package.
 */

// Chrome runs this as a service worker; Firefox loads the files listed in
// manifest.json instead.
if (typeof importScripts === 'function') importScripts('releases.js', 'bookings.js', 'alerts.js');

// The toolbar icon opens the extension in a full browser tab. The full page
// is also the options page, so an already open one is brought to the front.
chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});

chrome.runtime.onInstalled.addListener(() => PFAAlerts.sync());
chrome.runtime.onStartup.addListener(() => PFAAlerts.startup());
chrome.alarms.onAlarm.addListener((alarm) => PFAAlerts.handleAlarm(alarm.name));
chrome.notifications.onClicked.addListener((id) => PFAAlerts.handleClick(id));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.alerts || changes.releases)) PFAAlerts.sync();
});
