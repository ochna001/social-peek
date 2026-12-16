(() => {
  'use strict';

  const DEFAULT_SETTINGS = {
    longPressEnabled: true,
    rightClickEnabled: true,
    altClickEnabled: true,
    holdDurationMs: 350,
    globalStealth: false,
    globalStoryStealth: false,
    blockTyping: true
  };

  const checkboxes = [
    'longPressEnabled',
    'rightClickEnabled',
    'altClickEnabled',
    'globalStealth',
    'globalStoryStealth',
    'blockTyping'
  ];

  const holdSlider = document.getElementById('holdDurationMs');
  const holdValue = document.getElementById('holdValue');
  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');

  chrome.storage.local.get(DEFAULT_SETTINGS, (cfg) => {
    for (const id of checkboxes) {
      const el = document.getElementById(id);
      if (el) el.checked = Boolean(cfg[id]);
    }
    holdSlider.value = cfg.holdDurationMs;
    holdValue.textContent = `${cfg.holdDurationMs}ms`;
  });

  for (const id of checkboxes) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.addEventListener('change', () => {
      chrome.storage.local.set({ [id]: el.checked });
    });
  }

  holdSlider.addEventListener('input', () => {
    const val = Number(holdSlider.value);
    holdValue.textContent = `${val}ms`;
    chrome.storage.local.set({ holdDurationMs: val });
  });

  // Query live Messenger tab status if active
  if (chrome.tabs?.query) {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || !tab.id) return;
      chrome.tabs.sendMessage(tab.id, { type: 'MP_GET_STATUS' }, (res) => {
        if (chrome.runtime.lastError || !res || !res.ok) return;
        const st = res.state || {};
        statusDot.classList.add('active');
        const totalBlocked = (st.blockedCount || 0) + (st.storyBlockedCount || 0);
        if (st.activeUrlStoryIsStealth || st.globalStoryStealth) {
          statusText.textContent = `Story Unseen ON · ${st.storyBlockedCount || 0} story blocked`;
        } else if (st.globalStealth) {
          statusText.textContent = `Global Chat Unseen ON · ${totalBlocked} blocked`;
        } else if (st.activeUrlIsStealth) {
          statusText.textContent = `Current chat Unseen · ${totalBlocked} blocked`;
        } else {
          statusText.textContent = `Ready · ${totalBlocked} blocked`;
        }
      });
    });
  }
})();
