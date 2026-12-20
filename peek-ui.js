(() => {
  'use strict';

  const NS = 'MESSENGER_PEEK_V1';
  const DEFAULT_SETTINGS = {
    longPressEnabled: true,
    rightClickEnabled: true,
    altClickEnabled: true,
    holdDurationMs: 350,
    globalStealth: false,
    globalStoryStealth: false,
    blockTyping: true
  };

  let settings = { ...DEFAULT_SETTINGS };
  let stealthState = {
    globalStealth: false,
    globalStoryStealth: false,
    blockTyping: true,
    stealthThreadIds: [],
    stealthStoryBuckets: [],
    activeUrlThread: null,
    activeUrlIsStealth: false,
    activeUrlStoryBucket: null,
    activeUrlStoryIsStealth: false,
    blockedCount: 0,
    storyBlockedCount: 0,
    activeThreadBlockedCount: 0
  };

  let reqCounter = 0;
  const pendingReqs = new Map();

  let currentOverlay = null;
  let currentPeekAnchor = null;
  let currentPeekData = null;

  // Long-press tracking
  let pressTimer = null;
  let visualTimer = null;
  let pressingEl = null;
  let pressStartX = 0;
  let pressStartY = 0;
  let suppressClickUntil = 0;

  // ---------- Bridge to stealth-hook.js (MAIN world) ----------

  function callMain(type, payload = {}, timeoutMs = 4500) {
    return new Promise((resolve, reject) => {
      const reqId = `mp_${++reqCounter}_${Date.now()}`;
      const timer = setTimeout(() => {
        pendingReqs.delete(reqId);
        reject(new Error('Timed out waiting for Messenger page bridge.'));
      }, timeoutMs);

      pendingReqs.set(reqId, { resolve, reject, timer });
      window.postMessage({ ns: NS, dir: 'UI_TO_MAIN', type, reqId, ...payload }, location.origin);
    });
  }

  // ---------- Local On-Device Privacy Stats (Zero External Tracking) ----------

  function createEmptyStats() {
    return {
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
      sinceTs: new Date().setHours(0, 0, 0, 0)
    };
  }

  function todayKey() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  // Rebuild only the supported aggregate fields on each write.
  function aggregateStats(saved) {
    const result = createEmptyStats();
    const count = n => Number.isSafeInteger(n) && n > 0 ? n : 0;
    const bucket = b => ({ peeks: count(b?.peeks), blocked: count(b?.blocked) });
    for (const key of ['totalPeeks', 'totalSeenBlocked', 'totalTypingBlocked']) {
      result[key] = count(saved?.[key]);
    }
    for (const key of Object.keys(result.byPlatform)) {
      result.byPlatform[key] = bucket(saved?.byPlatform?.[key]);
    }
    if (count(saved?.sinceTs) && saved.sinceTs <= Date.now()) {
      result.sinceTs = new Date(saved.sinceTs).setHours(0, 0, 0, 0);
    }
    for (const [day, value] of Object.entries(saved?.daily || {})) {
      if (/^\d{4}-\d\d-\d\d$/.test(day)) result.daily[day] = bucket(value);
    }
    return result;
  }

  let statsQueue = Promise.resolve();

  function recordLocalStat(platform, eventType, kind = 'seen') {
    if (!chrome?.storage?.local || !['messenger', 'fbStories', 'igStories', 'igDms'].includes(platform)) return;
    statsQueue = statsQueue.then(() => new Promise((resolve) => {
      chrome.storage.local.get({ mpStats: null }, (res) => {
        const st = aggregateStats(res?.mpStats);
        const day = todayKey();
        if (!st.daily[day]) st.daily[day] = { peeks: 0, blocked: 0 };

        if (eventType === 'peek') {
          st.totalPeeks = (st.totalPeeks || 0) + 1;
          st.byPlatform[platform].peeks = (st.byPlatform[platform].peeks || 0) + 1;
          st.daily[day].peeks = (st.daily[day].peeks || 0) + 1;
        } else if (eventType === 'blocked') {
          if (kind === 'typing') {
            st.totalTypingBlocked = (st.totalTypingBlocked || 0) + 1;
          } else {
            st.totalSeenBlocked = (st.totalSeenBlocked || 0) + 1;
            st.byPlatform[platform].blocked = (st.byPlatform[platform].blocked || 0) + 1;
            st.daily[day].blocked = (st.daily[day].blocked || 0) + 1;
          }
        }

        // Keep only the last 14 days of daily buckets
        const keys = Object.keys(st.daily).sort();
        while (keys.length > 14) {
          const oldest = keys.shift();
          delete st.daily[oldest];
        }

        chrome.storage.local.set({ mpStats: st }, () => resolve());
      });
    })).catch(() => {});
  }

  let latestHealth = null;
  let watchdogTimer = null;
  let watchdogAlert = false;
  let watchdogBaseline = { isStory: false, count: 0 };

  function clearStealthWatchdog() {
    if (watchdogTimer) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
    watchdogAlert = false;
  }

  function armStealthWatchdog(isStory) {
    clearStealthWatchdog();
    const base = isStory ? stealthState.storyBlockedCount : stealthState.blockedCount;
    watchdogBaseline = { isStory, count: base };
    watchdogTimer = setTimeout(() => {
      watchdogTimer = null;
      const nowCount = isStory ? stealthState.storyBlockedCount : stealthState.blockedCount;
      const stillInStealth = isStory
        ? (stealthState.activeUrlStoryIsStealth || stealthState.globalStoryStealth)
        : (stealthState.activeUrlIsStealth || stealthState.globalStealth);
      if (stillInStealth && nowCount <= watchdogBaseline.count) {
        watchdogAlert = true;
        renderStealthBanner();
      }
    }, 6000);
  }

  function attachHealthWarningBanner(cardEl, afterEl, health) {
    if (!health || (health.stealthSafe && (!health.warnings || health.warnings.length === 0))) return;
    const existing = cardEl.querySelector('.mp-health-warn');
    if (existing) existing.remove();

    const bar = document.createElement('div');
    bar.className = 'mp-health-warn';
    const msg = document.createElement('span');
    const firstWarn = health.warnings && health.warnings[0] ? health.warnings[0].message : '';
    const failedLabels = (health.checks || []).filter(c => c.critical && !c.ok).map(c => c.label);
    msg.textContent = firstWarn
      ? `⚠️ ${firstWarn}`
      : `⚠️ Meta change detected (${failedLabels.join(', ')}) — Stealth Mode may not block Seen.`;
    const link = document.createElement('a');
    link.href = socialPeekReport(health);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'GitHub report';
    bar.append(msg, link);
    afterEl.insertAdjacentElement('afterend', bar);
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== location.origin || !ev.data || ev.data.ns !== NS || ev.data.dir !== 'MAIN_TO_UI') {
      return;
    }
    const { type, reqId } = ev.data;

    if (type === 'ACCOUNT_CHANGED') {
      clearPressTimers();
      closePeekModal();
      clearStealthWatchdog();
      latestHealth = null;
      return;
    }

    if (type === 'STATS_EVENT' && ev.data.event === 'blocked') {
      recordLocalStat(ev.data.platform, 'blocked', ev.data.kind || 'seen');
      return;
    }

    if (type === 'HEALTH_UPDATE' && ev.data.health) {
      latestHealth = ev.data.health;
      if (currentOverlay) {
        const cardEl = currentOverlay.querySelector('.mp-card, .mp-story-card');
        const headerEl = cardEl && cardEl.querySelector('.mp-header');
        if (cardEl && headerEl) attachHealthWarningBanner(cardEl, headerEl, latestHealth);
      }
    }

    if (type === 'STEALTH_UPDATE') {
      const prevChatBlocked = stealthState.blockedCount;
      const prevStoryBlocked = stealthState.storyBlockedCount;
      stealthState = {
        globalStealth: Boolean(ev.data.globalStealth),
        globalStoryStealth: Boolean(ev.data.globalStoryStealth),
        blockTyping: Boolean(ev.data.blockTyping),
        stealthThreadIds: ev.data.stealthThreadIds || [],
        stealthStoryBuckets: ev.data.stealthStoryBuckets || [],
        activeUrlThread: ev.data.activeUrlThread || null,
        activeUrlIsStealth: Boolean(ev.data.activeUrlIsStealth),
        activeUrlStoryBucket: ev.data.activeUrlStoryBucket || null,
        activeUrlStoryIsStealth: Boolean(ev.data.activeUrlStoryIsStealth),
        blockedCount: ev.data.blockedCount || 0,
        storyBlockedCount: ev.data.storyBlockedCount || 0,
        activeThreadBlockedCount: ev.data.activeThreadBlockedCount || 0
      };
      if (
        (watchdogBaseline.isStory && stealthState.storyBlockedCount > prevStoryBlocked) ||
        (!watchdogBaseline.isStory && stealthState.blockedCount > prevChatBlocked)
      ) {
        clearStealthWatchdog();
      }
      renderStealthBanner();
    }

    if (reqId && pendingReqs.has(reqId)) {
      const entry = pendingReqs.get(reqId);
      clearTimeout(entry.timer);
      pendingReqs.delete(reqId);
      if (type === 'PEEK_RESULT' && !ev.data.ok) {
        entry.reject(new Error(ev.data.error || 'Peek failed'));
      } else {
        entry.resolve(ev.data);
      }
    }
  });

  // ---------- Settings Sync ----------

  function applySettingsToMain() {
    window.postMessage({
      ns: NS,
      dir: 'UI_TO_MAIN',
      type: 'SET_CONFIG',
      globalStealth: settings.globalStealth,
      globalStoryStealth: settings.globalStoryStealth,
      blockTyping: settings.blockTyping
    }, location.origin);
  }

  if (chrome?.storage?.local) {
    chrome.storage.local.get(DEFAULT_SETTINGS, (stored) => {
      settings = { ...DEFAULT_SETTINGS, ...stored };
      applySettingsToMain();
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      for (const [k, { newValue }] of Object.entries(changes)) {
        settings[k] = newValue;
      }
      applySettingsToMain();
    });
  }

  // Allow popup.js to query live stealth status & hook health from the active tab
  if (chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.type === 'MP_GET_STATUS') {
        callMain('GET_STEALTH_STATUS', {}, 1500)
          .then((res) => sendResponse({ ok: true, state: res }))
          .catch(() => sendResponse({ ok: true, state: stealthState }));
        return true;
      }
      if (msg && msg.type === 'MP_GET_HEALTH') {
        callMain('GET_HEALTH_CHECK', {}, 1500)
          .then((res) => {
            latestHealth = res.health || latestHealth;
            sendResponse({ ok: true, health: latestHealth });
          })
          .catch(() => sendResponse({ ok: false, health: latestHealth }));
        return true;
      }
    });
  }

  // ---------- Sidebar Thread, FB Story & Instagram Story/DM Detection ----------

  function isInstagramHost() {
    return location.hostname.includes('instagram.com');
  }

  const IG_RESERVED_PATHS = new Set([
    'p', 'reel', 'reels', 'stories', 'explore', 'direct', 'accounts',
    'tv', 'tags', 'locations', 'audio', 'ar', 'about', 'legal', 'developer'
  ]);

  function extractIgUsernameFromHref(href) {
    if (!href) return '';
    const m = String(href).match(/^\/([A-Za-z0-9._]+)\/?(?:[?#]|$)/);
    if (!m) return '';
    const u = m[1];
    return IG_RESERVED_PATHS.has(u.toLowerCase()) ? '' : u;
  }

  function findIgStoryTarget(target) {
    if (!isInstagramHost()) return null;
    if (!target || !(target instanceof Element)) return null;
    if (target.closest('#mp-overlay') || target.closest('#mp-stealth-banner')) return null;

    const btn = target.closest('[role="button"], [role="menuitem"], button, a');
    if (!btn) return null;

    // 1. Story tray button: aria-label="Story by <username>, ..."
    const aria = (btn.getAttribute('aria-label') || '').trim();
    const ariaMatch = aria.match(/^Story by\s+([^,]+)/i);
    if (ariaMatch) {
      return {
        kind: 'ig_story',
        anchor: btn,
        username: ariaMatch[1].trim(),
        bucketId: ariaMatch[1].trim().toLowerCase()
      };
    }

    // 2. Direct /stories/highlights/<id>/ link
    const href = btn.getAttribute('href') || '';
    const hlHrefMatch = href.match(/^\/stories\/highlights\/(\d+)/);
    if (hlHrefMatch) {
      const tile = btn.closest('li') || btn;
      const img = tile.querySelector('img');
      const rawText = (tile.innerText || tile.textContent || '').trim().split('\n')[0].trim();
      const altClean = ((img && img.getAttribute('alt')) || '').replace(/(?:'s|’s)?\s*story highlight.*$/i, '').trim();
      return {
        kind: 'ig_highlight',
        anchor: btn,
        highlightId: `highlight:${hlHrefMatch[1]}`,
        username: extractIgUsernameFromHref(location.pathname),
        title: rawText || altClean,
        coverUrl: (img && img.src) || '',
        highlightIndex: -1,
        bucketId: `highlight:${hlHrefMatch[1]}`
      };
    }

    // 3. Direct /stories/<username>/ link
    const hrefMatch = href.match(/^\/stories\/([^/?#]+)/);
    if (hrefMatch && hrefMatch[1] !== 'highlights' && hrefMatch[1] !== 'create') {
      return {
        kind: 'ig_story',
        anchor: btn,
        username: hrefMatch[1],
        bucketId: hrefMatch[1].toLowerCase()
      };
    }

    // 4. Profile Story Highlights tray circles (Polaris <div role="button"> inside horizontal <ul> above profile tabs)
    if (!btn.closest('nav') && !btn.closest('[role="dialog"]') && !btn.closest('article') && !location.pathname.startsWith('/direct')) {
      const profileUser = extractIgUsernameFromHref(location.pathname);
      if (profileUser && !/^\/(?:p|reel|reels|explore|accounts)\//i.test(href) && !/\/(?:followers|following)\b/i.test(href)) {
        const tile = btn.closest('li') || btn;
        const imgs = tile.querySelectorAll('img');
        if (imgs.length === 1) {
          const img = imgs[0];
          const r = img.getBoundingClientRect();
          const alt = (img.getAttribute('alt') || '').trim();
          const isProfilePicAlt = /profile picture$/i.test(alt);
          const isHighlightAlt = /highlight/i.test(alt);
          const isSquareThumb = r.width >= 44 && r.width <= 112 && r.height >= 44 && r.height <= 112 && Math.abs(r.width - r.height) <= 12;

          if (isSquareThumb && (!isProfilePicAlt || isHighlightAlt)) {
            const tablist = document.querySelector('main [role="tablist"], [role="tablist"]');
            const tileRect = tile.getBoundingClientRect();
            const isAboveTabs = tablist
              ? tileRect.bottom <= tablist.getBoundingClientRect().top + 28
              : Boolean(tile.closest('header, ul') && tileRect.top < 720);

            if (isHighlightAlt || (isAboveTabs && Boolean(tile.closest('ul, main')))) {
              let highlightIndex = -1;
              const parentList = tile.parentElement;
              if (parentList) {
                const siblings = Array.from(parentList.children).filter(el => {
                  const im = el.querySelector('img');
                  if (!im) return false;
                  const sr = im.getBoundingClientRect();
                  return sr.width >= 44 && sr.width <= 112 && Math.abs(sr.width - sr.height) <= 12;
                });
                highlightIndex = siblings.indexOf(tile);
              }
              const rawText = (tile.innerText || tile.textContent || '').trim().split('\n')[0].trim();
              const altClean = alt.replace(/(?:'s|’s)?\s*story highlight.*$/i, '').trim();
              const title = rawText || altClean;
              return {
                kind: 'ig_highlight',
                anchor: btn,
                highlightId: '',
                username: profileUser,
                title,
                coverUrl: img.src || '',
                highlightIndex,
                bucketId: profileUser.toLowerCase()
              };
            }
          }
        }
      }
    }

    // 5. Universal Story ring detection anywhere on Instagram
    //    (Feed post headers, Hover profile cards, Post modals, Profile pages)
    //    Instagram draws a small <canvas> ring around the avatar <img> whenever a user has an active Story.
    if (btn.closest('nav') || location.pathname.startsWith('/direct')) return null;

    const ringScope = btn.querySelector('canvas') ? btn
      : (btn.parentElement && btn.parentElement.querySelector('canvas') ? btn.parentElement : null);
    if (!ringScope) return null;

    const canvas = ringScope.querySelector('canvas');
    const img = ringScope.querySelector('img') || btn.querySelector('img');
    if (!canvas || !img) return null;

    const cRect = canvas.getBoundingClientRect();
    // Ensure this is an avatar ring (roughly 28px–220px), not a full-size media canvas
    if (cRect.width < 24 || cRect.width > 230 || cRect.height < 24 || cRect.height > 230) return null;

    // Resolve username: (a) img alt "<user>'s profile picture", (b) btn href, (c) nearby profile link, (d) profile URL
    let username = '';
    const alt = (img.getAttribute('alt') || '').trim();
    const altMatch = alt.match(/^([A-Za-z0-9._]+)(?:'s|’s)\s+profile picture/i);
    if (altMatch && !IG_RESERVED_PATHS.has(altMatch[1].toLowerCase())) {
      username = altMatch[1];
    }

    if (!username) {
      username = extractIgUsernameFromHref(href);
    }

    if (!username) {
      const container =
        btn.closest('header') ||
        btn.parentElement?.parentElement ||
        btn.closest('[role="dialog"]') ||
        btn.closest('article');
      if (container) {
        const links = container.querySelectorAll('a[href^="/"]');
        for (const a of links) {
          const u = extractIgUsernameFromHref(a.getAttribute('href'));
          if (u) { username = u; break; }
        }
      }
    }

    if (!username) {
      username = extractIgUsernameFromHref(location.pathname);
    }

    if (username) {
      return {
        kind: 'ig_story',
        anchor: btn,
        username,
        bucketId: username.toLowerCase()
      };
    }

    return null;
  }

  function findIgDmTarget(target) {
    if (!isInstagramHost() || !location.pathname.startsWith('/direct')) return null;
    if (!target || !(target instanceof Element)) return null;
    if (target.closest('#mp-overlay') || target.closest('#mp-stealth-banner')) return null;
    if (target.closest('[contenteditable="true"], [role="textbox"], textarea, input')) return null;

    // 1. Direct <a href="/direct/t/<id>"> link if present
    const link = target.closest('a[href*="/direct/t/"]');
    if (link) {
      const m = (link.getAttribute('href') || '').match(/\/direct\/t\/(\d+)/);
      if (m) {
        return {
          kind: 'ig_dm',
          anchor: link,
          threadId: m[1],
          fallbackTitle: extractDomFallback(link).name
        };
      }
    }

    // 2. Modern Instagram DM sidebar row (<div role="button"> or [role="listitem"] with avatar + name)
    const row = target.closest('[role="listitem"], [role="button"]');
    if (!row || !row.querySelector('img')) return null;
    const rect = row.getBoundingClientRect();
    // Sidebar thread rows live on the left side and are roughly 50-110px tall, >= 140px wide
    if (rect.width < 140 || rect.height < 42 || rect.height > 120 || rect.left > 480) return null;
    // Skip navigation bar links/buttons
    if (row.closest('nav')) return null;

    const fb = extractDomFallback(row);
    if (!fb.name || fb.name === 'Conversation') return null;

    return {
      kind: 'ig_dm',
      anchor: row,
      threadId: '',
      fallbackTitle: fb.name
    };
  }

  function findStoryAnchor(target) {
    if (isInstagramHost()) return null;
    if (!target || !(target instanceof Element)) return null;
    if (target.closest('#mp-overlay') || target.closest('#mp-stealth-banner')) return null;

    const anchor = target.closest('a[href*="/stories/"]');
    if (!anchor) return null;

    const href = anchor.getAttribute('href') || '';
    if (href.includes('/stories/create')) return null;
    const match = href.match(/\/stories\/(\d+)(?:\/([^/?#]+))?/);
    if (!match) return null;

    return {
      kind: 'story',
      anchor,
      bucketId: match[1],
      cardId: match[2] || ''
    };
  }

  function findThreadAnchor(target) {
    if (isInstagramHost()) return null;
    if (!target || !(target instanceof Element)) return null;
    if (target.closest('#mp-overlay') || target.closest('#mp-stealth-banner')) return null;

    const anchor = target.closest('a[href*="/t/"]');
    if (!anchor) return null;

    // Make sure it's a thread list row (not a random link inside an open message bubble)
    const href = anchor.getAttribute('href') || '';
    const match = href.match(/\/(?:e2ee\/)?t\/(\d+)/);
    if (!match) return null;

    // Avoid hijacking links inside the main open chat messages area
    const mainArea = anchor.closest('[role="main"]');
    if (mainArea && !anchor.closest('[role="navigation"]') && !anchor.closest('[aria-label*="Chats"]')) {
      return null;
    }

    return { kind: 'thread', anchor, threadId: match[1] };
  }

  function findPeekTarget(target) {
    return findIgStoryTarget(target) || findIgDmTarget(target) || findStoryAnchor(target) || findThreadAnchor(target);
  }

  function triggerPeek(found) {
    if (!found) return;
    if (found.kind === 'story') {
      recordLocalStat('fbStories', 'peek');
      openStoryPeekModal(found.bucketId, found.cardId, found.anchor, { isInstagram: false });
    } else if (found.kind === 'ig_story') {
      recordLocalStat('igStories', 'peek');
      openStoryPeekModal(found.bucketId, '', found.anchor, { isInstagram: true, username: found.username });
    } else if (found.kind === 'ig_highlight') {
      recordLocalStat('igStories', 'peek');
      openStoryPeekModal(found.highlightId || found.bucketId, '', found.anchor, {
        isInstagram: true,
        isHighlight: true,
        highlightId: found.highlightId || '',
        username: found.username || '',
        title: found.title || '',
        coverUrl: found.coverUrl || '',
        highlightIndex: typeof found.highlightIndex === 'number' ? found.highlightIndex : -1
      });
    } else if (found.kind === 'ig_dm') {
      recordLocalStat('igDms', 'peek');
      openPeekModal(found.threadId, found.anchor, { isInstagram: true, fallbackTitle: found.fallbackTitle });
    } else {
      recordLocalStat('messenger', 'peek');
      openPeekModal(found.threadId, found.anchor, { isInstagram: false });
    }
  }

  function extractStoryDomFallback(anchor) {
    const aria = (anchor.getAttribute('aria-label') || '').trim();
    const igMatch = aria.match(/^Story by\s+([^,]+)/i);
    const ariaName = igMatch
      ? igMatch[1].trim()
      : aria.replace(/'s\s+Story.*$/i, '').replace(/'s$/i, '').trim();
    const imgs = Array.from(anchor.querySelectorAll('img')).map(i => i.src).filter(Boolean);
    const svgImgs = Array.from(anchor.querySelectorAll('image'))
      .map(i => i.getAttribute('xlink:href') || i.getAttribute('href'))
      .filter(Boolean);
    const allImgs = [...imgs, ...svgImgs];
    const leafSpans = Array.from(anchor.querySelectorAll('span'))
      .filter(s => s.children.length === 0)
      .map(s => (s.textContent || '').trim())
      .filter(t => t.length > 0);

    return {
      ownerName: ariaName || leafSpans[0] || 'Story',
      thumbUrl: allImgs[0] || '',
      avatarUrl: allImgs[1] || allImgs[0] || ''
    };
  }

  function extractDomFallback(anchor) {
    const img = anchor.querySelector('img');
    const svgImg = anchor.querySelector('image');
    const avatarUrl =
      (img && img.src) ||
      (svgImg && (svgImg.getAttribute('xlink:href') || svgImg.getAttribute('href'))) ||
      '';
    const leafSpans = Array.from(anchor.querySelectorAll('span'))
      .filter((s) => s.children.length === 0)
      .map((s) => (s.textContent || '').trim())
      .filter((t) =>
        t.length > 0 &&
        t !== 'Unread message:' &&
        t !== 'Active now' &&
        !/^[·•]$/.test(t) &&
        !/^\d+\s*[smhdwy]$/i.test(t)
      );

    const name = leafSpans[0] || 'Conversation';
    const snippet = leafSpans.find((t, idx) => idx > 0 && t !== name && t.length > 1) || '';
    return {
      name,
      avatarUrl,
      snippet
    };
  }

  // ---------- Long-Press / Right-Click / Alt+Click Listeners ----------

  function clearPressTimers() {
    if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
    if (visualTimer) { clearTimeout(visualTimer); visualTimer = null; }
    if (pressingEl) {
      pressingEl.classList.remove('mp-pressing');
      pressingEl = null;
    }
  }

  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (!settings.longPressEnabled && !(settings.altClickEnabled && e.altKey)) return;

    const found = findPeekTarget(e.target);
    if (!found) return;

    if (settings.altClickEnabled && e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      suppressClickUntil = Date.now() + 700;
      triggerPeek(found);
      return;
    }

    if (!settings.longPressEnabled) return;

    clearPressTimers();
    pressStartX = e.clientX;
    pressStartY = e.clientY;
    const rowEl = found.anchor;

    visualTimer = setTimeout(() => {
      pressingEl = rowEl;
      rowEl.classList.add('mp-pressing');
    }, 105);

    pressTimer = setTimeout(() => {
      clearPressTimers();
      suppressClickUntil = Date.now() + 800;
      triggerPeek(found);
    }, Math.max(180, Number(settings.holdDurationMs) || 350));
  }, true);

  document.addEventListener('pointermove', (e) => {
    if (!pressTimer) return;
    if (Math.hypot(e.clientX - pressStartX, e.clientY - pressStartY) > 9) {
      clearPressTimers();
    }
  }, true);

  document.addEventListener('pointerup', clearPressTimers, true);
  document.addEventListener('pointercancel', clearPressTimers, true);
  document.addEventListener('scroll', clearPressTimers, true);

  // Suppress Messenger/Facebook navigation click right after a long-press triggers!
  window.addEventListener('click', (e) => {
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }
  }, true);

  // Right-click on chat row or story tile opens iOS Peek (hold Shift + Right-Click for normal browser menu)
  document.addEventListener('contextmenu', (e) => {
    if (!settings.rightClickEnabled || e.shiftKey) return;
    const found = findPeekTarget(e.target);
    if (!found) return;
    e.preventDefault();
    e.stopPropagation();
    triggerPeek(found);
  }, true);

  // Escape closes overlay
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && currentOverlay) {
      closePeekModal();
    }
  });

  // ---------- Toast ----------

  let toastTimer = null;
  function showToast(text) {
    const old = document.getElementById('mp-toast');
    if (old) old.remove();
    const el = document.createElement('div');
    el.id = 'mp-toast';
    el.textContent = text;
    document.body.appendChild(el);
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.remove(), 2400);
  }

  // ---------- Formatting ----------

  function formatTime(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function formatSeparator(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) return `Today ${formatTime(ms)}`;
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' · ' + formatTime(ms);
  }

  function initials(name) {
    const parts = (name || '?').trim().split(/\s+/);
    return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || '?';
  }

  // ---------- Peek Modal Rendering ----------

  function closePeekModal() {
    if (currentOverlay) {
      currentOverlay.remove();
      currentOverlay = null;
    }
    currentPeekAnchor = null;
    currentPeekData = null;
  }

  function setSubtitle(el, text) {
    el.replaceChildren();
    const dot = document.createElement('span');
    dot.className = 'mp-subtitle-dot';
    const label = document.createElement('span');
    label.textContent = text;
    el.append(dot, label);
  }

  function setStateBox(container, text, hintText = '') {
    container.replaceChildren();
    const box = document.createElement('div');
    box.className = 'mp-state-box';
    box.textContent = text;
    if (hintText) {
      const hint = document.createElement('div');
      hint.className = 'mp-hint';
      hint.textContent = hintText;
      box.appendChild(hint);
    }
    container.appendChild(box);
  }

  function createMenuBtn({ className = 'mp-menu-btn', title, desc = '', icon }) {
    const btn = document.createElement('button');
    btn.className = className;
    const labelWrap = document.createElement('span');
    labelWrap.className = 'mp-menu-label';
    const t = document.createElement('span');
    t.className = 'mp-menu-title';
    t.textContent = title;
    labelWrap.appendChild(t);
    if (desc) {
      const d = document.createElement('span');
      d.className = 'mp-menu-desc';
      d.textContent = desc;
      labelWrap.appendChild(d);
    }
    const ic = document.createElement('span');
    ic.className = 'mp-menu-icon';
    ic.textContent = icon;
    btn.append(labelWrap, ic);
    return btn;
  }

  function createAvatarEl(url, name) {
    const box = document.createElement('div');
    box.className = 'mp-avatar';
    if (url) {
      const img = document.createElement('img');
      img.src = url;
      img.alt = '';
      img.onerror = () => {
        img.remove();
        box.textContent = initials(name);
      };
      box.appendChild(img);
    } else {
      box.textContent = initials(name);
    }
    return box;
  }

  async function openPeekModal(threadId, anchorEl, opts = {}) {
    closePeekModal();
    currentPeekAnchor = anchorEl;
    const fallback = extractDomFallback(anchorEl);
    if (opts.fallbackTitle) fallback.name = opts.fallbackTitle;

    const overlay = document.createElement('div');
    overlay.id = 'mp-overlay';
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closePeekModal();
    });

    const card = document.createElement('div');
    card.className = 'mp-card';

    // Header
    const header = document.createElement('div');
    header.className = 'mp-header';

    let currentAvatarEl = createAvatarEl(fallback.avatarUrl, fallback.name);
    const info = document.createElement('div');
    info.className = 'mp-header-info';

    const titleEl = document.createElement('div');
    titleEl.className = 'mp-title';
    titleEl.textContent = fallback.name;

    const subEl = document.createElement('div');
    subEl.className = 'mp-subtitle';
    setSubtitle(subEl, 'Chat preview');

    info.append(titleEl, subEl);

    const actions = document.createElement('div');
    actions.className = 'mp-header-actions';

    const refreshBtn = document.createElement('button');
    refreshBtn.className = 'mp-icon-btn';
    refreshBtn.title = 'Refresh preview';
    refreshBtn.textContent = '↻';

    const closeBtn = document.createElement('button');
    closeBtn.className = 'mp-icon-btn';
    closeBtn.title = 'Close (Esc)';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', closePeekModal);

    actions.append(refreshBtn, closeBtn);
    header.append(currentAvatarEl, info, actions);

    // Messages body
    const body = document.createElement('div');
    body.className = 'mp-messages';
    setStateBox(body, 'Loading preview…');

    card.append(header, body);

    // iOS Action Menu below the preview card
    const menu = document.createElement('div');
    menu.className = 'mp-menu';

    const openUnseenBtn = createMenuBtn({
      className: 'mp-menu-btn mp-primary',
      title: 'Open Unseen (Stealth Mode)',
      desc: 'Load full history & media · best-effort blocking',
      icon: '👁️'
    });
    openUnseenBtn.addEventListener('click', async () => {
      const targetAnchor = currentPeekAnchor;
      const resolvedId = currentPeekData?.thread?.threadId || threadId || fallback.name;
      const aliases = currentPeekData?.thread?.aliases || (resolvedId ? [resolvedId] : []);
      try {
        await callMain('ARM_THREAD_STEALTH', { threadId: resolvedId, aliases }, 2000);
      } catch {}
      armStealthWatchdog(false);
      closePeekModal();
      showToast('👁️ Stealth Mode armed · blocking is best effort');
      if (targetAnchor) {
        suppressClickUntil = 0;
        targetAnchor.click();
      }
    });

    const openNormalBtn = createMenuBtn({
      className: 'mp-menu-btn',
      title: 'Open Normally',
      desc: 'Opens chat and sends "Seen" as usual',
      icon: '💬'
    });
    openNormalBtn.addEventListener('click', async () => {
      const targetAnchor = currentPeekAnchor;
      const resolvedId = currentPeekData?.thread?.threadId || threadId;
      if (!stealthState.globalStealth && resolvedId) {
        try {
          await callMain('DISARM_THREAD_STEALTH', { threadId: resolvedId }, 1500);
        } catch {}
      }
      closePeekModal();
      if (targetAnchor) {
        suppressClickUntil = 0;
        targetAnchor.click();
      }
    });

    const dismissBtn = createMenuBtn({
      className: 'mp-menu-btn mp-danger',
      title: 'Close Preview',
      icon: '✕'
    });
    dismissBtn.addEventListener('click', closePeekModal);

    menu.append(openUnseenBtn, openNormalBtn, dismissBtn);
    overlay.append(card, menu);
    document.body.appendChild(overlay);
    currentOverlay = overlay;

    const loadPreview = async () => {
      setStateBox(body, 'Loading preview…');
      try {
        const res = opts.isInstagram
          ? await callMain('PEEK_IG_DM', { threadId, fallbackTitle: fallback.name }, 6000)
          : await callMain('PEEK_THREAD', { threadId, limit: 35 });
        if (currentOverlay !== overlay) return;
        const data = res.data;
        currentPeekData = data;

        const displayName = data.thread.name || fallback.name;
        titleEl.textContent = displayName;

        const newAvatarUrl = data.thread.avatarUrl || fallback.avatarUrl;
        if (newAvatarUrl) {
          const freshAvatar = createAvatarEl(newAvatarUrl, displayName);
          currentAvatarEl.replaceWith(freshAvatar);
          currentAvatarEl = freshAvatar;
        }

        const countLabel = data.totalCached > 0
          ? `Chat preview · ${data.messages.length} of ${data.totalCached} cached`
          : 'Chat preview';
        setSubtitle(subEl, countLabel);

        renderMessages(body, data, fallback);
      } catch (err) {
        body.replaceChildren();
        const box = document.createElement('div');
        box.className = 'mp-state-box';
        box.textContent = `Could not load preview: ${err.message}`;
        if (fallback.snippet) {
          const snip = document.createElement('div');
          snip.className = 'mp-snippet-fallback';
          snip.textContent = fallback.snippet;
          box.appendChild(snip);
        }
        const hint = document.createElement('div');
        hint.className = 'mp-hint';
        hint.textContent = 'Tip: You can still choose "Open Unseen (Stealth Mode)" below.';
        box.appendChild(hint);
        body.appendChild(box);
      }
    };

    refreshBtn.addEventListener('click', loadPreview);
    loadPreview();

    // Run live pre-click hook health check so we warn before user clicks Open Unseen
    callMain('GET_HEALTH_CHECK', {}, 1500).then((res) => {
      const h = res && res.health;
      if (!h) return;
      latestHealth = h;
      attachHealthWarningBanner(card, header, h);
      if (!h.stealthSafe) {
        openUnseenBtn.classList.remove('mp-primary');
        openUnseenBtn.classList.add('mp-warn');
        const descEl = openUnseenBtn.querySelector('.mp-menu-desc');
        if (descEl) descEl.textContent = '⚠️ Degraded hook — Meta may have updated; verify!';
      }
    }).catch(() => {});
  }

  function renderMessages(container, data, fallback) {
    container.replaceChildren();
    const msgs = data.messages || [];

    if (msgs.length === 0) {
      const box = document.createElement('div');
      box.className = 'mp-state-box';
      box.textContent = 'No full message history cached locally for this thread yet.';

      const snippet = data.thread.snippet || fallback.snippet;
      if (snippet) {
        const snip = document.createElement('div');
        snip.className = 'mp-snippet-fallback';
        snip.textContent = `Latest snippet: "${snippet}"`;
        box.appendChild(snip);
      }

      const hint = document.createElement('div');
      hint.className = 'mp-hint';
      hint.textContent = 'Choose "Open Unseen (Stealth Mode)" below to fetch older messages from Messenger with best-effort receipt blocking.';
      box.appendChild(hint);
      container.appendChild(box);
      return;
    }

    let prevTs = 0;
    let prevSender = '';
    let insertedUnreadDivider = false;

    for (const m of msgs) {
      if (m.timestampMs && (!prevTs || m.timestampMs - prevTs > 30 * 60 * 1000)) {
        const sep = document.createElement('div');
        sep.className = 'mp-time-sep';
        sep.textContent = formatSeparator(m.timestampMs);
        container.appendChild(sep);
        prevSender = '';
      }
      prevTs = m.timestampMs || prevTs;

      if (m.isUnread && !insertedUnreadDivider) {
        insertedUnreadDivider = true;
        const div = document.createElement('div');
        div.className = 'mp-unread-divider';
        div.textContent = 'New Messages';
        container.appendChild(div);
      }

      if (m.isAdmin) {
        const adm = document.createElement('div');
        adm.className = 'mp-admin-msg';
        adm.textContent = m.text || 'System update';
        container.appendChild(adm);
        prevSender = '';
        continue;
      }

      const row = document.createElement('div');
      row.className = `mp-row ${m.isSelf ? 'mp-self' : 'mp-other'}`;

      const headerName = data.thread.name || fallback.name;
      const shouldShowSender =
        !m.isSelf &&
        m.senderName &&
        m.senderName !== 'Contact' &&
        m.senderId !== prevSender &&
        (data.thread.isGroup || m.senderName !== headerName);

      if (shouldShowSender) {
        const sName = document.createElement('div');
        sName.className = 'mp-sender-name';
        sName.textContent = m.senderName;
        row.appendChild(sName);
      }
      prevSender = m.senderId;

      if (m.isUnsent) {
        const b = document.createElement('div');
        b.className = 'mp-bubble mp-unsent';
        b.textContent = 'Message unsent';
        row.appendChild(b);
      } else {
        if (m.text) {
          const b = document.createElement('div');
          b.className = 'mp-bubble';
          b.textContent = m.text;
          row.appendChild(b);
        }

        if (m.attachments && m.attachments.length > 0) {
          const attWrap = document.createElement('div');
          attWrap.className = 'mp-attachments';

          for (const a of m.attachments) {
            if (a.previewUrl && (!a.hasXma || !a.title)) {
              const img = document.createElement('img');
              img.className = 'mp-att-img';
              img.src = a.previewUrl;
              img.alt = a.filename || 'Attachment';
              attWrap.appendChild(img);
            } else if (a.hasXma && (a.title || a.subtitle)) {
              const card = document.createElement('div');
              card.className = 'mp-att-card';
              if (a.title) {
                const t = document.createElement('div');
                t.className = 'mp-att-card-title';
                t.textContent = a.title;
                card.appendChild(t);
              }
              if (a.subtitle || a.description) {
                const s = document.createElement('div');
                s.className = 'mp-att-card-sub';
                s.textContent = a.subtitle || a.description;
                card.appendChild(s);
              }
              attWrap.appendChild(card);
            } else {
              const pill = document.createElement('div');
              pill.className = 'mp-att-pill';
              const isAudio = /audio/i.test(a.mimeType);
              const isVideo = /video/i.test(a.mimeType);
              const icon = isAudio ? '🎙️' : isVideo ? '🎬' : '📎';
              pill.textContent = `${icon} ${a.filename || (isAudio ? 'Voice message' : isVideo ? 'Video' : 'Attachment')}`;
              attWrap.appendChild(pill);
            }
          }
          row.appendChild(attWrap);
        } else if (!m.text) {
          const b = document.createElement('div');
          b.className = 'mp-bubble mp-unsent';
          b.textContent = '[Media / Sticker]';
          row.appendChild(b);
        }
      }

      if (m.timestampMs || m.isEdited) {
        const meta = document.createElement('div');
        meta.className = 'mp-meta';
        meta.textContent = `${formatTime(m.timestampMs)}${m.isEdited ? ' · Edited' : ''}`;
        row.appendChild(meta);
      }

      container.appendChild(row);
    }

    // Scroll to bottom so newest messages are immediately visible
    requestAnimationFrame(() => {
      container.scrollTop = container.scrollHeight;
    });
  }

  // ---------- Facebook & Instagram Story Peek Modal ----------

  async function openStoryPeekModal(bucketId, cardId, anchorEl, opts = {}) {
    closePeekModal();
    currentPeekAnchor = anchorEl;
    const fallback = extractStoryDomFallback(anchorEl);
    if (opts.isHighlight) {
      const hlOwner = opts.username && opts.title
        ? `${opts.username} · ${opts.title}`
        : (opts.title || opts.username || fallback.ownerName || 'Story Highlight');
      fallback.ownerName = hlOwner;
      if (opts.coverUrl) {
        fallback.avatarUrl = opts.coverUrl;
        fallback.thumbUrl = opts.coverUrl;
      }
    } else if (opts.username && (!fallback.ownerName || fallback.ownerName === 'Story')) {
      fallback.ownerName = opts.username;
    }
    let resolvedBucketId = bucketId;
    let storyAliases = [bucketId].filter(Boolean);

    const overlay = document.createElement('div');
    overlay.id = 'mp-overlay';
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closePeekModal();
    });

    const card = document.createElement('div');
    card.className = 'mp-story-card';

    const barsEl = document.createElement('div');
    barsEl.className = 'mp-story-bars';

    const header = document.createElement('div');
    header.className = 'mp-header';

    let currentAvatarEl = createAvatarEl(fallback.avatarUrl, fallback.ownerName);
    const info = document.createElement('div');
    info.className = 'mp-header-info';

    const titleEl = document.createElement('div');
    titleEl.className = 'mp-title';
    titleEl.textContent = fallback.ownerName;

    const subEl = document.createElement('div');
    subEl.className = 'mp-subtitle';
    setSubtitle(subEl, opts.isHighlight ? 'Highlight preview' : 'Story preview');

    info.append(titleEl, subEl);

    const actions = document.createElement('div');
    actions.className = 'mp-header-actions';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'mp-icon-btn';
    closeBtn.title = 'Close (Esc)';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', closePeekModal);
    actions.append(closeBtn);

    header.append(currentAvatarEl, info, actions);

    const stage = document.createElement('div');
    stage.className = 'mp-story-stage';
    setStateBox(stage, 'Loading Story preview…');

    const footer = document.createElement('div');
    footer.className = 'mp-story-footer';
    footer.style.display = 'none';

    card.append(barsEl, header, stage, footer);

    // iOS Action Sheet below the Story preview card
    const menu = document.createElement('div');
    menu.className = 'mp-menu';

    const watchUnseenBtn = createMenuBtn({
      className: 'mp-menu-btn mp-primary',
      title: opts.isHighlight ? 'Watch Full Highlight Unseen' : 'Watch Full Story Unseen',
      desc: 'All slides + audio · best-effort blocking',
      icon: '👁️'
    });
    watchUnseenBtn.addEventListener('click', async () => {
      const targetAnchor = currentPeekAnchor;
      try {
        await callMain('ARM_STORY_STEALTH', { bucketId: resolvedBucketId, aliases: storyAliases }, 2000);
      } catch {}
      armStealthWatchdog(true);
      closePeekModal();
      showToast(opts.isHighlight ? '👁️ Highlight Stealth Mode armed · blocking is best effort' : '👁️ Story Stealth Mode armed · blocking is best effort');
      if (targetAnchor) {
        suppressClickUntil = 0;
        targetAnchor.click();
      }
    });

    const watchNormalBtn = createMenuBtn({
      className: 'mp-menu-btn',
      title: 'Watch Normally',
      desc: opts.isHighlight ? 'Opens Highlight in Instagram viewer' : 'Opens Story and marks as Seen',
      icon: '▶'
    });
    watchNormalBtn.addEventListener('click', async () => {
      const targetAnchor = currentPeekAnchor;
      if (!stealthState.globalStoryStealth) {
        try {
          await callMain('DISARM_STORY_STEALTH', { bucketId: resolvedBucketId, aliases: storyAliases }, 1500);
        } catch {}
      }
      closePeekModal();
      if (targetAnchor) {
        suppressClickUntil = 0;
        targetAnchor.click();
      }
    });

    const dismissBtn = createMenuBtn({
      className: 'mp-menu-btn mp-danger',
      title: 'Close Preview',
      icon: '✕'
    });
    dismissBtn.addEventListener('click', closePeekModal);

    menu.append(watchUnseenBtn, watchNormalBtn, dismissBtn);
    overlay.append(card, menu);
    document.body.appendChild(overlay);
    currentOverlay = overlay;

    let slides = [];
    let slideIdx = 0;

    const renderSlide = () => {
      stage.replaceChildren();
      barsEl.replaceChildren();
      footer.replaceChildren();
      footer.style.display = 'none';

      if (slides.length === 0) {
        if (fallback.thumbUrl) {
          const img = document.createElement('img');
          img.className = 'mp-story-media';
          img.src = fallback.thumbUrl;
          img.alt = fallback.ownerName;
          stage.appendChild(img);
          footer.style.display = 'flex';
          footer.textContent = 'Preview thumbnail only — choose "Watch Full Story Unseen" below for full slides & audio.';
        } else {
          setStateBox(
            stage,
            'No story media cached yet.',
            'Choose "Watch Full Story Unseen" below to load it with best-effort receipt blocking.'
          );
        }
        return;
      }

      if (slides.length > 1) {
        slides.forEach((_, idx) => {
          const bar = document.createElement('div');
          bar.className = `mp-story-bar${idx === slideIdx ? ' mp-active' : ''}`;
          bar.addEventListener('click', () => {
            slideIdx = idx;
            renderSlide();
          });
          barsEl.appendChild(bar);
        });
      }

      const cur = slides[slideIdx];
      if (cur.videoUrl) {
        const vid = document.createElement('video');
        vid.className = 'mp-story-media';
        vid.src = cur.videoUrl;
        vid.controls = true;
        vid.autoplay = true;
        vid.muted = true;
        vid.playsInline = true;
        if (cur.imageUrl) vid.poster = cur.imageUrl;
        stage.appendChild(vid);
      } else if (cur.imageUrl) {
        const img = document.createElement('img');
        img.className = 'mp-story-media';
        img.src = cur.imageUrl;
        img.alt = 'Story preview';
        stage.appendChild(img);
      } else {
        setStateBox(stage, 'Text / Sticker story');
      }

      if (slides.length > 1) {
        if (slideIdx > 0) {
          const prevBtn = document.createElement('button');
          prevBtn.className = 'mp-story-nav mp-prev';
          prevBtn.textContent = '‹';
          prevBtn.addEventListener('click', () => { slideIdx -= 1; renderSlide(); });
          stage.appendChild(prevBtn);
        }
        if (slideIdx < slides.length - 1) {
          const nextBtn = document.createElement('button');
          nextBtn.className = 'mp-story-nav mp-next';
          nextBtn.textContent = '›';
          nextBtn.addEventListener('click', () => { slideIdx += 1; renderSlide(); });
          stage.appendChild(nextBtn);
        }
      }

      const metaParts = [];
      if (cur.creationTimeMs) metaParts.push(formatSeparator(cur.creationTimeMs));
      if (slides.length > 1) metaParts.push(`Slide ${slideIdx + 1} of ${slides.length} cached`);

      if (cur.caption || cur.music || metaParts.length > 0) {
        footer.style.display = 'flex';
        if (cur.caption) {
          const cap = document.createElement('div');
          cap.textContent = cur.caption;
          footer.appendChild(cap);
        }
        if (cur.music) {
          const mus = document.createElement('div');
          mus.className = 'mp-story-music';
          mus.textContent = `🎵 ${cur.music}`;
          footer.appendChild(mus);
        }
        if (metaParts.length > 0) {
          const meta = document.createElement('div');
          meta.style.opacity = '0.6';
          meta.style.fontSize = '11px';
          meta.textContent = metaParts.join(' · ');
          footer.appendChild(meta);
        }
      }
    };

    try {
      let res;
      if (opts.isHighlight) {
        if (anchorEl) anchorEl.setAttribute('data-mp-hl-probe', '1');
        try {
          res = await callMain('PEEK_IG_HIGHLIGHT', {
            highlightId: opts.highlightId || '',
            username: opts.username || '',
            title: opts.title || '',
            coverUrl: opts.coverUrl || '',
            highlightIndex: typeof opts.highlightIndex === 'number' ? opts.highlightIndex : -1
          }, 7000);
        } finally {
          if (anchorEl) anchorEl.removeAttribute('data-mp-hl-probe');
        }
      } else if (opts.isInstagram) {
        res = await callMain('PEEK_IG_STORY', { username: opts.username || bucketId }, 7000);
      } else {
        res = await callMain('PEEK_STORY', { bucketId, cardId }, 7000);
      }
      if (currentOverlay !== overlay) return;
      const data = res.data;
      if (data.bucketId) resolvedBucketId = data.bucketId;
      if (Array.isArray(data.aliases) && data.aliases.length > 0) {
        storyAliases = data.aliases;
      }
      const displayName = data.ownerName || fallback.ownerName;
      titleEl.textContent = displayName;
      if (data.isCloseFriends) {
        const cf = document.createElement('span');
        cf.className = 'mp-cf-badge';
        cf.textContent = '★ Close Friends';
        titleEl.appendChild(cf);
      }

      const newAvatarUrl = data.ownerAvatar || fallback.avatarUrl;
      if (newAvatarUrl) {
        const freshAvatar = createAvatarEl(newAvatarUrl, displayName);
        currentAvatarEl.replaceWith(freshAvatar);
        currentAvatarEl = freshAvatar;
      }

      slides = data.cards || [];
      const kindLabel = opts.isHighlight ? 'Highlight preview' : 'Story preview';
      const countText = slides.length > 0
        ? `${kindLabel} · ${slides.length} slide${slides.length > 1 ? 's' : ''} cached`
        : `${kindLabel} · Thumbnail only`;
      setSubtitle(subEl, countText);
      renderSlide();
    } catch {
      slides = [];
      renderSlide();
    }

    callMain('GET_HEALTH_CHECK', {}, 1500).then((res) => {
      const h = res && res.health;
      if (!h) return;
      latestHealth = h;
      attachHealthWarningBanner(card, header, h);
      if (!h.stealthSafe) {
        watchUnseenBtn.classList.remove('mp-primary');
        watchUnseenBtn.classList.add('mp-warn');
        const descEl = watchUnseenBtn.querySelector('.mp-menu-desc');
        if (descEl) descEl.textContent = '⚠️ Degraded hook — Meta may have updated; verify!';
      }
    }).catch(() => {});
  }

  // ---------- Floating Stealth Mode Banner ----------

  function renderStealthBanner() {
    const existing = document.getElementById('mp-stealth-banner');
    const isStoryHost = location.hostname.includes('facebook.com') || location.hostname.includes('instagram.com');
    const isStoryBanner =
      stealthState.activeUrlStoryIsStealth ||
      (stealthState.globalStoryStealth && isStoryHost && location.pathname.includes('/stories/'));
    const isChatBanner =
      stealthState.globalStealth || stealthState.activeUrlIsStealth;

    if (!isStoryBanner && !isChatBanner) {
      clearStealthWatchdog();
      if (existing) existing.remove();
      return;
    }

    let banner = existing;
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'mp-stealth-banner';
      document.body.appendChild(banner);
    }

    const isDegraded = Boolean(watchdogAlert || (latestHealth && !latestHealth.stealthSafe));
    banner.classList.toggle('mp-banner-warn', isDegraded);

    const label = isDegraded
      ? (watchdogAlert ? '⚠️ 0 SEEN BLOCKED YET — VERIFY' : '⚠️ HOOK DEGRADED — CHECK HEALTH')
      : (isStoryBanner
        ? (stealthState.globalStoryStealth ? 'GLOBAL STORY UNSEEN' : 'STORY UNSEEN MODE')
        : (stealthState.globalStealth ? 'GLOBAL UNSEEN MODE' : 'UNSEEN MODE ACTIVE'));
    const blockedNum = isStoryBanner ? stealthState.storyBlockedCount : stealthState.blockedCount;

    banner.replaceChildren();
    const pulse = document.createElement('span');
    pulse.className = 'mp-pulse';
    const labelSpan = document.createElement('span');
    labelSpan.textContent = label;
    const badge = document.createElement('span');
    badge.className = 'mp-badge';
    badge.textContent = `${blockedNum} blocked`;
    banner.append(pulse, labelSpan, badge);

    if (isDegraded) {
      const reportBtn = document.createElement('button');
      reportBtn.className = 'mp-banner-btn';
      reportBtn.textContent = 'Report';
      reportBtn.addEventListener('click', () => {
        window.open(
          socialPeekReport(latestHealth, watchdogAlert),
          '_blank',
          'noopener,noreferrer'
        );
      });
      banner.appendChild(reportBtn);
    }

    const exitBtn = document.createElement('button');
    exitBtn.className = 'mp-banner-btn';
    if (isStoryBanner) {
      exitBtn.textContent = stealthState.globalStoryStealth ? 'Turn Off Global' : 'Exit Story Unseen';
      exitBtn.addEventListener('click', async () => {
        if (stealthState.globalStoryStealth) {
          settings.globalStoryStealth = false;
          if (chrome?.storage?.local) chrome.storage.local.set({ globalStoryStealth: false });
          applySettingsToMain();
          showToast('Global Story Unseen Mode turned off');
        } else if (stealthState.activeUrlStoryBucket) {
          await callMain('DISARM_STORY_STEALTH', { bucketId: stealthState.activeUrlStoryBucket }, 1500).catch(() => {});
          showToast('Exited Story Unseen Mode');
        }
      });
    } else {
      exitBtn.textContent = stealthState.globalStealth ? 'Turn Off Global' : 'Exit Unseen';
      exitBtn.addEventListener('click', async () => {
        if (stealthState.globalStealth) {
          settings.globalStealth = false;
          if (chrome?.storage?.local) chrome.storage.local.set({ globalStealth: false });
          applySettingsToMain();
          showToast('Global Unseen Mode turned off');
        } else if (stealthState.activeUrlThread) {
          await callMain('DISARM_THREAD_STEALTH', { threadId: stealthState.activeUrlThread }, 1500).catch(() => {});
          showToast('Exited Unseen Mode for this thread');
        }
      });
    }
    banner.appendChild(exitBtn);
  }
})();
