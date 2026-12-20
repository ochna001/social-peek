(() => {
  'use strict';

  if (window.__MESSENGER_PEEK_MAIN_LOADED__) return;
  window.__MESSENGER_PEEK_MAIN_LOADED__ = true;

  const NS = 'MESSENGER_PEEK_V1';
  const HOOKED_RS = Symbol('messengerPeekReStoreHooked');
  const HOOKED_BRIDGE = Symbol('messengerPeekBridgeHooked');

  const state = {
    globalStealth: false,
    globalStoryStealth: false,
    blockTyping: true,
    // Map of threadId string -> Set of alias IDs (URL id, threadKey, consistentThreadFbid)
    stealthThreads: new Map(),
    stealthStoryBuckets: new Set(),
    blockedCount: 0,
    storyBlockedCount: 0,
    blockedByThread: new Map(),
    reStore: null,
    bridgeHooked: false,
    hooks: {
      ws: false,
      fetch: false,
      xhr: false,
      beacon: false,
      reStore: false
    },
    warnings: new Map() // code -> { code, message, ts }
  };

  function reportRuntimeWarning(code, message) {
    const prev = state.warnings.get(code);
    if (prev && prev.message === message && Date.now() - prev.ts < 15000) return;
    state.warnings.set(code, { code, message, ts: Date.now() });
    postToUI('HEALTH_UPDATE', { health: runHealthCheck() });
  }

  function clearRuntimeWarning(code) {
    if (state.warnings.delete(code)) {
      postToUI('HEALTH_UPDATE', { health: runHealthCheck() });
    }
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });

  // ---------- Helpers ----------

  function postToUI(type, payload = {}) {
    window.postMessage({ ns: NS, dir: 'MAIN_TO_UI', type, ...payload }, location.origin);
  }

  function safeRequire(name) {
    try {
      return typeof window.require === 'function' ? window.require(name) : null;
    } catch {
      return null;
    }
  }

  function unvaultText(val) {
    if (typeof val !== 'string' || !val) return '';
    const looksVaulted = /^\d+##\d+/.test(val);
    const mod = safeRequire('MWUnvaultedText');
    if (!mod || typeof mod.getMWUnvaultedText !== 'function') {
      if (looksVaulted) {
        reportRuntimeWarning('VAULT_MOD_MISSING', 'MWUnvaultedText module missing — Meta may have renamed text unvaulting.');
      }
      return val;
    }
    let out = val;
    try {
      const res = mod.getMWUnvaultedText(false, val);
      if (typeof res === 'string') out = res;
    } catch {
      try {
        const res2 = mod.getMWUnvaultedText(true, val);
        if (typeof res2 === 'string') out = res2;
      } catch {}
    }
    if (looksVaulted && /^\d+##\d+/.test(out)) {
      reportRuntimeWarning('VAULT_STILL_ENCODED', 'Message text remained vaulted after unvaulting — Meta may have changed MWUnvaultedText.');
    } else if (looksVaulted) {
      clearRuntimeWarning('VAULT_STILL_ENCODED');
      clearRuntimeWarning('VAULT_MOD_MISSING');
    }
    return out;
  }

  function i64Str(val, I64) {
    if (val == null) return '';
    if (typeof val === 'string') return val;
    if (typeof val === 'number') return String(val);
    if (Array.isArray(val) && val.length === 2 && I64 && typeof I64.to_string === 'function') {
      try {
        return I64.to_string(val);
      } catch {
        return '';
      }
    }
    return '';
  }

  function i64Num(val, I64) {
    const s = i64Str(val, I64);
    if (!s) return 0;
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
  }

  function isInstagram() {
    return location.hostname.includes('instagram.com');
  }

  function getCurrentUrlThreadId() {
    const m = location.pathname.match(/\/(?:direct\/|e2ee\/)?t\/(\d+)/);
    return m ? m[1] : null;
  }

  function getCurrentUrlStoryBucketId() {
    if (isInstagram()) {
      const hm = location.pathname.match(/^\/stories\/highlights\/(\d+)/);
      if (hm) return `highlight:${hm[1]}`;
      const m = location.pathname.match(/^\/stories\/([^/?#]+)/);
      return m && m[1] !== 'highlights' && m[1] !== 'create' ? m[1].toLowerCase() : null;
    }
    const m = location.pathname.match(/\/stories\/(\d+)/);
    return m ? m[1] : null;
  }

  function getAllStealthIds() {
    const all = new Set();
    for (const [primary, aliases] of state.stealthThreads.entries()) {
      all.add(primary);
      for (const a of aliases) all.add(a);
    }
    return all;
  }

  function isStealthActiveForAny() {
    return state.globalStealth || state.stealthThreads.size > 0;
  }

  function isStoryStealthActiveForAny() {
    return state.globalStoryStealth || state.stealthStoryBuckets.size > 0;
  }

  function isStoryBucketStealth(bucketId) {
    if (state.globalStoryStealth) return true;
    if (!bucketId) return false;
    const norm = String(bucketId).toLowerCase();
    return state.stealthStoryBuckets.has(String(bucketId)) || state.stealthStoryBuckets.has(norm);
  }

  function isThreadStealth(threadId) {
    if (state.globalStealth) return true;
    if (!threadId) return false;
    const s = String(threadId);
    if (state.stealthThreads.has(s)) return true;
    for (const aliases of state.stealthThreads.values()) {
      if (aliases.has(s)) return true;
    }
    return false;
  }

  function textMatchesStealthThread(text) {
    if (state.globalStealth) return true;
    if (!text) return false;
    for (const id of getAllStealthIds()) {
      if (id && text.includes(id)) return true;
    }
    // Also guard if the user is currently viewing a stealth thread
    const cur = getCurrentUrlThreadId();
    if (cur && isThreadStealth(cur)) return true;
    return false;
  }

  function textMatchesStealthStory(text) {
    if (state.globalStoryStealth) return true;
    if (!text) return false;
    const lower = text.toLowerCase();
    for (const bid of state.stealthStoryBuckets) {
      if (bid && lower.includes(String(bid).toLowerCase())) return true;
    }
    const curBucket = getCurrentUrlStoryBucketId();
    if (curBucket && isStoryBucketStealth(curBucket)) return true;
    return false;
  }

  function recordBlocked(layer, detail, threadId, isStory = false) {
    if (isStory) {
      state.storyBlockedCount += 1;
    } else {
      state.blockedCount += 1;
    }
    const key = threadId || getCurrentUrlThreadId() || getCurrentUrlStoryBucketId() || 'global';
    state.blockedByThread.set(key, (state.blockedByThread.get(key) || 0) + 1);
    const platform = isInstagram()
      ? (isStory ? 'igStories' : 'igDms')
      : (isStory ? 'fbStories' : 'messenger');
    const kind = /typing/i.test(String(detail || '')) ? 'typing' : 'seen';
    postToUI('STATS_EVENT', { event: 'blocked', platform, kind });
    postToUI('STEALTH_UPDATE', getStealthSnapshot());
  }

  function getStealthSnapshot() {
    const activeUrlThread = getCurrentUrlThreadId();
    const activeUrlStoryBucket = getCurrentUrlStoryBucketId();
    return {
      globalStealth: state.globalStealth,
      globalStoryStealth: state.globalStoryStealth,
      blockTyping: state.blockTyping,
      stealthThreadIds: Array.from(state.stealthThreads.keys()),
      stealthStoryBuckets: Array.from(state.stealthStoryBuckets),
      activeUrlThread,
      activeUrlIsStealth: isThreadStealth(activeUrlThread),
      activeUrlStoryBucket,
      activeUrlStoryIsStealth: Boolean(activeUrlStoryBucket && isStoryBucketStealth(activeUrlStoryBucket)),
      blockedCount: state.blockedCount,
      storyBlockedCount: state.storyBlockedCount,
      activeThreadBlockedCount: activeUrlThread ? (state.blockedByThread.get(activeUrlThread) || 0) : 0
    };
  }

  function getViewerId() {
    const initData = safeRequire('CurrentUserInitialData');
    if (initData && initData.USER_ID) return String(initData.USER_ID);
    const m = document.cookie.match(/(?:^|;\s*)c_user=(\d+)/);
    return m ? m[1] : '';
  }

  // ---------- Layer 1: WebSocket Outbound Guard (runs at document_start) ----------

  const READ_RECEIPT_RE = /mark_thread_read|markThreadRead|change_read_status|send_read_receipt|update_read_receipt|last_read_watermark_ts|mark_seen|item_seen|direct_v2.*seen|"label"\s*:\s*"?21"?\b/i;
  const TYPING_RE = /"label"\s*:\s*"?3"?\b|send_typing_indicator|indicate_activity|"is_typing"\s*:/i;

  function decodeFrame(data) {
    try {
      if (typeof data === 'string') return data;
      if (data instanceof ArrayBuffer) return decoder.decode(new Uint8Array(data));
      if (ArrayBuffer.isView(data)) return decoder.decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    } catch {
      return '';
    }
    return '';
  }

  const origWsSend = window.WebSocket && window.WebSocket.prototype && window.WebSocket.prototype.send;
  if (origWsSend) {
    state.hooks.ws = true;
    window.WebSocket.prototype.send = function patchedWsSend(data) {
      if (isStealthActiveForAny()) {
        const text = decodeFrame(data);
        if (text) {
          if (READ_RECEIPT_RE.test(text) && textMatchesStealthThread(text)) {
            recordBlocked('WebSocket', 'read receipt');
            return;
          }
          if (state.blockTyping && TYPING_RE.test(text) && textMatchesStealthThread(text)) {
            recordBlocked('WebSocket', 'typing indicator');
            return;
          }
        }
      }
      return origWsSend.call(this, data);
    };
  }

  // ---------- Layer 2: Fetch, XHR & sendBeacon Guard (Messenger + FB Stories + Instagram) ----------

  const GRAPHQL_READ_RE = /change_read_status|mark_thread_read|MarkThreadRead|UpdateReadReceipt|mark_read|mark_seen|DirectThreadMarkSeen|PolarisDirectMarkSeen|\/direct_v2\/threads\/[^/]+\/items\/[^/]+\/seen/i;
  const STORY_SEEN_RE = /storiesUpdateSeenState|UpdateSeenState|StorySeen|MarkStorySeen|DirectMessageStorySeen|StoryCardSeen|unified_story_seen|mark_story_seen|bucket_seen|StoriesMarkSeen|PolarisStoriesV3SeenMutation|StoriesSeenMutation|\/stories\/reel\/seen|reel_seen|viewSeenAt/i;

  // Capture initial SSR profile username at document_start so SPA navigation never reuses stale SSR profile_id
  const INITIAL_IG_PATH_USER = location.hostname.includes('instagram.com')
    ? (location.pathname.replace(/^\/|\/$/g, '').split('/')[0] || '').toLowerCase()
    : '';

  // Passive in-memory caches populated automatically from Instagram's normal API responses
  const igCache = {
    usersByName: new Map(),      // lowercase username -> { userId, username, fullName, avatarUrl }
    storiesByUser: new Map(),    // lowercase username -> { userId, username, fullName, avatarUrl, isCloseFriends, items: [], itemsFetchedAt: 0 }
    storiesById: new Map(),      // userId string -> same object
    highlightsById: new Map(),   // "highlight:<id>" -> { highlightId, numericId, title, coverUrl, username, fullName, avatarUrl, items: [], itemsFetchedAt: 0 }
    highlightsByUser: new Map(), // lowercase username -> Array<highlight entry> in tray order
    dmThreads: new Map(),        // thread_id -> normalized thread object
    dmByTitle: new Map(),        // lowercase title/username -> thread_id
    viewerId: ''
  };

  // Expire related maps together so aliases cannot outlive the data.
  const CACHE_WINDOW_MS = 30 * 60 * 1000;
  let expiresAt = Date.now() + CACHE_WINDOW_MS;
  let accountEpoch = 0;
  function accountMarker() {
    try {
      return getIgCookie(isInstagram() ? 'ds_user_id' : 'c_user');
    } catch { return ''; }
  }
  let marker = accountMarker();

  function refreshScope() {
    const next = accountMarker();
    const changed = next !== marker;
    if (changed || Date.now() >= expiresAt) {
      for (const map of Object.values(igCache)) {
        if (map instanceof Map) map.clear();
      }
      igCache.viewerId = '';
      expiresAt = Date.now() + CACHE_WINDOW_MS;
    }
    if (changed) {
      marker = next;
      accountEpoch++;
      state.reStore = null;
      state.blockedByThread.clear();
      state.stealthThreads.clear();
      state.stealthStoryBuckets.clear();
      state.warnings.clear();
      postToUI('ACCOUNT_CHANGED');
      postToUI('STEALTH_UPDATE', getStealthSnapshot());
    }
    return accountEpoch;
  }

  // Also check on access because background tab timers may be throttled.
  setInterval(refreshScope, 5000);
  window.addEventListener('pageshow', refreshScope);
  document.addEventListener('visibilitychange', refreshScope);

  function rememberIgUser(u) {
    if (!u || typeof u !== 'object') return;
    const username = typeof u.username === 'string' ? u.username.trim() : '';
    const rawId = u.pk || u.id || u.pk_id || '';
    const userId = typeof rawId === 'number' || typeof rawId === 'string' ? String(rawId).trim() : '';
    if (!username || !/^\d{4,}$/.test(userId)) return;
    const key = username.toLowerCase();
    const prev = igCache.usersByName.get(key) || {};
    igCache.usersByName.set(key, {
      userId,
      username,
      fullName: (typeof u.full_name === 'string' && u.full_name) || prev.fullName || '',
      avatarUrl: (typeof u.profile_pic_url === 'string' && u.profile_pic_url) || prev.avatarUrl || ''
    });
  }

  function getIgCookie(name) {
    const m = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
    return m ? decodeURIComponent(m[1]) : '';
  }

  function normalizeIgStoryItems(items) {
    if (!Array.isArray(items)) return [];
    return items.map((it) => {
      if (!it || typeof it !== 'object') return null;
      const imgCands = it.image_versions2 && Array.isArray(it.image_versions2.candidates)
        ? it.image_versions2.candidates
        : [];
      const bestImg = imgCands.slice().sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)))[0];
      const vidVers = Array.isArray(it.video_versions) ? it.video_versions : [];
      const bestVid = vidVers.slice().sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)))[0];
      const captionText = typeof it.caption === 'string'
        ? it.caption
        : (it.caption && typeof it.caption.text === 'string' ? it.caption.text : '');

      let music = '';
      const musicMeta = it.music_metadata && it.music_metadata.music_info && it.music_metadata.music_info.music_asset_info;
      if (musicMeta && musicMeta.title) {
        music = musicMeta.display_artist ? `${musicMeta.title} — ${musicMeta.display_artist}` : musicMeta.title;
      }

      return {
        id: String(it.pk || it.id || ''),
        imageUrl: (bestImg && bestImg.url) || '',
        videoUrl: (bestVid && bestVid.url) || '',
        caption: captionText,
        music,
        creationTimeMs: it.taken_at ? Number(it.taken_at) * 1000 : 0
      };
    }).filter(c => c && (c.imageUrl || c.videoUrl || c.caption));
  }

  function ingestIgHighlight(reel, contextUser) {
    if (!reel || typeof reel !== 'object') return false;
    const rawId = String(reel.id || reel.pk || '').trim();
    const isHighlight =
      rawId.startsWith('highlight:') ||
      reel.reel_type === 'highlight_reel' ||
      Boolean(reel.cover_media);
    if (!isHighlight) return false;

    const numericMatch = rawId.match(/(?:^highlight:)?(\d{5,})$/);
    if (!numericMatch) return false;
    const numericId = numericMatch[1];
    const highlightId = `highlight:${numericId}`;

    const u = (reel.user && typeof reel.user === 'object') ? reel.user
      : ((reel.owner && typeof reel.owner === 'object') ? reel.owner : null);
    if (u) rememberIgUser(u);

    const pathUser = (() => {
      const m = location.pathname.match(/^\/([A-Za-z0-9._]+)\/?$/);
      return m ? m[1] : '';
    })();
    const username = String(
      (u && u.username) ||
      (contextUser && contextUser.username) ||
      pathUser ||
      ''
    ).trim();
    const key = username.toLowerCase();

    const prev = igCache.highlightsById.get(highlightId) || {};
    const parsedItems = normalizeIgStoryItems(reel.items);
    const hasFreshItems = parsedItems.length > 0;

    const coverUrl =
      (reel.cover_media && reel.cover_media.cropped_image_version && reel.cover_media.cropped_image_version.url) ||
      (reel.cover_media && reel.cover_media.full_image_version && reel.cover_media.full_image_version.url) ||
      prev.coverUrl ||
      '';

    const entry = {
      highlightId,
      numericId,
      title: (typeof reel.title === 'string' && reel.title.trim()) || prev.title || '',
      coverUrl,
      username: username || prev.username || '',
      fullName: (u && u.full_name) || (contextUser && contextUser.fullName) || prev.fullName || username || '',
      avatarUrl: (u && u.profile_pic_url) || (contextUser && contextUser.avatarUrl) || prev.avatarUrl || coverUrl || '',
      items: hasFreshItems ? parsedItems : (prev.items || []),
      itemsFetchedAt: hasFreshItems ? Date.now() : (prev.itemsFetchedAt || 0)
    };

    igCache.highlightsById.set(highlightId, entry);
    if (key) {
      const list = igCache.highlightsByUser.get(key) || [];
      const existingIdx = list.findIndex(x => x.highlightId === highlightId);
      if (existingIdx >= 0) list[existingIdx] = entry;
      else list.push(entry);
      igCache.highlightsByUser.set(key, list);
    }
    return true;
  }

  function ingestIgReel(reel, contextUser) {
    if (!reel || typeof reel !== 'object') return;
    // Keep Story Highlights cleanly isolated so they never overwrite a user's live 24h Story!
    if (ingestIgHighlight(reel, contextUser)) return;
    const u = reel.user || reel.owner;
    if (!u || typeof u !== 'object') return;
    rememberIgUser(u);
    const username = String(u.username || '').trim();
    const userId = String(u.pk || u.id || reel.id || '').replace(/^highlight:/, '');
    if (!username && !userId) return;

    const key = username.toLowerCase();
    const prev = (key && igCache.storiesByUser.get(key)) || (userId && igCache.storiesById.get(userId)) || {};
    const parsedItems = normalizeIgStoryItems(reel.items);
    const hasFreshItems = parsedItems.length > 0;
    const entry = {
      userId: userId || prev.userId || '',
      username: username || prev.username || '',
      fullName: u.full_name || prev.fullName || username || '',
      avatarUrl: u.profile_pic_url || prev.avatarUrl || '',
      isCloseFriends: Boolean(reel.has_besties_media || prev.isCloseFriends),
      items: hasFreshItems ? parsedItems : (prev.items || []),
      itemsFetchedAt: hasFreshItems ? Date.now() : (prev.itemsFetchedAt || 0)
    };
    if (key) igCache.storiesByUser.set(key, entry);
    if (entry.userId) igCache.storiesById.set(entry.userId, entry);
  }

  function ingestIgDmThread(th, viewerIdHint) {
    if (!th || typeof th !== 'object' || !th.thread_id) return;
    const tid = String(th.thread_id);
    const v2 = th.thread_v2_id ? String(th.thread_v2_id) : '';
    const viewerId = String(viewerIdHint || th.viewer_id || igCache.viewerId || getIgCookie('ds_user_id') || '');
    if (marker && viewerId && marker !== viewerId) return;
    if (viewerId) igCache.viewerId = viewerId;

    const usersById = new Map();
    for (const u of (Array.isArray(th.users) ? th.users : [])) {
      const uid = String(u.pk || u.id || '');
      if (uid) usersById.set(uid, u);
    }

    const title = th.thread_title || Array.from(usersById.values()).map(u => u.full_name || u.username).filter(Boolean).join(', ') || 'Instagram Chat';
    const firstUser = Array.from(usersById.values())[0];
    const avatarUrl = (firstUser && firstUser.profile_pic_url) || '';

    // Determine viewer's last seen timestamp (microseconds)
    let lastReadMs = 0;
    if (th.last_seen_at && viewerId && th.last_seen_at[viewerId] && th.last_seen_at[viewerId].timestamp) {
      lastReadMs = Math.floor(Number(th.last_seen_at[viewerId].timestamp) / 1000);
    }

    const rawItems = Array.isArray(th.items) ? th.items : [];
    const messages = rawItems.slice().reverse().map((it) => {
      const sid = String(it.user_id || '');
      const isSelf = Boolean(viewerId && sid === viewerId);
      const u = usersById.get(sid);
      const tsMs = it.timestamp ? Math.floor(Number(it.timestamp) / 1000) : 0;
      const attachments = [];
      let text = typeof it.text === 'string' ? it.text : '';

      if (it.media && it.media.image_versions2 && it.media.image_versions2.candidates && it.media.image_versions2.candidates[0]) {
        attachments.push({
          previewUrl: it.media.image_versions2.candidates[0].url,
          playableUrl: (it.media.video_versions && it.media.video_versions[0] && it.media.video_versions[0].url) || '',
          mimeType: it.media.video_versions ? 'video/mp4' : 'image/jpeg',
          filename: '',
          hasMedia: true,
          hasXma: false,
          title: '',
          subtitle: '',
          description: ''
        });
      } else if (it.voice_media) {
        attachments.push({
          previewUrl: '',
          playableUrl: (it.voice_media.media && it.voice_media.media.audio && it.voice_media.media.audio.audio_src) || '',
          mimeType: 'audio/mp4',
          filename: 'Voice message',
          hasMedia: true,
          hasXma: false,
          title: '',
          subtitle: '',
          description: ''
        });
      } else if (it.clip && it.clip.clip) {
        const clip = it.clip.clip;
        const thumb = clip.image_versions2 && clip.image_versions2.candidates && clip.image_versions2.candidates[0] && clip.image_versions2.candidates[0].url;
        attachments.push({
          previewUrl: thumb || '',
          playableUrl: '',
          mimeType: 'video/mp4',
          filename: '',
          hasMedia: Boolean(thumb),
          hasXma: true,
          title: `Reel by @${(clip.user && clip.user.username) || 'user'}`,
          subtitle: (clip.caption && clip.caption.text) || '',
          description: ''
        });
      } else if (it.reel_share) {
        if (!text && it.reel_share.text) text = it.reel_share.text;
        attachments.push({
          previewUrl: '',
          playableUrl: '',
          mimeType: '',
          filename: '',
          hasMedia: false,
          hasXma: true,
          title: it.reel_share.type === 'reply' ? 'Replied to story' : 'Story mention',
          subtitle: it.reel_share.text || '',
          description: ''
        });
      } else if (it.link && it.link.link_context) {
        if (!text && it.link.text) text = it.link.text;
      } else if (it.animated_media && it.animated_media.images && it.animated_media.images.fixed_height) {
        attachments.push({
          previewUrl: it.animated_media.images.fixed_height.url || '',
          playableUrl: '',
          mimeType: 'image/gif',
          filename: 'GIF',
          hasMedia: true,
          hasXma: false,
          title: '',
          subtitle: '',
          description: ''
        });
      } else if (!text && it.item_type && it.item_type !== 'text') {
        text = `[${it.item_type.replace(/_/g, ' ')}]`;
      }

      return {
        id: String(it.item_id || ''),
        senderId: sid,
        senderName: isSelf ? 'You' : ((u && (u.full_name || u.username)) || 'Contact'),
        senderAvatar: (u && u.profile_pic_url) || '',
        isSelf,
        text,
        timestampMs: tsMs,
        isAdmin: it.item_type === 'action_log',
        isUnsent: false,
        isForwarded: false,
        isEdited: false,
        isUnread: Boolean(!isSelf && lastReadMs > 0 && tsMs > lastReadMs),
        attachments
      };
    });

    const normalized = {
      thread: {
        threadId: tid,
        resolvedThreadKey: v2 || tid,
        aliases: [tid, ...(v2 ? [v2] : [])],
        name: title,
        avatarUrl,
        snippet: messages.length ? (messages[messages.length - 1].text || '[Media]') : '',
        lastReadWatermarkMs: lastReadMs,
        unreadCount: th.read_state || 0,
        isGroup: Boolean(th.is_group || usersById.size > 1),
        isDisappearing: false
      },
      viewerId,
      totalCached: messages.length,
      messages
    };

    igCache.dmThreads.set(tid, normalized);
    if (v2) igCache.dmThreads.set(v2, normalized);
    igCache.dmByTitle.set(title.toLowerCase(), tid);
    for (const u of usersById.values()) {
      if (u.username) igCache.dmByTitle.set(String(u.username).toLowerCase(), tid);
      if (u.full_name) igCache.dmByTitle.set(String(u.full_name).toLowerCase(), tid);
    }
  }

  function sniffIgResponseJson(url, text) {
    if (!isInstagram() || !text || text.length < 20) return;
    if (!/reels_tray|reels_media|direct_v2|graphql\/query|\/api\/v1\/users|web_profile_info|topsearch/i.test(url || '')) return;
    try {
      const json = JSON.parse(text);
      const visited = new WeakSet();
      const scan = (node, depth = 0, ctxUser = null) => {
        if (!node || typeof node !== 'object' || depth > 8) return;
        if (visited.has(node)) return;
        visited.add(node);

        let nextUser = ctxUser;
        // Harvest any username <-> numeric userId mapping from SPA profile/feed/search responses
        if (typeof node.username === 'string' && (node.pk || node.id || node.pk_id)) {
          rememberIgUser(node);
          nextUser = {
            username: node.username,
            fullName: node.full_name || '',
            avatarUrl: node.profile_pic_url || ''
          };
        }

        if (Array.isArray(node.tray)) {
          for (const r of node.tray) ingestIgReel(r, nextUser);
        }
        if (Array.isArray(node.reels_media)) {
          for (const r of node.reels_media) ingestIgReel(r, nextUser);
        }
        if (Array.isArray(node.edges)) {
          for (const edge of node.edges) {
            if (edge && edge.node) {
              const en = edge.node;
              if (
                en.items ||
                en.user ||
                en.cover_media ||
                (typeof en.id === 'string' && en.id.startsWith('highlight:'))
              ) {
                ingestIgReel(en, nextUser);
              }
              scan(en, depth + 1, nextUser);
            }
          }
        }
        if (node.reels && typeof node.reels === 'object' && !Array.isArray(node.reels)) {
          for (const r of Object.values(node.reels)) ingestIgReel(r, nextUser);
        }
        if (node.inbox && Array.isArray(node.inbox.threads)) {
          const vid = (node.viewer && String(node.viewer.pk || node.viewer.id || '')) || '';
          for (const th of node.inbox.threads) ingestIgDmThread(th, vid);
        }
        if (node.thread && node.thread.thread_id) {
          ingestIgDmThread(node.thread, '');
        }
        if (node.user && typeof node.user === 'object') {
          rememberIgUser(node.user);
        }
        if (Array.isArray(node.users)) {
          for (const item of node.users.slice(0, 30)) {
            if (item && item.user) rememberIgUser(item.user);
            else rememberIgUser(item);
          }
        }

        if (Array.isArray(node)) {
          for (const item of node.slice(0, 25)) {
            if (item && typeof item === 'object') scan(item, depth + 1, nextUser);
          }
        } else {
          for (const [k, v] of Object.entries(node)) {
            if (!v || typeof v !== 'object') continue;
            if (
              k === 'data' ||
              k === 'user' ||
              k.startsWith('xdt_') ||
              k === 'owner' ||
              k === 'node' ||
              /highlight|reel/i.test(k)
            ) {
              scan(v, depth + 1, nextUser);
            }
          }
        }
      };
      scan(json, 0, null);
    } catch {}
  }

  function serializeBody(body) {
    if (!body) return '';
    try {
      if (typeof body === 'string') return body;
      if (body instanceof URLSearchParams) return body.toString();
      if (body instanceof FormData) {
        const parts = [];
        for (const [k, v] of body.entries()) {
          parts.push(`${k}=${typeof v === 'string' ? v : ''}`);
        }
        return parts.join('&');
      }
      if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
        return decodeFrame(body);
      }
    } catch {}
    return '';
  }

  function shouldBlockHttpPayload(url, bodyStr) {
    const combined = (url || '') + ' ' + (bodyStr || '');
    if (isStoryStealthActiveForAny() && STORY_SEEN_RE.test(combined) && textMatchesStealthStory(combined)) {
      return { block: true, isStory: true, detail: 'story seen mutation' };
    }
    if (isStealthActiveForAny() && GRAPHQL_READ_RE.test(combined) && textMatchesStealthThread(combined)) {
      return { block: true, isStory: false, detail: 'read receipt' };
    }
    return { block: false };
  }

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    state.hooks.fetch = true;
    window.fetch = function patchedFetch(input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      if (isStealthActiveForAny() || isStoryStealthActiveForAny()) {
        try {
          const bodyStr = serializeBody(init && init.body);
          const check = shouldBlockHttpPayload(url, bodyStr);
          if (check.block) {
            recordBlocked('fetch', check.detail, null, check.isStory);
            return Promise.resolve(new Response('{"status":"ok","data":{}}', {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            }));
          }
        } catch {}
      }
      const promise = origFetch.apply(this, arguments);
      if (isInstagram() && /reels_tray|reels_media|direct_v2|graphql\/query|\/api\/v1\/users|web_profile_info|topsearch/i.test(url)) {
        const epoch = refreshScope();
        promise.then((res) => {
          try {
            if (res && res.ok) {
              res.clone().text().then((txt) => {
                if (epoch === refreshScope()) sniffIgResponseJson(url, txt);
              }).catch(() => {});
            }
          } catch {}
        }).catch(() => {});
      }
      return promise;
    };
  }

  const origXhrOpen = window.XMLHttpRequest && window.XMLHttpRequest.prototype.open;
  const origXhrSend = window.XMLHttpRequest && window.XMLHttpRequest.prototype.send;
  if (origXhrOpen && origXhrSend) {
    state.hooks.xhr = true;
    window.XMLHttpRequest.prototype.open = function patchedOpen(method, url) {
      this.__mpUrl = typeof url === 'string' ? url : '';
      return origXhrOpen.apply(this, arguments);
    };
    window.XMLHttpRequest.prototype.send = function patchedSend(body) {
      const reqUrl = this.__mpUrl || '';
      if (isStealthActiveForAny() || isStoryStealthActiveForAny()) {
        try {
          const bodyStr = serializeBody(body);
          const check = shouldBlockHttpPayload(reqUrl, bodyStr);
          if (check.block) {
            recordBlocked('XHR', check.detail, null, check.isStory);
            // Resolve cleanly with synthetic 200 JSON so Relay/Polaris does not stall or throw
            const xhr = this;
            setTimeout(() => {
              try {
                Object.defineProperty(xhr, 'readyState', { value: 4, configurable: true });
                Object.defineProperty(xhr, 'status', { value: 200, configurable: true });
                Object.defineProperty(xhr, 'statusText', { value: 'OK', configurable: true });
                Object.defineProperty(xhr, 'responseText', { value: '{"status":"ok","data":{}}', configurable: true });
                Object.defineProperty(xhr, 'response', { value: '{"status":"ok","data":{}}', configurable: true });
                xhr.dispatchEvent(new Event('readystatechange'));
                xhr.dispatchEvent(new ProgressEvent('load'));
                xhr.dispatchEvent(new ProgressEvent('loadend'));
              } catch {}
            }, 0);
            return;
          }
        } catch {}
      }
      if (isInstagram() && /reels_tray|reels_media|direct_v2|graphql\/query|\/api\/v1\/users|web_profile_info|topsearch/i.test(reqUrl)) {
        const epoch = refreshScope();
        this.addEventListener('load', function onIgXhrLoad() {
          if (epoch !== refreshScope()) return;
          try {
            if (typeof this.responseText === 'string') {
              sniffIgResponseJson(reqUrl, this.responseText);
            }
          } catch {}
        }, { once: true });
      }
      return origXhrSend.apply(this, arguments);
    };
  }

  const origSendBeacon = navigator && typeof navigator.sendBeacon === 'function'
    ? navigator.sendBeacon.bind(navigator)
    : null;
  if (origSendBeacon) {
    state.hooks.beacon = true;
    navigator.sendBeacon = function patchedSendBeacon(url, data) {
      if (isStealthActiveForAny() || isStoryStealthActiveForAny()) {
        try {
          const bodyStr = serializeBody(data);
          const check = shouldBlockHttpPayload(String(url || ''), bodyStr);
          if (check.block) {
            recordBlocked('sendBeacon', check.detail, null, check.isStory);
            return true;
          }
        } catch {}
      }
      return origSendBeacon(url, data);
    };
  }

  // ---------- Layer 3: ReStore Discovery + Write Guard + MAWBridge Guard ----------

  function findReStore() {
    if (state.reStore && typeof state.reStore.isClosed === 'function' && !state.reStore.isClosed()) {
      return state.reStore;
    }
    const candidates = [
      document.querySelector('a[href*="/t/"]'),
      document.querySelector('[role="navigation"]'),
      document.querySelector('[role="main"]'),
      document.body
    ].filter(Boolean);

    for (const el of candidates) {
      const fk = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
      if (!fk) continue;
      let f = el[fk];
      for (let i = 0; i < 180 && f; i++, f = f.return) {
        const v = f.memoizedProps && f.memoizedProps.value;
        if (v && typeof v === 'object' && v.tables && v.tables.messages && typeof v.runInTransaction === 'function') {
          state.reStore = v;
          installReStoreGuard(v);
          installMawBridgeGuard();
          return v;
        }
      }
    }
    return null;
  }

  function looksLikeReadReceiptTask(row, I64) {
    if (!row || typeof row !== 'object') return false;
    try {
      const labelStr = i64Str(row.label, I64) || String(row.label ?? '');
      const queueName = String(row.queueName || row.queue_name || row.taskName || row.type || '');
      const payload = typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload || '');
      const context = typeof row.context === 'string' ? row.context : '';

      const isRead =
        labelStr === '21' ||
        READ_RECEIPT_RE.test(queueName) ||
        READ_RECEIPT_RE.test(payload) ||
        READ_RECEIPT_RE.test(context);

      if (isRead) {
        const combined = queueName + ' ' + payload + ' ' + context;
        if (textMatchesStealthThread(combined)) return 'read receipt task';
      }

      if (state.blockTyping) {
        const isTyping = labelStr === '3' || TYPING_RE.test(queueName) || TYPING_RE.test(payload);
        if (isTyping && textMatchesStealthThread(queueName + ' ' + payload)) {
          return 'typing task';
        }
      }
    } catch {}
    return false;
  }

  function installReStoreGuard(rs) {
    if (!rs || rs[HOOKED_RS]) return;
    rs[HOOKED_RS] = true;
    state.hooks.reStore = true;

    const origRun = rs.runInTransaction.bind(rs);
    const TASK_TABLES = new Set([
      'pending_tasks',
      'pending_fire_and_forget_tasks',
      'e2ee_tasks'
    ]);

    rs.runInTransaction = function patchedRunInTransaction(fn, mode, ...rest) {
      if (mode !== 'readwrite' || !isStealthActiveForAny() || typeof fn !== 'function') {
        return origRun(fn, mode, ...rest);
      }

      const I64 = safeRequire('I64');
      const wrappedFn = (tx) => {
        if (!tx || typeof tx.table !== 'function') return fn(tx);
        const origTable = tx.table.bind(tx);
        const proxiedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === 'table') {
              return (tableName) => {
                const tbl = origTable(tableName);
                if (!tbl || !TASK_TABLES.has(tableName)) return tbl;
                return new Proxy(tbl, {
                  get(tTarget, tProp, tRecv) {
                    const val = Reflect.get(tTarget, tProp, tRecv);
                    if (typeof val === 'function' && (tProp === 'add' || tProp === 'put' || tProp === 'upsert')) {
                      return function guardedWrite(...args) {
                        const candidate = args[0];
                        const hit = looksLikeReadReceiptTask(candidate, I64);
                        if (hit) {
                          recordBlocked(`ReStore:${tableName}`, hit);
                          return Promise.resolve();
                        }
                        return val.apply(tTarget, args);
                      };
                    }
                    return typeof val === 'function' ? val.bind(tTarget) : val;
                  }
                });
              };
            }
            const v = Reflect.get(target, prop, receiver);
            return typeof v === 'function' ? v.bind(target) : v;
          }
        });
        return fn(proxiedTx);
      };

      return origRun(wrappedFn, mode, ...rest);
    };
  }

  function installMawBridgeGuard() {
    if (state.bridgeHooked) return;
    const maw = safeRequire('MAWBridge');
    if (!maw || typeof maw.getBridge !== 'function') return;
    try {
      const bridge = maw.getBridge();
      if (!bridge || bridge[HOOKED_BRIDGE]) return;
      bridge[HOOKED_BRIDGE] = true;
      state.bridgeHooked = true;

      const MAW_READ_RE = /markThread.*Read|markAsRead|sendReadReceipt|readReceipt|mark_thread_read/i;
      for (const methodName of ['fireAndForget', 'sendAndReceive']) {
        const orig = bridge[methodName];
        if (typeof orig !== 'function') continue;
        bridge[methodName] = function patchedBridgeCall(...args) {
          if (isStealthActiveForAny()) {
            try {
              const serialized = args.map(a => {
                if (typeof a === 'string') return a;
                try { return JSON.stringify(a); } catch { return String(a); }
              }).join(' ');
              if (MAW_READ_RE.test(serialized) && textMatchesStealthThread(serialized)) {
                recordBlocked(`MAWBridge.${methodName}`, 'E2EE read receipt');
                return Promise.resolve(undefined);
              }
            } catch {}
          }
          return orig.apply(this, args);
        };
      }
    } catch {}
  }

  // ---------- Path A: Strictly Read-Only ReStore Peek ----------

  async function iterateEntries(iterOrPromise, onEntry, maxItems = 40000) {
    const it = iterOrPromise && typeof iterOrPromise.then === 'function'
      ? await iterOrPromise
      : iterOrPromise;
    if (!it) return;

    let count = 0;
    if (typeof it.next === 'function') {
      while (count < maxItems) {
        const step = await it.next();
        if (!step || step.done) break;
        count += 1;
        const keepGoing = onEntry(step.value);
        if (keepGoing === false) break;
      }
    } else if (Symbol.iterator in Object(it)) {
      for (const val of it) {
        count += 1;
        const keepGoing = onEntry(val);
        if (keepGoing === false || count >= maxItems) break;
      }
    }
  }

  async function tryGetRow(tbl, key) {
    try {
      const a = await tbl.get(key);
      if (a) return a;
    } catch {}
    try {
      const b = await tbl.get([key]);
      if (b) return b;
    } catch {}
    return null;
  }

  async function peekThread(threadIdStr, limit = 30) {
    const rs = findReStore();
    if (!rs) {
      throw new Error('Messenger ReStore is not ready yet — wait a moment and try again.');
    }
    const I64 = safeRequire('I64');
    if (!I64 || typeof I64.of_string !== 'function') {
      throw new Error('Messenger I64 helper not found.');
    }

    const viewerId = getViewerId();
    const rawTk = I64.of_string(String(threadIdStr));

    return await rs.runInTransaction(async (tx) => {
      const threadsTbl = tx.table('threads');
      const messagesTbl = tx.table('messages');
      const contactsTbl = tx.table('contacts');
      const attachmentsTbl = tx.table('attachments');

      // 1. Resolve thread row (supports direct threadKey OR consistentThreadFbid for E2EE threads)
      let threadRow = await tryGetRow(threadsTbl, rawTk);
      if (threadRow) {
        const gotTk = i64Str(threadRow.threadKey, I64);
        const gotFbid = i64Str(threadRow.consistentThreadFbid, I64);
        if (gotTk !== String(threadIdStr) && gotFbid !== String(threadIdStr)) {
          threadRow = null;
        }
      }
      const targetKeyStrings = new Set([String(threadIdStr)]);

      if (!threadRow) {
        await iterateEntries(threadsTbl.entries(), (pair) => {
          const row = Array.isArray(pair) && pair.length === 2 ? pair[1] : pair;
          if (!row) return;
          const tkStr = i64Str(row.threadKey, I64);
          const fbidStr = i64Str(row.consistentThreadFbid, I64);
          if (tkStr === String(threadIdStr) || fbidStr === String(threadIdStr)) {
            threadRow = row;
            return false;
          }
        });
      }

      if (threadRow) {
        const tkStr = i64Str(threadRow.threadKey, I64);
        const fbidStr = i64Str(threadRow.consistentThreadFbid, I64);
        if (tkStr) targetKeyStrings.add(tkStr);
        if (fbidStr) targetKeyStrings.add(fbidStr);
      }

      const resolvedTk = (threadRow && threadRow.threadKey) ? threadRow.threadKey : rawTk;
      const resolvedKeyStr = i64Str(resolvedTk, I64) || String(threadIdStr);

      // 2. Collect cached messages for this thread (fast range query first, fallback full scan)
      const matchedMessages = [];
      let usedRange = false;

      const tryRangeQueries = [
        { gte: [resolvedTk, I64.min_int, ''], lte: [resolvedTk, I64.max_int, '\uffff'] },
        { gt: [resolvedTk], lt: [I64.succ ? I64.succ(resolvedTk) : resolvedTk] }
      ];

      for (const range of tryRangeQueries) {
        if (usedRange && matchedMessages.length > 0) break;
        try {
          const tmp = [];
          await iterateEntries(messagesTbl.entries(range), (pair) => {
            const row = Array.isArray(pair) && pair.length === 2 ? pair[1] : pair;
            if (!row) return;
            const mTk = i64Str(row.threadKey, I64);
            if (targetKeyStrings.has(mTk)) {
              tmp.push(row);
            }
          }, 5000);
          if (tmp.length > 0) {
            matchedMessages.push(...tmp);
            usedRange = true;
          }
        } catch {}
      }

      if (matchedMessages.length === 0) {
        await iterateEntries(messagesTbl.entries(), (pair) => {
          const row = Array.isArray(pair) && pair.length === 2 ? pair[1] : pair;
          if (!row) return;
          const mTk = i64Str(row.threadKey, I64);
          if (targetKeyStrings.has(mTk)) {
            matchedMessages.push(row);
          }
        });
      }

      // Deduplicate by messageId and sort ascending by timestampMs
      const byId = new Map();
      for (const m of matchedMessages) {
        const id = m.messageId || `${i64Str(m.timestampMs, I64)}_${Math.random()}`;
        if (!byId.has(id)) byId.set(id, m);
      }
      const allSorted = Array.from(byId.values()).sort(
        (a, b) => i64Num(a.timestampMs, I64) - i64Num(b.timestampMs, I64)
      );
      const recent = allSorted.slice(-limit);
      const recentMsgIds = new Set(recent.map(m => m.messageId).filter(Boolean));

      // 3. Collect attachments for those recent messages
      const attachmentsByMsg = new Map();
      if (recentMsgIds.size > 0 && attachmentsTbl) {
        let attRangeWorked = false;
        try {
          await iterateEntries(
            attachmentsTbl.entries({ gte: [resolvedTk, '', ''], lte: [resolvedTk, '\uffff', '\uffff'] }),
            (pair) => {
              const row = Array.isArray(pair) && pair.length === 2 ? pair[1] : pair;
              if (!row) return;
              if (recentMsgIds.has(row.messageId)) {
                if (!attachmentsByMsg.has(row.messageId)) attachmentsByMsg.set(row.messageId, []);
                attachmentsByMsg.get(row.messageId).push(row);
                attRangeWorked = true;
              }
            },
            3000
          );
        } catch {}

        if (!attRangeWorked) {
          await iterateEntries(attachmentsTbl.entries(), (pair) => {
            const row = Array.isArray(pair) && pair.length === 2 ? pair[1] : pair;
            if (!row) return;
            if (recentMsgIds.has(row.messageId) && targetKeyStrings.has(i64Str(row.threadKey, I64))) {
              if (!attachmentsByMsg.has(row.messageId)) attachmentsByMsg.set(row.messageId, []);
              attachmentsByMsg.get(row.messageId).push(row);
            }
          });
        }
      }

      // 4. Resolve participants (for nicknames, E2EE 1-on-1 partner contactId, and group detection)
      const participantsTbl = tx.table('participants');
      const nicknamesByContact = new Map();
      const participantContactIds = [];
      let participantCount = 0;

      if (participantsTbl) {
        let partRangeWorked = false;
        try {
          await iterateEntries(
            participantsTbl.entries({ gte: [resolvedTk, I64.min_int], lte: [resolvedTk, I64.max_int] }),
            (pair) => {
              const row = Array.isArray(pair) && pair.length === 2 ? pair[1] : pair;
              if (!row) return;
              if (targetKeyStrings.has(i64Str(row.threadKey, I64))) {
                partRangeWorked = true;
                participantCount += 1;
                const cid = i64Str(row.contactId, I64);
                if (cid) participantContactIds.push(cid);
                const nick = unvaultText(row.nickname || '');
                if (cid && nick) nicknamesByContact.set(cid, nick);
              }
            },
            500
          );
        } catch {}

        if (!partRangeWorked) {
          await iterateEntries(participantsTbl.entries(), (pair) => {
            const row = Array.isArray(pair) && pair.length === 2 ? pair[1] : pair;
            if (!row) return;
            if (targetKeyStrings.has(i64Str(row.threadKey, I64))) {
              participantCount += 1;
              const cid = i64Str(row.contactId, I64);
              if (cid) participantContactIds.push(cid);
              const nick = unvaultText(row.nickname || '');
              if (cid && nick) nicknamesByContact.set(cid, nick);
            }
          });
        }
      }

      const neededContacts = new Set();
      for (const m of recent) {
        const sid = i64Str(m.senderId, I64);
        if (sid) neededContacts.add(sid);
      }
      for (const pcid of participantContactIds) {
        if (pcid && pcid !== viewerId) neededContacts.add(pcid);
      }
      neededContacts.add(String(threadIdStr));
      if (resolvedKeyStr) neededContacts.add(resolvedKeyStr);

      const contactsMap = new Map();
      for (const cid of neededContacts) {
        try {
          const cRow = await tryGetRow(contactsTbl, I64.of_string(cid));
          if (cRow && i64Str(cRow.id, I64) === cid) {
            contactsMap.set(cid, cRow);
          }
        } catch {}
      }

      // Fallback scan if ReStore's tbl.get() missed any contact IDs
      const missingContacts = new Set(Array.from(neededContacts).filter(cid => !contactsMap.has(cid)));
      if (missingContacts.size > 0 && contactsTbl) {
        await iterateEntries(contactsTbl.entries(), (pair) => {
          const row = Array.isArray(pair) && pair.length === 2 ? pair[1] : pair;
          if (!row) return;
          const idStr = i64Str(row.id, I64);
          if (missingContacts.has(idStr)) {
            contactsMap.set(idStr, row);
            missingContacts.delete(idStr);
            if (missingContacts.size === 0) return false;
          }
        });
      }

      const distinctOtherSenders = Array.from(new Set(
        recent.map(m => i64Str(m.senderId, I64)).filter(id => id && id !== viewerId)
      ));
      const otherParticipants = participantContactIds.filter(id => id && id !== viewerId);

      // For E2EE 1-on-1 chats, threadKey != contactId, so resolve partner via participants or message senderId
      const partnerIdCandidates = [
        resolvedKeyStr,
        String(threadIdStr),
        ...otherParticipants,
        ...distinctOtherSenders
      ].filter(id => id && id !== viewerId);

      let partnerId = '';
      let partnerContact = null;
      for (const pid of partnerIdCandidates) {
        if (contactsMap.has(pid)) {
          partnerId = pid;
          partnerContact = contactsMap.get(pid);
          break;
        }
      }

      const partnerNickname =
        (partnerId && nicknamesByContact.get(partnerId)) ||
        nicknamesByContact.get(resolvedKeyStr) ||
        nicknamesByContact.get(String(threadIdStr)) ||
        '';
      const partnerRealName = unvaultText((partnerContact && (partnerContact.name || partnerContact.firstName)) || '');
      const rawGroupName = unvaultText((threadRow && (threadRow.name || threadRow.threadName)) || '');
      const memberCount = threadRow ? i64Num(threadRow.memberCount, I64) : 0;

      const isGroup =
        memberCount > 2 ||
        participantCount > 2 ||
        distinctOtherSenders.length > 1 ||
        Boolean(rawGroupName);

      // Prefer real name (or group name for groups); keep nickname available if set
      const threadName = isGroup
        ? (rawGroupName || partnerRealName || '')
        : (partnerRealName || partnerNickname || rawGroupName || '');
      const threadAvatar =
        (threadRow && (threadRow.threadPictureUrl || threadRow.threadPictureUrlFallback)) ||
        (partnerContact && (partnerContact.profilePictureUrl || partnerContact.profilePictureFallbackUrl)) ||
        '';
      const lastReadWatermarkMs = threadRow ? i64Num(threadRow.lastReadWatermarkTimestampMs, I64) : 0;
      const unreadCount = threadRow ? i64Num(threadRow.unreadMessageCount, I64) : 0;

      const formattedMessages = recent.map((m) => {
        const senderId = i64Str(m.senderId, I64);
        const isSelf = Boolean(viewerId && senderId === viewerId);
        const contact = contactsMap.get(senderId);
        const realName = unvaultText((contact && (contact.name || contact.firstName)) || '');
        const nick = nicknamesByContact.get(senderId) || '';
        const displaySender = isSelf
          ? 'You'
          : (realName || nick || 'Contact');
        const ts = i64Num(m.timestampMs, I64);
        const isUnread = Boolean(!isSelf && lastReadWatermarkMs > 0 && ts > lastReadWatermarkMs);
        const rawAtts = attachmentsByMsg.get(m.messageId) || [];

        const attachments = rawAtts.map((a) => ({
          previewUrl: unvaultText(a.previewUrlLarge || a.previewUrl || a.previewUrlFallback || ''),
          playableUrl: unvaultText(a.playableUrl || a.playableUrlFallback || ''),
          mimeType: a.playableUrlMimeType || a.previewUrlMimeType || '',
          filename: unvaultText(a.filename || ''),
          hasMedia: Boolean(a.hasMedia),
          hasXma: Boolean(a.hasXma),
          title: unvaultText(a.titleText || ''),
          subtitle: unvaultText(a.subtitleText || ''),
          description: unvaultText(a.descriptionText || '')
        }));

        return {
          id: m.messageId || '',
          senderId,
          senderName: displaySender,
          senderNickname: nick,
          senderAvatar: (contact && (contact.profilePictureUrl || contact.profilePictureFallbackUrl)) || '',
          isSelf,
          text: unvaultText(typeof m.text === 'string' ? m.text : ''),
          timestampMs: ts,
          isAdmin: Boolean(m.isAdminMessage),
          isUnsent: Boolean(m.isUnsent),
          isForwarded: Boolean(m.isForwarded),
          isEdited: i64Num(m.editCount, I64) > 0,
          isUnread,
          attachments
        };
      });

      return {
        thread: {
          threadId: String(threadIdStr),
          resolvedThreadKey: resolvedKeyStr,
          aliases: Array.from(targetKeyStrings),
          name: threadName,
          partnerNickname,
          avatarUrl: threadAvatar,
          snippet: unvaultText((threadRow && threadRow.snippet) || ''),
          lastReadWatermarkMs,
          unreadCount,
          isGroup,
          isDisappearing: Boolean(threadRow && threadRow.isDisappearingMode)
        },
        viewerId,
        totalCached: allSorted.length,
        messages: formattedMessages
      };
    }, 'readonly');
  }

  // ---------- Path A (Facebook Stories): Read-Only RelayFBEnvironment Peek ----------

  function getRelaySource() {
    for (const modName of ['RelayFBEnvironment', 'CometRelayEnvironment']) {
      const m = safeRequire(modName);
      const env = (m && typeof m.getStore === 'function')
        ? m
        : (m && m.default && typeof m.default.getStore === 'function' ? m.default : null);
      if (env) {
        try {
          const src = env.getStore().getSource();
          if (src && typeof src.getRecordIDs === 'function' && typeof src.get === 'function') {
            return src;
          }
        } catch {}
      }
    }
    return null;
  }

  function relayRef(src, val) {
    if (!val || typeof val !== 'object') return null;
    if (val.__ref) return src.get(val.__ref) || null;
    return val;
  }

  function relayRefs(src, val) {
    if (!val || typeof val !== 'object') return [];
    if (Array.isArray(val.__refs)) {
      return val.__refs.map(id => src.get(id)).filter(Boolean);
    }
    if (Array.isArray(val)) return val.map(v => relayRef(src, v)).filter(Boolean);
    return [];
  }

  function extractOwnerInfo(src, ownerRec) {
    if (!ownerRec || typeof ownerRec !== 'object') return { name: '', avatarUrl: '' };
    const name = ownerRec.name || ownerRec.short_name || '';
    let avatarUrl = '';
    for (const k of Object.keys(ownerRec)) {
      if (k.startsWith('profile_picture')) {
        const pic = relayRef(src, ownerRec[k]);
        if (pic && typeof pic.uri === 'string' && pic.uri.startsWith('http')) {
          avatarUrl = pic.uri;
          if (/width:150|width:160|width:110/.test(k)) break;
        }
      }
    }
    return { name, avatarUrl };
  }

  function resolveRelayProvidedVars(q) {
    const out = {};
    const pv = q && q.params && q.params.providedVariables;
    if (pv && typeof pv === 'object') {
      for (const [k, provider] of Object.entries(pv)) {
        try {
          if (provider && typeof provider.get === 'function') {
            out[k] = provider.get();
          } else if (typeof provider === 'function') {
            out[k] = provider();
          } else {
            out[k] = provider;
          }
        } catch {}
      }
    }
    const argDefs = (q && q.operation && Array.isArray(q.operation.argumentDefinitions))
      ? q.operation.argumentDefinitions
      : [];
    for (const arg of argDefs) {
      if (!arg || !arg.name || (arg.name in out)) continue;
      if (arg.name.startsWith('__relay_internal__pv__')) {
        out[arg.name] = arg.defaultValue != null ? arg.defaultValue : false;
      } else if (arg.defaultValue != null) {
        out[arg.name] = arg.defaultValue;
      }
    }
    return out;
  }

  function looksLikeTinyAvatarUrl(url) {
    if (typeof url !== 'string') return true;
    return /p\d{2,3}x\d{2,3}|s(?:24|32|40|48|50|60|80|100|110|150|160)x(?:24|32|40|48|50|60|80|100|110|150|160)/i.test(url);
  }

  function extractPlainStoryNodeMedia(node) {
    if (!node || typeof node !== 'object') return null;
    const images = [];
    const videos = [];
    let caption = '';
    let music = '';
    const visited = new WeakSet();

    function walk(obj, depth, parentKey) {
      if (!obj || typeof obj !== 'object' || depth > 10) return;
      if (visited.has(obj)) return;
      visited.add(obj);

      const tn = obj.__typename || '';
      if (tn === 'User' || tn === 'Page' || parentKey === 'story_bucket_owner' || parentKey === 'actors' || parentKey === 'owner' || parentKey === 'seen_by' || parentKey === 'feedback') {
        return;
      }

      if (/Music/i.test(tn) || parentKey === 'music_asset_info') {
        const title = obj.song_title || obj.title || obj.music_asset_title || '';
        const artist = obj.artist_name || obj.display_artist || obj.subtitle || '';
        if (title && !music) music = artist ? `${title} — ${artist}` : title;
      }

      if (typeof obj.text === 'string' && obj.text.trim() && (parentKey === 'message' || parentKey === 'text_with_entities' || tn === 'TextWithEntities')) {
        if (!caption) caption = obj.text.trim();
      }

      for (const vk of ['playable_url_quality_hd', 'browser_native_hd_url', 'progressive_url', 'playable_url', 'browser_native_sd_url']) {
        if (typeof obj[vk] === 'string' && obj[vk].startsWith('http')) {
          const isHd = /hd/i.test(vk) || /HD/i.test(String(obj.metadata?.quality || ''));
          videos.push({ url: obj[vk], hd: isHd ? 2 : 1 });
        }
      }

      if (typeof obj.uri === 'string' && obj.uri.startsWith('http')) {
        if (/\.mp4(\?|$)/i.test(obj.uri)) {
          videos.push({ url: obj.uri, hd: 1 });
        } else if (!/profile_picture|actor|avatar|icon|favicon/i.test(parentKey || '') && !looksLikeTinyAvatarUrl(obj.uri)) {
          const w = Number(obj.width) || 0;
          const h = Number(obj.height) || 0;
          if ((w === 0 && h === 0) || Math.max(w, h) >= 240) {
            const area = (w && h) ? w * h : (/full|large|image|photo|media/i.test(parentKey || '') ? 400000 : 150000);
            const penalty = /blur|mini|thumb/i.test(parentKey || '') ? 0.15 : 1;
            images.push({ url: obj.uri, score: area * penalty });
          }
        }
      }

      if (Array.isArray(obj)) {
        for (const item of obj.slice(0, 20)) walk(item, depth + 1, parentKey);
      } else {
        for (const [k, v] of Object.entries(obj)) {
          if (!v || typeof v !== 'object') continue;
          if (/profile_picture|story_bucket_owner|actors|owner|seen_by|feedback|reactors/i.test(k)) continue;
          walk(v, depth + 1, k);
        }
      }
    }

    walk(node, 0, 'root');
    videos.sort((a, b) => b.hd - a.hd);
    images.sort((a, b) => b.score - a.score);

    const bestVideo = videos[0]?.url || '';
    const bestImage = images[0]?.url || '';
    if (!bestVideo && !bestImage && !caption && !music) return null;

    return {
      id: String(node.id || ''),
      imageUrl: bestImage,
      videoUrl: bestVideo,
      caption,
      music,
      creationTimeMs: node.creation_time ? Number(node.creation_time) * 1000 : 0
    };
  }

  async function fetchFbStoryViaGraphQL(bucketId) {
    if (typeof origFetch !== 'function' || !bucketId) return null;
    const q = safeRequire('StoriesSuspenseContentPaneRootWithEntryPointQuery.graphql');
    if (!q || !q.params || !q.params.id) return null;

    const dtsgMod = safeRequire('DTSGInitialData');
    const lsdMod = safeRequire('LSD');
    const dtsg = (dtsgMod && dtsgMod.token) || '';
    const lsd = (lsdMod && lsdMod.token) || '';

    const varsObj = {
      ...resolveRelayProvidedVars(q),
      blur: 10,
      bucketID: String(bucketId),
      initialBucketID: String(bucketId),
      initialLoad: true,
      scale: Math.round(window.devicePixelRatio || 1),
      shouldEnableArmadilloStoryReply: false,
      shouldEnableLiveInStories: false,
      feedbackSource: 65,
      useDefaultActor: false,
      feedLocation: 'COMET_MEDIA_VIEWER',
      focusCommentID: null,
      shouldDeferLoad: false,
      isStoriesArchive: false,
      isFbNotesIncluded: true
    };

    const body = new URLSearchParams({
      ...(dtsg ? { fb_dtsg: dtsg } : {}),
      ...(lsd ? { lsd } : {}),
      fb_api_caller_class: 'RelayModern',
      fb_api_req_friendly_name: q.params.name,
      variables: JSON.stringify(varsObj),
      server_timestamps: 'true',
      doc_id: q.params.id
    });

    const headers = {
      'content-type': 'application/x-www-form-urlencoded',
      'x-fb-friendly-name': q.params.name
    };
    if (lsd) headers['x-fb-lsd'] = lsd;

    const res = await origFetch('/api/graphql/', {
      method: 'POST',
      credentials: 'include',
      headers,
      body
    });
    if (!res.ok) {
      reportRuntimeWarning('FB_STORY_GQL_ERR', `Facebook Story GraphQL returned HTTP ${res.status} — Meta may have changed query parameters.`);
      return null;
    }
    clearRuntimeWarning('FB_STORY_GQL_ERR');

    const rawText = await res.text();
    // Facebook GraphQL responses may be newline-delimited JSON chunks (for @defer/@stream)
    const chunks = rawText
      .replace(/^for\s*\(;;\);/, '')
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean);

    const cardsById = new Map();
    let ownerName = '';
    let ownerAvatar = '';
    let isCloseFriends = false;

    const targetBucketStr = String(bucketId);
    const scanChunk = (obj, depth = 0) => {
      if (!obj || typeof obj !== 'object' || depth > 12) return;

      // Skip neighboring buckets returned in the viewer carousel that don't match our requested bucketId
      if (
        (obj.unified_stories || obj.story_bucket_owner || /Bucket/i.test(obj.__typename || '')) &&
        obj.id != null &&
        String(obj.id) !== targetBucketStr
      ) {
        return;
      }

      if (obj.story_bucket_owner && typeof obj.story_bucket_owner === 'object') {
        if (!ownerName && (obj.story_bucket_owner.name || obj.story_bucket_owner.short_name)) {
          ownerName = obj.story_bucket_owner.name || obj.story_bucket_owner.short_name;
        }
        if (!ownerAvatar && obj.story_bucket_owner.profile_picture && obj.story_bucket_owner.profile_picture.uri) {
          ownerAvatar = obj.story_bucket_owner.profile_picture.uri;
        }
      }
      if (obj.should_show_close_friend_badge) isCloseFriends = true;

      // Harvest Story cards from unified_stories.edges[].node or direct Story objects with attachments
      if (obj.unified_stories && Array.isArray(obj.unified_stories.edges)) {
        for (const edge of obj.unified_stories.edges) {
          const n = edge && edge.node;
          if (n && n.id) {
            const parsed = extractPlainStoryNodeMedia(n);
            if (parsed) cardsById.set(parsed.id || `c_${cardsById.size}`, parsed);
          }
        }
      }
      if (obj.__typename === 'Story' && obj.id && Array.isArray(obj.attachments) && obj.attachments.length > 0) {
        const parsed = extractPlainStoryNodeMedia(obj);
        if (parsed) {
          const prev = cardsById.get(parsed.id);
          if (!prev || (!prev.videoUrl && parsed.videoUrl) || (!prev.imageUrl && parsed.imageUrl)) {
            cardsById.set(parsed.id, { ...(prev || {}), ...parsed, imageUrl: parsed.imageUrl || prev?.imageUrl || '', videoUrl: parsed.videoUrl || prev?.videoUrl || '' });
          }
        }
      }

      if (Array.isArray(obj)) {
        for (const item of obj) scanChunk(item, depth + 1);
      } else {
        for (const v of Object.values(obj)) {
          if (v && typeof v === 'object') scanChunk(v, depth + 1);
        }
      }
    };

    for (const line of chunks) {
      try {
        scanChunk(JSON.parse(line), 0);
      } catch {}
    }

    return {
      ownerName,
      ownerAvatar,
      isCloseFriends,
      cards: Array.from(cardsById.values())
    };
  }

  function extractStoryCardMedia(src, cardRec) {
    if (!cardRec || typeof cardRec !== 'object') return null;
    const images = [];
    const videos = [];
    let caption = '';
    let music = '';
    const visited = new Set();

    function walk(rec, depth, parentKey) {
      if (!rec || typeof rec !== 'object' || depth > 8) return;
      const rid = rec.__id;
      if (rid) {
        if (visited.has(rid)) return;
        visited.add(rid);
      }

      const tn = rec.__typename || '';
      if (tn === 'User' || tn === 'Page' || /profile_picture|story_bucket_owner|actors|owner/i.test(parentKey || '')) {
        return;
      }

      if (tn === 'StoryOverlayMusicSticker' || /Music/i.test(tn)) {
        const title = rec.song_title || rec.title || rec.music_asset_title || '';
        const artist = rec.artist_name || rec.subtitle || '';
        if (title && !music) music = artist ? `${title} — ${artist}` : title;
      }

      if (typeof rec.text === 'string' && rec.text.trim() && (parentKey === 'message' || parentKey === 'text_with_entities' || tn === 'TextWithEntities')) {
        if (!caption) caption = rec.text.trim();
      }

      for (const vk of ['playable_url_quality_hd', 'browser_native_hd_url', 'playable_url', 'browser_native_sd_url', 'progressive_url']) {
        if (typeof rec[vk] === 'string' && rec[vk].startsWith('http')) {
          videos.push({ url: rec[vk], hd: /hd/i.test(vk) ? 2 : 1 });
        }
      }

      if (typeof rec.uri === 'string' && rec.uri.startsWith('http')) {
        if (/\.mp4(\?|$)/i.test(rec.uri)) {
          videos.push({ url: rec.uri, hd: 1 });
        } else if (!/profile_picture|actor|avatar/i.test(parentKey || '') && !looksLikeTinyAvatarUrl(rec.uri)) {
          const w = Number(rec.width) || 0;
          const h = Number(rec.height) || 0;
          const isStoryMediaKey = /image|preview|photo|media/i.test(parentKey || '') || tn === 'Image';
          if (isStoryMediaKey && (w === 0 || Math.max(w, h) >= 240)) {
            const area = w && h ? w * h : (/preview|full|large|photo/i.test(parentKey || '') ? 300000 : 120000);
            const penalty = /blur|thumb/i.test(parentKey || '') ? 0.1 : 1;
            images.push({ url: rec.uri, score: area * penalty });
          }
        }
      }

      for (const [k, v] of Object.entries(rec)) {
        if (!v || typeof v !== 'object') continue;
        if (/profile_picture|story_bucket_owner|actors|owner|seen_by|feedback/i.test(k)) continue;
        if (v.__ref) {
          walk(src.get(v.__ref), depth + 1, k);
        } else if (Array.isArray(v.__refs)) {
          for (const refId of v.__refs.slice(0, 12)) {
            walk(src.get(refId), depth + 1, k);
          }
        } else if (Array.isArray(v)) {
          for (const item of v.slice(0, 12)) walk(item, depth + 1, k);
        } else {
          walk(v, depth + 1, k);
        }
      }
    }

    walk(cardRec, 0, 'root');

    videos.sort((a, b) => b.hd - a.hd);
    images.sort((a, b) => b.score - a.score);

    const bestVideo = videos[0]?.url || '';
    const bestImage = images[0]?.url || '';
    const creationTimeMs = cardRec.creation_time ? Number(cardRec.creation_time) * 1000 : 0;

    return {
      id: cardRec.id || cardRec.__id || '',
      imageUrl: bestImage,
      videoUrl: bestVideo,
      caption,
      music,
      creationTimeMs
    };
  }

  async function peekStory(bucketId, cardId) {
    const src = getRelaySource();
    let bucketRec = null;
    let owner = { name: '', avatarUrl: '' };
    let relayCards = [];

    if (src) {
      const ids = src.getRecordIDs();
      bucketRec = bucketId ? src.get(String(bucketId)) : null;
      if (!bucketRec || !/Bucket/i.test(bucketRec.__typename || '')) {
        bucketRec = null;
        for (const rid of ids) {
          const rec = src.get(rid);
          if (rec && /Bucket/i.test(rec.__typename || '') && String(rec.id || '') === String(bucketId)) {
            bucketRec = rec;
            break;
          }
        }
      }

      const ownerRec = bucketRec ? relayRef(src, bucketRec.story_bucket_owner) : null;
      owner = extractOwnerInfo(src, ownerRec);

      const cardRecs = [];
      const seenCardIds = new Set();
      const pushCard = (rec) => {
        if (!rec || typeof rec !== 'object') return;
        const cid = rec.id || rec.__id;
        if (!cid || seenCardIds.has(cid)) return;
        seenCardIds.add(cid);
        cardRecs.push(rec);
      };

      if (bucketRec) {
        for (const k of Object.keys(bucketRec)) {
          if (k.startsWith('unified_stories')) {
            const conn = relayRef(src, bucketRec[k]);
            if (conn) {
              for (const edge of relayRefs(src, conn.edges)) pushCard(relayRef(src, edge.node));
              for (const node of relayRefs(src, conn.nodes)) pushCard(node);
            }
          }
        }
        pushCard(relayRef(src, bucketRec.first_story_to_show));
        pushCard(relayRef(src, bucketRec.thumbnail_story_to_show));
      }

      if (cardId) {
        let directCard = src.get(String(cardId));
        if (!directCard) {
          for (const rid of ids) {
            const rec = src.get(rid);
            if (rec && String(rec.id || '') === String(cardId)) {
              directCard = rec;
              break;
            }
          }
        }
        pushCard(directCard);
      }

      relayCards = cardRecs
        .map(rec => extractStoryCardMedia(src, rec))
        .filter(c => c && (c.imageUrl || c.videoUrl || c.caption || c.music));
    }

    // Fetch full-res slides + playable videos via read-only Content Pane GraphQL query (0 Seen!)
    let gqlData = null;
    try {
      gqlData = await fetchFbStoryViaGraphQL(bucketId);
    } catch {}

    const cards = (gqlData && gqlData.cards && gqlData.cards.length > 0)
      ? gqlData.cards
      : relayCards;

    return {
      bucketId: String(bucketId || (bucketRec && bucketRec.id) || ''),
      ownerName: (gqlData && gqlData.ownerName) || owner.name,
      ownerAvatar: (gqlData && gqlData.ownerAvatar) || owner.avatarUrl,
      isSeen: Boolean(bucketRec && bucketRec.is_bucket_seen_by_viewer),
      isCloseFriends: Boolean((gqlData && gqlData.isCloseFriends) || (bucketRec && bucketRec.should_show_close_friend_badge)),
      totalCachedCards: cards.length,
      cards
    };
  }

  // ---------- Path A (Instagram Stories & DMs): Cache + Strictly Read-Only Fetch ----------

  function igApiHeaders() {
    const csrf = getIgCookie('csrftoken');
    const headers = {
      'x-ig-app-id': '936619743392459',
      'x-requested-with': 'XMLHttpRequest'
    };
    if (csrf) headers['x-csrftoken'] = csrf;
    return headers;
  }

  async function igReadJson(url) {
    const epoch = refreshScope();
    if (typeof origFetch !== 'function') throw new Error('fetch unavailable');
    const res = await origFetch(url, {
      method: 'GET',
      credentials: 'include',
      headers: igApiHeaders()
    });
    if (!res.ok) throw new Error(`Instagram API HTTP ${res.status}`);
    const json = await res.json();
    if (epoch !== refreshScope()) throw new Error('Account changed');
    return json;
  }

  function findIgProfileIdFromSsr(username) {
    const clean = String(username || '').toLowerCase();
    if (!clean) return '';
    const esc = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const reBefore = new RegExp(`"(?:id|pk)"\\s*:\\s*"?(\\d{4,})"?[^}]{0,260}"username"\\s*:\\s*"${esc}"`, 'i');
    const reAfter = new RegExp(`"username"\\s*:\\s*"${esc}"[^}]{0,260}"(?:id|pk)"\\s*:\\s*"?(\\d{4,})"?`, 'i');

    let initialSsrProfileId = '';
    for (const s of document.querySelectorAll('script[type="application/json"]')) {
      const txt = s.textContent || '';
      if (!txt || txt.length > 500000) continue;
      if (txt.toLowerCase().includes(`"${clean}"`)) {
        const mBefore = txt.match(reBefore);
        if (mBefore) return mBefore[1];
        const mAfter = txt.match(reAfter);
        if (mAfter) return mAfter[1];
      }
      if (!initialSsrProfileId) {
        const mf = txt.match(/"profile_id"\s*:\s*"(\d{4,})"/);
        if (mf) initialSsrProfileId = mf[1];
      }
    }
    // ONLY trust the initial HTML's generic profile_id if we are still on the SAME account that originally loaded!
    if (initialSsrProfileId && INITIAL_IG_PATH_USER && clean === INITIAL_IG_PATH_USER) {
      return initialSsrProfileId;
    }
    return '';
  }

  async function resolveIgUserIdBySearch(username) {
    const clean = String(username || '').trim().replace(/^@/, '');
    const key = clean.toLowerCase();
    if (!clean) return '';

    // 1. Try Instagram's read-only topsearch API (fast, exact username match)
    for (const url of [
      `/api/v1/web/search/topsearch/?context=blended&query=${encodeURIComponent(clean)}`,
      `/api/v1/users/search/?q=${encodeURIComponent(clean)}`
    ]) {
      try {
        const json = await igReadJson(url);
        const list = (json && Array.isArray(json.users)) ? json.users : [];
        for (const item of list) {
          const u = (item && item.user) || item;
          if (!u) continue;
          rememberIgUser(u);
          if (String(u.username || '').toLowerCase() === key) {
            const uid = String(u.pk || u.id || '');
            if (/^\d{4,}$/.test(uid)) return uid;
          }
        }
      } catch {}
    }
    return '';
  }

  function findIgHighlightIdFromProbe(titleHint, coverUrlHint) {
    try {
      const el = document.querySelector('[data-mp-hl-probe="1"]');
      if (!el) return '';
      const fk = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
      if (!fk) return '';

      const normTitle = String(titleHint || '').trim().toLowerCase();
      const coverKey = String(coverUrlHint || '').split('?')[0].slice(-48);
      const candidates = [];
      const seenObjs = new WeakSet();

      const inspectObj = (obj, depth = 0) => {
        if (!obj || depth > 4) return;
        if (typeof obj === 'string') {
          if (/^highlight:\d{5,}$/.test(obj)) {
            candidates.push({ id: obj, score: 1 });
          }
          return;
        }
        if (typeof obj !== 'object') return;
        if (seenObjs.has(obj)) return;
        seenObjs.add(obj);

        const rawId = typeof obj.id === 'string' ? obj.id
          : (typeof obj.reelId === 'string' ? obj.reelId
            : (typeof obj.highlightId === 'string' ? obj.highlightId : ''));
        if (/^highlight:\d{5,}$/.test(rawId)) {
          let score = 2;
          const objTitle = typeof obj.title === 'string' ? obj.title.trim().toLowerCase() : '';
          if (normTitle && objTitle && objTitle === normTitle) score += 10;
          const objCover =
            (obj.cover_media && obj.cover_media.cropped_image_version && obj.cover_media.cropped_image_version.url) ||
            (typeof obj.coverUrl === 'string' ? obj.coverUrl : '');
          if (coverKey && objCover && objCover.includes(coverKey)) score += 8;
          candidates.push({ id: rawId, score, obj });
          if (obj.cover_media || obj.title) ingestIgHighlight(obj, null);
        }

        if (Array.isArray(obj)) {
          for (const item of obj.slice(0, 20)) inspectObj(item, depth + 1);
          return;
        }

        let keysChecked = 0;
        for (const [k, v] of Object.entries(obj)) {
          if (keysChecked++ > 35) break;
          if (k === 'children' || k === 'return' || k === 'sibling' || k === 'stateNode' || k.startsWith('_')) continue;
          if (v && (typeof v === 'string' || typeof v === 'object')) {
            inspectObj(v, depth + 1);
          }
        }
      };

      let f = el[fk];
      for (let i = 0; i < 30 && f; i++, f = f.return) {
        if (f.memoizedProps) inspectObj(f.memoizedProps, 0);
        // Stop early once we found a single unambiguous highlight on this tile's direct Fiber
        const best = candidates.slice().sort((a, b) => b.score - a.score)[0];
        if (best && (best.score >= 10 || (i <= 8 && candidates.length === 1))) {
          return best.id;
        }
      }

      if (candidates.length > 0) {
        candidates.sort((a, b) => b.score - a.score);
        return candidates[0].id;
      }
    } catch {}
    return '';
  }

  function findIgHighlightIdFromSsr(titleHint, coverUrlHint) {
    const normTitle = String(titleHint || '').trim().toLowerCase();
    const coverKey = String(coverUrlHint || '').split('?')[0].slice(-40);
    let fallbackId = '';

    for (const s of document.querySelectorAll('script[type="application/json"]')) {
      const txt = s.textContent || '';
      if (!txt || txt.length > 600000 || !txt.includes('highlight:')) continue;
      const re = /"id"\s*:\s*"(highlight:\d{5,})"/g;
      let m;
      while ((m = re.exec(txt)) !== null) {
        const hlId = m[1];
        if (!fallbackId) fallbackId = hlId;
        const windowTxt = txt.slice(Math.max(0, m.index - 220), Math.min(txt.length, m.index + 520)).toLowerCase();
        if (normTitle && windowTxt.includes(`"title":"${normTitle}"`)) return hlId;
        if (coverKey && windowTxt.includes(coverKey.toLowerCase())) return hlId;
      }
    }
    return normTitle ? '' : fallbackId;
  }

  async function fetchIgStoryViaGraphQL(reelId, isHighlight = false) {
    const epoch = refreshScope();
    if (typeof origFetch !== 'function' || !reelId) return null;
    const queryNames = isHighlight
      ? ['PolarisStoriesV3ReelPageStandaloneQuery.graphql', 'PolarisStoriesV3HighlightsPageQuery.graphql']
      : ['PolarisStoriesV3ReelPageStandaloneQuery.graphql'];
    let q = null;
    for (const qn of queryNames) {
      const cand = safeRequire(qn);
      if (cand && cand.params && cand.params.id) { q = cand; break; }
    }
    if (!q) return null;

    const dtsgMod = safeRequire('DTSGInitialData');
    const lsdMod = safeRequire('LSD');
    const dtsg = (dtsgMod && dtsgMod.token) || '';
    const lsd = (lsdMod && lsdMod.token) || '';
    const csrf = getIgCookie('csrftoken');

    // Auto-populate all required Polaris GraphQL variables via Relay's own providedVariables
    const varsObj = {
      ...resolveRelayProvidedVars(q),
      reel_ids_arr: [String(reelId)],
      is_highlight: Boolean(isHighlight)
    };

    const body = new URLSearchParams({
      ...(dtsg ? { fb_dtsg: dtsg } : {}),
      ...(lsd ? { lsd } : {}),
      fb_api_caller_class: 'RelayModern',
      fb_api_req_friendly_name: q.params.name,
      variables: JSON.stringify(varsObj),
      server_timestamps: 'true',
      doc_id: q.params.id
    });

    const headers = {
      'content-type': 'application/x-www-form-urlencoded',
      'x-ig-app-id': '936619743392459',
      'x-fb-friendly-name': q.params.name,
      'x-requested-with': 'XMLHttpRequest'
    };
    if (csrf) headers['x-csrftoken'] = csrf;
    if (lsd) headers['x-fb-lsd'] = lsd;

    const res = await origFetch('/graphql/query', {
      method: 'POST',
      credentials: 'include',
      headers,
      body
    });
    if (!res.ok) {
      reportRuntimeWarning('IG_STORY_GQL_ERR', `Instagram Story GraphQL returned HTTP ${res.status} — Meta may have changed query parameters.`);
      return null;
    }
    clearRuntimeWarning('IG_STORY_GQL_ERR');
    const txt = await res.text();
    if (epoch !== refreshScope()) return null;
    sniffIgResponseJson('/graphql/query', txt);
    try {
      const parsed = JSON.parse(txt);
      // Belt-and-suspenders: if querying a highlight and sniff didn't store items under reelId, extract directly
      if (isHighlight && parsed && parsed.data) {
        const hlKey = String(reelId).startsWith('highlight:') ? String(reelId) : `highlight:${reelId}`;
        const existing = igCache.highlightsById.get(hlKey);
        if (!existing || !existing.items || existing.items.length === 0) {
          const stack = [parsed.data];
          const seen = new WeakSet();
          while (stack.length > 0) {
            const cur = stack.pop();
            if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
            seen.add(cur);
            if (Array.isArray(cur.items) && cur.items.length > 0) {
              ingestIgHighlight({ ...cur, id: hlKey, reel_type: 'highlight_reel' }, null);
              break;
            }
            for (const v of Object.values(cur)) {
              if (v && typeof v === 'object') stack.push(v);
            }
          }
        }
      }
      return parsed;
    } catch {
      return null;
    }
  }

  async function peekIgHighlight(highlightIdHint, profileUsername, titleHint, coverUrlHint, indexHint) {
    const cleanUser = String(profileUsername || '').trim().replace(/^@/, '');
    const userKey = cleanUser.toLowerCase();
    const normTitle = String(titleHint || '').trim().toLowerCase();
    const coverKey = String(coverUrlHint || '').split('?')[0].slice(-48);
    const STORY_TTL_MS = 2 * 60 * 1000;

    // 1. Resolve exact "highlight:<ID>" across 4 tiers: DOM href -> React Fiber -> Passive igCache -> SSR JSON
    let hlId = '';
    if (highlightIdHint) {
      const hm = String(highlightIdHint).match(/(?:^highlight:)?(\d{5,})$/);
      if (hm) hlId = `highlight:${hm[1]}`;
    }

    if (!hlId) {
      hlId = findIgHighlightIdFromProbe(titleHint, coverUrlHint);
    }

    if (!hlId && userKey) {
      const userHls = igCache.highlightsByUser.get(userKey) || [];
      let match = null;
      if (normTitle) match = userHls.find(h => h.title && h.title.toLowerCase() === normTitle);
      if (!match && coverKey) match = userHls.find(h => h.coverUrl && h.coverUrl.includes(coverKey));
      if (!match && typeof indexHint === 'number' && indexHint >= 0 && indexHint < userHls.length) {
        match = userHls[indexHint];
      }
      if (match) hlId = match.highlightId;
    }

    if (!hlId && (normTitle || coverKey)) {
      for (const h of igCache.highlightsById.values()) {
        if (userKey && h.username && h.username.toLowerCase() !== userKey) continue;
        if (normTitle && h.title && h.title.toLowerCase() === normTitle) { hlId = h.highlightId; break; }
        if (coverKey && h.coverUrl && h.coverUrl.includes(coverKey)) { hlId = h.highlightId; break; }
      }
    }

    if (!hlId) {
      hlId = findIgHighlightIdFromSsr(titleHint, coverUrlHint);
    }

    let cached = hlId ? igCache.highlightsById.get(hlId) : null;
    const hasFreshCache = Boolean(
      cached &&
      cached.items &&
      cached.items.length > 0 &&
      (Date.now() - (cached.itemsFetchedAt || 0) < STORY_TTL_MS)
    );

    // 2. Fetch full-HD highlight slides & videos via Polaris read-only GraphQL (is_highlight: true, 0 Seen!)
    if (!hasFreshCache && hlId) {
      try {
        await fetchIgStoryViaGraphQL(hlId, true);
        cached = igCache.highlightsById.get(hlId) || cached;
      } catch {}
    }

    const numericId = hlId ? hlId.replace(/^highlight:/, '') : '';
    const uKnown = userKey ? igCache.usersByName.get(userKey) : null;
    const ownerBase = (cached && (cached.username || cached.fullName)) || (uKnown && (uKnown.username || uKnown.fullName)) || cleanUser || '';
    const hlTitle = (cached && cached.title) || String(titleHint || '').trim();
    const displayName = ownerBase && hlTitle
      ? `${ownerBase} · ${hlTitle}`
      : (hlTitle || ownerBase || 'Story Highlight');

    const cards = (cached && cached.items) || [];
    return {
      bucketId: hlId || userKey,
      aliases: [hlId, numericId, userKey].filter(Boolean),
      ownerName: displayName,
      ownerAvatar: (cached && cached.coverUrl) || coverUrlHint || (cached && cached.avatarUrl) || (uKnown && uKnown.avatarUrl) || '',
      isSeen: false,
      isCloseFriends: false,
      isHighlight: true,
      totalCachedCards: cards.length,
      cards
    };
  }

  // Last resort for a profile reached through Instagram's in-page navigation.
  // Read only JSON from the exact profile document. Never render that HTML.
  function profileDocumentId(html, key) {
    const matches = new Set();
    const profiles = new Set();
    const id = value => {
      if (typeof value === 'number' && !Number.isSafeInteger(value)) return '';
      return /^\d{4,}$/.test(String(value)) ? String(value) : '';
    };
    const scripts = /<script\b[^>]*\btype\s*=\s*["']application\/json["'][^>]*>([\s\S]*?)<\/script\s*>/gi;
    for (const [, text] of html.matchAll(scripts)) {
      if (!text.includes('"profile_id"') && !text.toLowerCase().includes('"' + key + '"')) continue;
      try {
        JSON.parse(text, (_, obj) => {
          if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
          const name = typeof obj.username === 'string' ? obj.username.toLowerCase() : '';
          if (name === key) {
            const uid = id(obj.pk) || id(obj.pk_id) || id(obj.id);
            if (uid) matches.add(uid);
          }
          if (id(obj.profile_id) && (!name || name === key)) profiles.add(id(obj.profile_id));
          return obj;
        });
      } catch { /* Ignore non-JSON blocks. */ }
    }
    if (matches.size) return matches.size === 1 ? matches.values().next().value : '';
    return profiles.size === 1 ? profiles.values().next().value : '';
  }

  async function recoverProfileId(key, epoch, overlay) {
    const stillOpen = () => overlay?.isConnected && epoch === refreshScope() &&
      location.pathname.toLowerCase().replace(/\/$/, '') === '/' + key;
    if (!isInstagram() || !/^[a-z0-9._]{1,30}$/.test(key) || !stillOpen()) return '';
    const path = location.origin + '/' + key + '/';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2400);
    try {
      const res = await origFetch(path, {
        mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
        cache: 'no-store', signal: controller.signal, headers: { Accept: 'text/html' }
      });
      if (!res.ok || res.url !== path || !/^text\/html\b/i.test(res.headers.get('content-type'))) return '';
      const html = await res.text();
      return stillOpen() ? profileDocumentId(html, key) : '';
    } catch {
      return '';
    } finally {
      clearTimeout(timer);
    }
  }

  async function peekIgStory(username, userIdHint) {
    const epoch = accountEpoch;
    const overlay = document.getElementById('mp-overlay');
    const cleanUser = String(username || '').trim().replace(/^@/, '');
    const key = cleanUser.toLowerCase();
    const STORY_TTL_MS = 2 * 60 * 1000;

    let cached = (key && igCache.storiesByUser.get(key)) || (userIdHint && igCache.storiesById.get(String(userIdHint))) || null;
    const knownUser = key ? igCache.usersByName.get(key) : null;

    // 1. Resolve userId in priority order: live sniffed usersByName -> story cache -> reels_tray -> safe SSR -> search API
    let userId =
      (knownUser && knownUser.userId) ||
      (cached && cached.userId) ||
      String(userIdHint || '');

    if (!userId && cleanUser) {
      try {
        const trayJson = await igReadJson('/api/v1/feed/reels_tray/');
        if (trayJson && Array.isArray(trayJson.tray)) {
          for (const r of trayJson.tray) ingestIgReel(r);
        }
        cached = igCache.storiesByUser.get(key) || cached;
        const u2 = igCache.usersByName.get(key);
        userId = (u2 && u2.userId) || (cached && cached.userId) || userId;
      } catch {}
    }

    if (!userId && cleanUser) {
      userId = findIgProfileIdFromSsr(cleanUser);
    }

    if (!userId && cleanUser) {
      userId = await resolveIgUserIdBySearch(cleanUser);
    }

    if (!userId && key && !cached?.items?.length) {
      // The tray may have finished loading while search was in flight.
      cached = igCache.storiesByUser.get(key) || cached;
      userId = igCache.usersByName.get(key)?.userId || cached?.userId || '';
      if (!userId && !cached?.items?.length) {
        userId = await recoverProfileId(key, epoch, overlay);
      }
    }

    // Fetch slides using the existing query and cache rules.
    const hasFreshCache = Boolean(
      cached &&
      cached.items &&
      cached.items.length > 0 &&
      (!userId || !cached.userId || cached.userId === userId) &&
      (Date.now() - (cached.itemsFetchedAt || 0) < STORY_TTL_MS)
    );

    if (!hasFreshCache && userId) {
      try {
        await fetchIgStoryViaGraphQL(userId);
        const byId = igCache.storiesById.get(userId);
        if (byId && (!key || !byId.username || byId.username.toLowerCase() === key)) {
          cached = byId;
        } else {
          cached = igCache.storiesByUser.get(key) || byId || null;
        }
      } catch {}
    }

    // Guard against mismatched user cache
    if (cached && key && cached.username && cached.username.toLowerCase() !== key) {
      cached = null;
    }

    const uFinal = key ? igCache.usersByName.get(key) : null;
    const cards = (cached && cached.items) || [];
    return {
      bucketId: key || userId,
      aliases: [key, userId].filter(Boolean),
      ownerName: (cached && (cached.fullName || cached.username)) || (uFinal && (uFinal.fullName || uFinal.username)) || cleanUser || 'Instagram Story',
      ownerAvatar: (cached && cached.avatarUrl) || (uFinal && uFinal.avatarUrl) || '',
      isSeen: false,
      isCloseFriends: Boolean(cached && cached.isCloseFriends),
      totalCachedCards: cards.length,
      cards
    };
  }

  async function peekIgDm(threadId, fallbackTitle) {
    // 1. If Instagram Web is running LightSpeed ReStore on /direct/ and we have a numeric threadId, try it first
    if (threadId && findReStore()) {
      try {
        const rsData = await peekThread(threadId, 30);
        if (rsData && rsData.messages && rsData.messages.length > 0) {
          return rsData;
        }
      } catch {}
    }

    const lookupInCache = () => {
      if (threadId && igCache.dmThreads.has(String(threadId))) {
        return igCache.dmThreads.get(String(threadId));
      }
      if (fallbackTitle) {
        const norm = String(fallbackTitle).trim().toLowerCase();
        const exactId = igCache.dmByTitle.get(norm);
        if (exactId && igCache.dmThreads.has(exactId)) return igCache.dmThreads.get(exactId);
        // Partial match fallback
        for (const [k, tid] of igCache.dmByTitle.entries()) {
          if (k && (k === norm || k.includes(norm) || norm.includes(k))) {
            if (igCache.dmThreads.has(tid)) return igCache.dmThreads.get(tid);
          }
        }
      }
      return null;
    };

    let found = lookupInCache();

    // 2. If not cached yet, fetch read-only inbox list (same call IG makes to show inbox, never marks seen!)
    if (!found) {
      try {
        const inboxJson = await igReadJson('/api/v1/direct_v2/inbox/?visual_message_return_type=unseen&thread_message_limit=20&limit=30');
        const vid = (inboxJson && inboxJson.viewer && String(inboxJson.viewer.pk || inboxJson.viewer.id || '')) || '';
        const threads = (inboxJson && inboxJson.inbox && Array.isArray(inboxJson.inbox.threads)) ? inboxJson.inbox.threads : [];
        for (const th of threads) ingestIgDmThread(th, vid);
        found = lookupInCache();
      } catch {}
    }

    if (found) return found;

    return {
      thread: {
        threadId: String(threadId || ''),
        resolvedThreadKey: String(threadId || ''),
        aliases: threadId ? [String(threadId)] : [],
        name: fallbackTitle || 'Instagram Chat',
        avatarUrl: '',
        snippet: '',
        lastReadWatermarkMs: 0,
        unreadCount: 0,
        isGroup: false,
        isDisappearing: false
      },
      viewerId: igCache.viewerId || getIgCookie('ds_user_id') || '',
      totalCached: 0,
      messages: []
    };
  }

  // ---------- Self-Diagnostics & Meta-Update Health Check ----------

  function detectSite() {
    const h = location.hostname;
    if (h.includes('instagram.com')) return 'instagram';
    if (h.includes('messenger.com') || location.pathname.startsWith('/messages')) return 'messenger';
    return 'facebook';
  }

  function runHealthCheck() {
    const site = detectSite();
    const checks = [];
    const push = (id, label, ok, critical = true, note = '') => {
      checks.push({ id, label, ok: Boolean(ok), critical, note });
    };

    if (site === 'messenger') {
      const rs = findReStore();
      const hasTables = Boolean(
        rs && rs.tables && rs.tables.messages && rs.tables.threads &&
        rs.tables.contacts && rs.tables.pending_tasks && rs.tables.e2ee_tasks
      );
      const i64 = safeRequire('I64');
      const unvault = safeRequire('MWUnvaultedText');
      const maw = safeRequire('MAWBridge');

      push('ws', 'WebSocket Guard', state.hooks.ws, true);
      push('http', 'Fetch / XHR Guards', state.hooks.fetch && state.hooks.xhr, true);
      push('restore', 'ReStore DB & Task Tables', hasTables && state.hooks.reStore, true, hasTables ? '' : 'ReStore or task tables not found');
      push('i64', 'I64 Key Codec', Boolean(i64 && typeof i64.of_string === 'function'), true);
      push('unvault', 'MWUnvaultedText Decoder', Boolean(unvault && typeof unvault.getMWUnvaultedText === 'function'), false, 'Text may appear encoded if missing');
      push('maw', 'MAWBridge E2EE Guard', Boolean(state.bridgeHooked || (maw && typeof maw.getBridge === 'function')), false, 'E2EE bridge not attached yet');
    } else if (site === 'facebook') {
      const relayOk = Boolean(getRelaySource());
      const contentQ = safeRequire('StoriesSuspenseContentPaneRootWithEntryPointQuery.graphql');
      const dtsg = safeRequire('DTSGInitialData');

      push('http', 'Fetch / XHR / Beacon Guards', state.hooks.fetch && state.hooks.xhr && state.hooks.beacon, true);
      push('relay', 'RelayFBEnvironment Store', relayOk, true, relayOk ? '' : 'Relay store not ready');
      push('fb_story_q', 'FB Story Content Query', Boolean(contentQ && contentQ.params && contentQ.params.id), false, 'Full-HD Story preview query changed');
      push('dtsg', 'Session Auth Token (DTSG)', Boolean(dtsg && dtsg.token), false);
    } else {
      const onDirect = location.pathname.startsWith('/direct');
      const igStoryQ = safeRequire('PolarisStoriesV3ReelPageStandaloneQuery.graphql');
      const dtsg = safeRequire('DTSGInitialData');

      push('http', 'Fetch / XHR / Beacon Guards', state.hooks.fetch && state.hooks.xhr && state.hooks.beacon, true);
      push('ws', 'WebSocket DM Guard', state.hooks.ws, true);
      push('dtsg', 'Session Auth Token (DTSG)', Boolean(dtsg && dtsg.token), false);
      if (!onDirect) {
        push('ig_story_q', 'IG Polaris Story Query', Boolean(igStoryQ && igStoryQ.params && igStoryQ.params.id), false, 'Full-HD IG Story preview query not loaded on this route');
      }
    }

    const warnings = Array.from(state.warnings.values());
    const failedCritical = checks.filter(c => c.critical && !c.ok);
    const failedMinor = checks.filter(c => !c.critical && !c.ok);

    let overall = 'ok';
    if (failedCritical.length > 0) overall = 'error';
    else if (failedMinor.length > 0 || warnings.length > 0) overall = 'warn';

    return {
      site,
      overall,
      stealthSafe: failedCritical.length === 0,
      checks,
      warnings
    };
  }

  // ---------- Bridge Messages from Isolated Content Script ----------

  window.addEventListener('message', async (ev) => {
    if (ev.source !== window || ev.origin !== location.origin || !ev.data || ev.data.ns !== NS || ev.data.dir !== 'UI_TO_MAIN') {
      return;
    }

    const { type, reqId } = ev.data;
    const epoch = refreshScope();
    function reply(payload) {
      if (epoch === refreshScope()) postToUI('PEEK_RESULT', { reqId, ...payload });
    }

    if (type === 'PEEK_THREAD') {
      try {
        const data = await peekThread(ev.data.threadId, ev.data.limit || 30);
        reply({ ok: true, data });
      } catch (err) {
        reply({ ok: false, error: err && err.message ? err.message : String(err) });
      }
      return;
    }

    if (type === 'PEEK_IG_DM') {
      try {
        const data = await peekIgDm(ev.data.threadId, ev.data.fallbackTitle || '');
        reply({ ok: true, data });
      } catch (err) {
        reply({ ok: false, error: err && err.message ? err.message : String(err) });
      }
      return;
    }

    if (type === 'PEEK_STORY') {
      try {
        const data = await peekStory(ev.data.bucketId, ev.data.cardId);
        reply({ ok: true, data });
      } catch (err) {
        reply({ ok: false, error: err && err.message ? err.message : String(err) });
      }
      return;
    }

    if (type === 'PEEK_IG_STORY') {
      try {
        const data = await peekIgStory(ev.data.username, ev.data.userId || '');
        reply({ ok: true, data });
      } catch (err) {
        reply({ ok: false, error: err && err.message ? err.message : String(err) });
      }
      return;
    }

    if (type === 'PEEK_IG_HIGHLIGHT') {
      try {
        const data = await peekIgHighlight(
          ev.data.highlightId || '',
          ev.data.username || '',
          ev.data.title || '',
          ev.data.coverUrl || '',
          typeof ev.data.highlightIndex === 'number' ? ev.data.highlightIndex : -1
        );
        reply({ ok: true, data });
      } catch (err) {
        reply({ ok: false, error: err && err.message ? err.message : String(err) });
      }
      return;
    }

    if (type === 'ARM_THREAD_STEALTH') {
      const id = String(ev.data.threadId || '');
      if (id) {
        const aliases = new Set([id, ...(ev.data.aliases || []).map(String)]);
        state.stealthThreads.set(id, aliases);
        findReStore(); // ensure ReStore + MAWBridge guards are installed before navigation!
      }
      postToUI('STEALTH_UPDATE', { reqId, ...getStealthSnapshot() });
      return;
    }

    if (type === 'DISARM_THREAD_STEALTH') {
      const id = String(ev.data.threadId || '');
      if (id) {
        state.stealthThreads.delete(id);
        for (const [k, aliases] of state.stealthThreads.entries()) {
          if (aliases.has(id)) state.stealthThreads.delete(k);
        }
      }
      postToUI('STEALTH_UPDATE', { reqId, ...getStealthSnapshot() });
      return;
    }

    if (type === 'ARM_STORY_STEALTH') {
      const bid = String(ev.data.bucketId || '');
      if (bid) {
        state.stealthStoryBuckets.add(bid);
        state.stealthStoryBuckets.add(bid.toLowerCase());
      }
      for (const a of (ev.data.aliases || [])) {
        if (a) {
          state.stealthStoryBuckets.add(String(a));
          state.stealthStoryBuckets.add(String(a).toLowerCase());
        }
      }
      postToUI('STEALTH_UPDATE', { reqId, ...getStealthSnapshot() });
      return;
    }

    if (type === 'DISARM_STORY_STEALTH') {
      const bid = String(ev.data.bucketId || '');
      if (bid) {
        state.stealthStoryBuckets.delete(bid);
        state.stealthStoryBuckets.delete(bid.toLowerCase());
      }
      for (const a of (ev.data.aliases || [])) {
        if (a) {
          state.stealthStoryBuckets.delete(String(a));
          state.stealthStoryBuckets.delete(String(a).toLowerCase());
        }
      }
      postToUI('STEALTH_UPDATE', { reqId, ...getStealthSnapshot() });
      return;
    }

    if (type === 'SET_CONFIG') {
      if (typeof ev.data.globalStealth === 'boolean') {
        state.globalStealth = ev.data.globalStealth;
        if (state.globalStealth) findReStore();
      }
      if (typeof ev.data.globalStoryStealth === 'boolean') {
        state.globalStoryStealth = ev.data.globalStoryStealth;
      }
      if (typeof ev.data.blockTyping === 'boolean') {
        state.blockTyping = ev.data.blockTyping;
      }
      postToUI('STEALTH_UPDATE', { reqId, ...getStealthSnapshot() });
      return;
    }

    if (type === 'GET_STEALTH_STATUS') {
      postToUI('STEALTH_UPDATE', { reqId, ...getStealthSnapshot() });
      return;
    }

    if (type === 'GET_HEALTH_CHECK') {
      postToUI('HEALTH_UPDATE', { reqId, health: runHealthCheck() });
      return;
    }
  });

  // Watch URL changes (Messenger is an SPA) so the UI knows when you enter/leave a stealth thread
  let lastPath = location.pathname;
  const notifyRoute = () => {
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      postToUI('STEALTH_UPDATE', getStealthSnapshot());
    }
  };
  for (const fnName of ['pushState', 'replaceState']) {
    const orig = history[fnName];
    if (typeof orig === 'function') {
      history[fnName] = function patchedHistory(...args) {
        const res = orig.apply(this, args);
        setTimeout(notifyRoute, 0);
        return res;
      };
    }
  }
  window.addEventListener('popstate', notifyRoute);

  // Periodically attach ReStore / MAWBridge guards once Messenger finishes hydrating
  let attachTries = 0;
  const attachTimer = setInterval(() => {
    attachTries += 1;
    if (findReStore() || attachTries > 40) {
      clearInterval(attachTimer);
    }
  }, 500);
})();
