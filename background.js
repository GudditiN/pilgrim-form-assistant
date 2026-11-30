'use strict';

/**
 * Minimal service worker. My Assistant makes no network requests
 * and does not fetch or execute any remote code - all logic ships inside
 * this extension package.
 */

// The toolbar icon opens the extension in a full browser tab. The full page
// is also the options page, so an already open one is brought to the front.
chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});

chrome.runtime.onInstalled.addListener(() => {
  console.log('My Assistant installed.');
});
