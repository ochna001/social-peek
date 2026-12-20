// Shared by the isolated content script and popup. Never forward free-form page data.
function socialPeekReport(health, watchdog = false) {
  const sites = ['facebook', 'instagram', 'messenger'];
  const checks = ['ws', 'http', 'restore', 'i64', 'unvault', 'maw', 'relay', 'fb_story_q', 'dtsg', 'ig_story_q'];
  const codes = ['VAULT_MOD_MISSING', 'VAULT_STILL_ENCODED', 'FB_STORY_GQL_ERR', 'IG_STORY_GQL_ERR'];
  const site = sites.includes(health?.site) ? health.site : 'unknown';
  const failed = checks.filter(id => Array.isArray(health?.checks) &&
    health.checks.some(c => c?.id === id && c.ok === false));
  const warnings = codes.filter(code => Array.isArray(health?.warnings) &&
    health.warnings.some(w => w?.code === code));
  if (watchdog) warnings.push('NO_RECEIPT_OBSERVED');
  const version = chrome.runtime.getManifest().version;
  const url = new URL('https://github.com/ochna001/social-peek-extension/issues/new');
  url.searchParams.set('title', '[Meta Change] ' + site + ' · ' + (failed.join(', ') || 'Hook warning'));
  url.searchParams.set('body', [
    'Social Peek v' + version,
    'Site — ' + site,
    'Failed checks — ' + (failed.join(', ') || 'none'),
    'Warnings — ' + (warnings.join(', ') || 'none'),
    '',
    'Public issue. Leave out messages, account details, cookies and tokens.'
  ].join('\n'));
  return url.href;
}
