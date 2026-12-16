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

  const PLATFORMS = [
    { key: 'messenger', label: 'Messenger Chats', color: '#0084ff' },
    { key: 'fbStories', label: 'Facebook Stories', color: '#3b82f6' },
    { key: 'igStories', label: 'Instagram Stories', color: '#e1306c' },
    { key: 'igDms', label: 'Instagram DMs', color: '#a855f7' }
  ];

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

  const tabControls = document.getElementById('tabControls');
  const tabAnalytics = document.getElementById('tabAnalytics');
  const viewControls = document.getElementById('viewControls');
  const viewAnalytics = document.getElementById('viewAnalytics');

  const kpiPeeks = document.getElementById('kpiPeeks');
  const kpiBlocked = document.getElementById('kpiBlocked');
  const kpiTyping = document.getElementById('kpiTyping');
  const dailyChart = document.getElementById('dailyChart');
  const platformList = document.getElementById('platformList');
  const sinceLabel = document.getElementById('sinceLabel');
  const resetStatsBtn = document.getElementById('resetStatsBtn');

  // ---------- Tab Switching ----------

  function setTab(name) {
    const isAnalytics = name === 'analytics';
    tabControls.classList.toggle('active', !isAnalytics);
    tabAnalytics.classList.toggle('active', isAnalytics);
    tabControls.setAttribute('aria-selected', String(!isAnalytics));
    tabAnalytics.setAttribute('aria-selected', String(isAnalytics));
    viewControls.classList.toggle('hidden', isAnalytics);
    viewAnalytics.classList.toggle('hidden', !isAnalytics);
  }

  tabControls.addEventListener('click', () => setTab('controls'));
  tabAnalytics.addEventListener('click', () => setTab('analytics'));

  // ---------- Settings Sync ----------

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

  // ---------- Local Privacy Analytics Rendering ----------

  function dateKeyOffset(daysAgo) {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const label = d.toLocaleDateString([], { weekday: 'short' }).slice(0, 2);
    return { key: `${y}-${m}-${day}`, label };
  }

  function renderStats(raw) {
    const st = raw && typeof raw === 'object' ? raw : {};
    const totalPeeks = Number(st.totalPeeks) || 0;
    const totalSeen = Number(st.totalSeenBlocked) || 0;
    const totalTyping = Number(st.totalTypingBlocked) || 0;

    kpiPeeks.textContent = String(totalPeeks);
    kpiBlocked.textContent = String(totalSeen);
    kpiTyping.textContent = String(totalTyping);

    if (st.sinceTs) {
      const dt = new Date(st.sinceTs).toLocaleDateString([], { month: 'short', day: 'numeric' });
      sinceLabel.textContent = `100% local · Since ${dt}`;
    } else {
      sinceLabel.textContent = '100% local · Ready';
    }

    // 7-day activity chart
    const daily = (st.daily && typeof st.daily === 'object') ? st.daily : {};
    const days = [];
    let maxVal = 1;
    for (let i = 6; i >= 0; i--) {
      const info = dateKeyOffset(i);
      const bucket = daily[info.key] || { peeks: 0, blocked: 0 };
      const peeks = Number(bucket.peeks) || 0;
      const blocked = Number(bucket.blocked) || 0;
      maxVal = Math.max(maxVal, peeks, blocked);
      days.push({ ...info, peeks, blocked });
    }

    dailyChart.replaceChildren();
    for (const d of days) {
      const col = document.createElement('div');
      col.className = 'day-col';
      col.title = `${d.key}: ${d.peeks} peeks, ${d.blocked} seen blocked`;

      const bars = document.createElement('div');
      bars.className = 'day-bars';

      const bPeek = document.createElement('div');
      bPeek.className = `bar bar-peek${d.peeks === 0 ? ' bar-empty' : ''}`;
      bPeek.style.height = `${Math.max(4, Math.round((d.peeks / maxVal) * 48))}px`;

      const bBlock = document.createElement('div');
      bBlock.className = `bar bar-block${d.blocked === 0 ? ' bar-empty' : ''}`;
      bBlock.style.height = `${Math.max(4, Math.round((d.blocked / maxVal) * 48))}px`;

      const lbl = document.createElement('div');
      lbl.className = 'day-lbl';
      lbl.textContent = d.label;

      bars.append(bPeek, bBlock);
      col.append(bars, lbl);
      dailyChart.appendChild(col);
    }

    // Platform breakdown bars
    const byPlat = (st.byPlatform && typeof st.byPlatform === 'object') ? st.byPlatform : {};
    let maxPlatTotal = 1;
    const rows = PLATFORMS.map((p) => {
      const entry = byPlat[p.key] || { peeks: 0, blocked: 0 };
      const peeks = Number(entry.peeks) || 0;
      const blocked = Number(entry.blocked) || 0;
      const sum = peeks + blocked;
      if (sum > maxPlatTotal) maxPlatTotal = sum;
      return { ...p, peeks, blocked, sum };
    });

    platformList.replaceChildren();
    for (const r of rows) {
      const row = document.createElement('div');
      row.className = 'plat-row';

      const head = document.createElement('div');
      head.className = 'plat-head';

      const name = document.createElement('span');
      name.className = 'plat-name';
      name.textContent = r.label;

      const nums = document.createElement('span');
      nums.className = 'plat-nums';
      nums.textContent = `${r.peeks} peek · ${r.blocked} blocked`;

      head.append(name, nums);

      const track = document.createElement('div');
      track.className = 'plat-track';
      const fill = document.createElement('div');
      fill.className = 'plat-fill';
      fill.style.background = r.color;
      fill.style.width = r.sum > 0 ? `${Math.max(6, Math.round((r.sum / maxPlatTotal) * 100))}%` : '0%';
      track.appendChild(fill);

      row.append(head, track);
      platformList.appendChild(row);
    }
  }

  chrome.storage.local.get({ mpStats: null }, (res) => {
    renderStats(res.mpStats);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.mpStats) {
      renderStats(changes.mpStats.newValue);
    }
  });

  // Two-click confirmation on Reset Stats
  let resetArmed = false;
  let resetTimer = null;
  resetStatsBtn.addEventListener('click', () => {
    if (!resetArmed) {
      resetArmed = true;
      resetStatsBtn.textContent = 'Confirm Reset?';
      resetTimer = setTimeout(() => {
        resetArmed = false;
        resetStatsBtn.textContent = 'Reset Stats';
      }, 3000);
      return;
    }
    clearTimeout(resetTimer);
    resetArmed = false;
    resetStatsBtn.textContent = 'Reset Stats';
    const fresh = {
      totalPeeks: 0,
      totalSeenBlocked: 0,
      totalTypingBlocked: 0,
      byPlatform: {
        messenger: { peeks: 0, blocked: 0 },
        fbStories: { peeks: 0, blocked: 0 },
        igStories: { peeks: 0, blocked: 0 },
        igDms: { peeks: 0, blocked: 0 }
      },
      daily: {},
      sinceTs: Date.now()
    };
    chrome.storage.local.set({ mpStats: fresh });
  });

  // ---------- Query Live Tab Status ----------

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
          statusText.textContent = `Ready · ${totalBlocked} blocked this session`;
        }
      });
    });
  }
})();
