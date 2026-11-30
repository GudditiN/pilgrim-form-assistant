'use strict';

/**
 * Minimal service worker. My Assistant makes no network requests
 * and does not fetch or execute any remote code - all logic ships inside
 * this extension package.
 */
chrome.runtime.onInstalled.addListener(() => {
  console.log('My Assistant installed.');
});
