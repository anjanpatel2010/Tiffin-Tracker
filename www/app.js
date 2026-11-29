/**
 * October Tiffin Expense Tracker - Core Application Logic
 * Mobile-First, Real-Time Cloud Sync, Configurable Pricing & Audit Log
 */

(function () {
  'use strict';

  // --- Application Version & Automatic Cache Sentinel ---
  const APP_VERSION = '6.0.1';

  // --- Firebase Crashlytics Runtime Error Tracker ---
  window.addEventListener('error', (event) => {
    if (window.FirebaseBridge && typeof window.FirebaseBridge.recordException === 'function') {
      const location = `${event.filename || 'app.js'}:${event.lineno || 0}:${event.colno || 0}`;
      window.FirebaseBridge.recordException(`${event.message || 'Error'} at ${location}`);
    }
  });

  window.addEventListener('unhandledrejection', (event) => {
    if (window.FirebaseBridge && typeof window.FirebaseBridge.recordException === 'function') {
      const reason = event.reason ? (event.reason.stack || event.reason.message || String(event.reason)) : 'Unhandled rejection';
      window.FirebaseBridge.recordException('UnhandledRejection: ' + reason);
    }
  });

  function checkAndMigrateAppVersion() {
    try {
      const storedVersion = localStorage.getItem('tiffin_app_version');
      if (storedVersion !== APP_VERSION) {
        console.log(`[VersionSentinel] Upgrading app from ${storedVersion || 'legacy'} to v${APP_VERSION}`);

        // 1. Purge CacheStorage caches from previous versions
        if ('caches' in window) {
          caches.keys().then((keys) => {
            return Promise.all(
              keys.map((k) => {
                if (k !== `tiffin-tracker-v${APP_VERSION}`) {
                  console.log('[VersionSentinel] Purging old cache:', k);
                  return caches.delete(k);
                }
              })
            );
          }).catch(() => {});
        }

        // 2. Update service worker registrations
        if ('serviceWorker' in navigator) {
          navigator.serviceWorker.getRegistrations().then((registrations) => {
            for (const reg of registrations) {
              reg.update().catch(() => {});
            }
          }).catch(() => {});
        }

        // 3. Mark new version in storage
        localStorage.setItem('tiffin_app_version', APP_VERSION);

        // 4. PRESERVE USER IDENTITY & ROOM STATE:
        const existingSession = localStorage.getItem('tiffin_user_session');
        if (existingSession) {
          try {
            const parsed = JSON.parse(existingSession);
            if (parsed && parsed.name && parsed.roomCode) {
              setTimeout(() => {
                if (typeof showToast === 'function') {
                  showToast(`Updated to v${APP_VERSION}! You're all set.`);
                }
              }, 1200);
            }
          } catch (e) {}
        }
      }
    } catch (e) {
      console.warn('[VersionSentinel] Migration warning:', e);
    }
  }

  // Execute version sentinel immediately
  checkAndMigrateAppVersion();

  // --- Month & Calendar Constants ---
  const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  const MONTH_SHORTS = [
    'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
    'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'
  ];
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  function getDaysInMonth(year, month) {
    return new Date(year, month, 0).getDate();
  }

  const now = new Date();
  const storedYear = parseInt(localStorage.getItem('tiffin_last_viewed_year'), 10);
  const storedMonth = parseInt(localStorage.getItem('tiffin_last_viewed_month'), 10);

  let currentYear = (!isNaN(storedYear) && storedYear >= 2024 && storedYear <= 2035) ? storedYear : now.getFullYear();
  let currentMonth = (!isNaN(storedMonth) && storedMonth >= 1 && storedMonth <= 12) ? storedMonth : (now.getMonth() + 1);

  // Application State declaration (initialized to null to prevent TDZ reference errors)
  let appState = null;

  function getFirstName(fullName) {
    if (!fullName) return '';
    const trimmed = String(fullName).trim();
    return trimmed.split(/\s+/)[0] || trimmed;
  }

  function getDynamicTodayForMonth(year, month) {
    if (now.getFullYear() === year && (now.getMonth() + 1) === month) {
      return Math.min(Math.max(now.getDate(), 1), getDaysInMonth(year, month));
    }
    return 1;
  }

  // --- Configuration & Constants ---
  const CONFIG = {
    year: currentYear,
    month: currentMonth,
    daysInMonth: getDaysInMonth(currentYear, currentMonth),
    todayDay: getDynamicTodayForMonth(currentYear, currentMonth),
    adminPassword: '',
    defaultRoom: '',
    defaultRates: {
      half: 80,
      full: 110,
      special: 90,
      amulPacket: 35
    },
    defaultProvider: {
      name: 'Sandhya Tiwari',
      upi: 'sandhyatiwari0205@oksbi',
      phone: ''
    }
  };

  let ROOMMATES = [];

  function getActiveRoomCode() {
    try {
      if (typeof RoomManager !== 'undefined' && RoomManager?.activeRoom?.code) {
        return RoomManager.activeRoom.code;
      }
      if (typeof RoomManager !== 'undefined' && RoomManager?.session?.roomCode) {
        return RoomManager.session.roomCode;
      }
    } catch (e) {}
    try {
      if (typeof SyncEngine !== 'undefined' && SyncEngine?.roomCode) {
        return SyncEngine.roomCode;
      }
    } catch (e) {}
    try {
      const rawSession = localStorage.getItem('tiffin_user_session');
      if (rawSession) {
        const parsed = JSON.parse(rawSession);
        if (parsed && parsed.roomCode) return parsed.roomCode;
      }
    } catch (e) {}
    try {
      const storedSync = localStorage.getItem('tiffin_sync_room');
      if (storedSync) return storedSync;
    } catch (e) {}
    return CONFIG.defaultRoom;
  }

  function getStorageKey(year, month) {
    const roomCode = getActiveRoomCode().toString().trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    return `tiffin_tracker_ledger_${roomCode}_${year}_${month}`;
  }

  // Generate blank month dataset for active roommates
  function getDefaultDataForMonth(year, month) {
    const daysInM = getDaysInMonth(year, month);
    const monthName = MONTH_NAMES[month - 1];
    const monthShort = MONTH_SHORTS[month - 1].slice(0, 3);
    const days = {};

    for (let d = 1; d <= daysInM; d++) {
      const dateObj = new Date(year, month - 1, d);
      const dayOfWeek = DAY_NAMES[dateObj.getDay()];
      const mealsObj = {};
      const amulObj = {};

      ROOMMATES.forEach(r => {
        mealsObj[r.id] = { lunch: '', dinner: '' };
        amulObj[r.id] = 0;
      });

      days[d] = {
        day: d,
        dayOfWeek: dayOfWeek,
        dateFormatted: `${dayOfWeek}, Day ${d}`,
        dateShort: `Day ${d}`,
        sabzi: '',
        sabziUpdatedAt: 0,
        meals: mealsObj,
        mealTimestamps: {},
        amul: amulObj,
        amulTimestamps: {}
      };
    }

    const rates = (appState && appState.rates) ? { ...appState.rates } : { ...CONFIG.defaultRates };
    const provider = (appState && appState.provider) ? { ...appState.provider } : { ...CONFIG.defaultProvider };

    return {
      version: 4,
      year: year,
      month: month,
      lastModified: new Date().toISOString(),
      rates: rates,
      provider: provider,
      days: days,
      amulMembers: ROOMMATES.map(r => r.id),
      auditLog: []
    };
  }

  function loadStateForMonth(year, month) {
    // 1. Try URL hash state for initial import
    if (year === 2026 && month === 10 && window.location.hash && window.location.hash.startsWith('#data=')) {
      try {
        const encoded = window.location.hash.slice(6);
        const jsonStr = decodeURIComponent(atob(encoded));
        const parsed = JSON.parse(jsonStr);
        if (parsed && parsed.days) {
          
          if (!parsed.amulMembers || !Array.isArray(parsed.amulMembers)) parsed.amulMembers = (ROOMMATES.length > 0 ? ROOMMATES.map(r => r.id) : []);
          saveStateForMonth(year, month, parsed);
          return parsed;
        }
      } catch (err) {
        console.warn('Could not parse shared state from URL hash', err);
      }
    }

    // 2. Try localStorage
    try {
      const key = getStorageKey(year, month);
      const stored = localStorage.getItem(key);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && parsed.days) {
          parsed.rates = { ...CONFIG.defaultRates, ...(parsed.rates || {}) };
          parsed.provider = { ...CONFIG.defaultProvider, ...(parsed.provider || {}) };
          if (!parsed.auditLog) parsed.auditLog = [];
          
          if (!parsed.amulMembers || !Array.isArray(parsed.amulMembers)) parsed.amulMembers = (ROOMMATES.length > 0 ? ROOMMATES.map(r => r.id) : []);

          // Ensure timestamps dictionaries exist on every day
          const daysInM = getDaysInMonth(year, month);
          for (let d = 1; d <= daysInM; d++) {
            if (parsed.days[d]) {
              if (!parsed.days[d].mealTimestamps) parsed.days[d].mealTimestamps = {};
              if (!parsed.days[d].amulTimestamps) parsed.days[d].amulTimestamps = {};
              if (typeof parsed.days[d].sabziUpdatedAt !== 'number') parsed.days[d].sabziUpdatedAt = 0;
            }
          }

          return parsed;
        }
      }
    } catch (e) {
      console.warn('localStorage error', e);
    }

    // 3. Fallback to default month generator
    return getDefaultDataForMonth(year, month);
  }

  function saveStateForMonth(year, month, stateObj) {
    stateObj.lastModified = new Date().toISOString();
    stateObj.year = year;
    stateObj.month = month;
    try {
      const key = getStorageKey(year, month);
      localStorage.setItem(key, JSON.stringify(stateObj));
    } catch (e) {
      console.warn('Storage quota exceeded', e);
    }
  }

  function saveStateToStorage(stateObj) {
    saveStateForMonth(currentYear, currentMonth, stateObj);
  }

  function loadState() {
    return loadStateForMonth(currentYear, currentMonth);
  }

  // Application State
  appState = loadState();
  let selectedDay = CONFIG.todayDay;
  let selectedUpiRoommate = ROOMMATES[0] ? ROOMMATES[0].id : '';
  let customUpiAmount = null;
  let pendingPasswordCallback = null;
  let activeSheetFilter = 'all'; // 'all' or roommate ID

  function logActivity(author, action, details) {
    if (!appState.auditLog) appState.auditLog = [];
    const entry = {
      id: 'log_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
      timestamp: Date.now(),
      timeFormatted: formatLogTime(Date.now()),
      author: author || SyncEngine.identity || 'Anjan',
      action: action,
      details: details
    };
    appState.auditLog.unshift(entry);
    if (appState.auditLog.length > 250) appState.auditLog.pop();
  }

  function formatLogTime(ts) {
    const d = new Date(ts);
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  function persistAndBroadcast(actionPayload) {
    saveStateToStorage(appState);
    renderAll();

    // 1. Firebase Cloud Realtime Engine (Primary)
    // Note: Membership changes are committed atomically by RoomManager/FirebaseSync directly.
    // persistAndBroadcast only syncs ledger state (meals, sabzi, rates, provider, amul).
    if (typeof FirebaseSync !== 'undefined' && FirebaseSync.isAvailable) {
      const roomKey = (actionPayload?.roomCode || getActiveRoomCode() || '').toString().toUpperCase();
      if (roomKey && actionPayload) {
        const isMembershipEvent = [
          'member_added', 'member_removed', 'member_joined',
          'member_left', 'member_kicked', 'admin_promoted', 'room_roster_changed'
        ].includes(actionPayload.type);

        if (!isMembershipEvent) {
          if (actionPayload.type === 'room_meta_sync') {
            if (actionPayload.state) FirebaseSync.saveLedgerState(roomKey, actionPayload.state);
          } else {
            FirebaseSync.saveLedgerState(roomKey, appState);
          }
        }
      }
    }

    // 2. Relay broadcast
    if (actionPayload && typeof SyncEngine !== 'undefined' && SyncEngine.broadcast) {
      SyncEngine.broadcast(actionPayload);
    }
  }

  function switchMonth(targetYear, targetMonth) {
    if (targetYear === currentYear && targetMonth === currentMonth) return;
    saveStateToStorage(appState);

    currentYear = targetYear;
    currentMonth = targetMonth;
    localStorage.setItem('tiffin_last_viewed_year', currentYear.toString());
    localStorage.setItem('tiffin_last_viewed_month', currentMonth.toString());

    CONFIG.year = currentYear;
    CONFIG.month = currentMonth;
    CONFIG.daysInMonth = getDaysInMonth(currentYear, currentMonth);
    CONFIG.todayDay = getDynamicTodayForMonth(currentYear, currentMonth);

    appState = loadStateForMonth(currentYear, currentMonth);
    selectedDay = CONFIG.todayDay;

    updateMonthUI();
    populateDateSelectors();
    renderAll();
    showToast(`📅 Switched to ${MONTH_NAMES[currentMonth - 1]} ${currentYear}`);
  }

  function updateMonthUI() {
    const monthShortStr = `${MONTH_SHORTS[currentMonth - 1]} ${currentYear}`;
    const monthFullStr = `${MONTH_NAMES[currentMonth - 1]} ${currentYear}`;

    const monthText = document.getElementById('headerMonthText');
    const dateStripMonthName = document.getElementById('dateStripMonthName');
    const sheetMonthText = document.getElementById('sheetMonthText');
    const sheetTitle = document.getElementById('sheetMatrixTitle');
    const sheetDaysSub = document.getElementById('sheetDaysSubLabel');
    const amulTitle = document.getElementById('amulSectionTitle');
    const splitRatesSub = document.getElementById('splitRatesSubtitle');

    if (monthText) monthText.textContent = monthShortStr;
    if (dateStripMonthName) dateStripMonthName.textContent = monthShortStr;
    if (sheetMonthText) sheetMonthText.textContent = monthShortStr;
    if (sheetTitle) sheetTitle.textContent = 'Master Matrix';
    if (sheetDaysSub) sheetDaysSub.textContent = `${CONFIG.daysInMonth} Days`;
    if (amulTitle) amulTitle.textContent = 'Amul Milk Tracker';
    if (splitRatesSub) splitRatesSub.textContent = `${monthFullStr} • Live Rates`;
  }

  function populateDateSelectors() {
    const daySelect = document.getElementById('daySelectInput');

    const fillSelect = (sel) => {
      if (!sel) return;
      sel.innerHTML = '';
      for (let d = 1; d <= CONFIG.daysInMonth; d++) {
        const opt = document.createElement('option');
        opt.value = d;
        const dateObj = new Date(currentYear, currentMonth - 1, d);
        const dayName = DAY_NAMES[dateObj.getDay()].slice(0, 3);
        opt.textContent = `Day ${d} (${dayName})`;
        sel.appendChild(opt);
      }
      sel.value = selectedDay;
    };

    fillSelect(daySelect);
  }

  // ==========================================================================
  // NATIVE ANDROID NOTIFICATION SYSTEM (Status Bar & Firebase Cloud Messaging)
  // ==========================================================================
  const NotificationManager = {
    isSupported() {
      return true;
    },

    getPermission() {
      if (window.NativeBridge && window.NativeBridge.isNative) {
        return localStorage.getItem('tiffin_native_notif_granted') === 'true' ? 'granted' : 'default';
      }
      return ('Notification' in window) ? Notification.permission : 'granted';
    },

    updateUI() {
      const settingsBtn = document.getElementById('settingsNotificationBtn');
      const perm = this.getPermission();
      if (settingsBtn) {
        settingsBtn.textContent = perm === 'granted' ? '✓ Phone Alerts Active (Tap to Test)' : 'Enable Phone Notification Bar Alerts';
      }
    },

    async requestPermission(showFeedback = true) {
      if (window.NativeBridge) {
        try {
          const granted = await window.NativeBridge.requestNotificationPermission();
          if (granted) {
            localStorage.setItem('tiffin_native_notif_granted', 'true');
            this.updateUI();
            if (showFeedback) showToast('🔔 Phone alerts enabled! Sending test notification...');
            await this.send('Alerts Active', {
              body: 'You will receive phone alerts for mess expenses and updates.',
              tag: 'tiffin-welcome',
              localNotify: true
            });
            return true;
          } else {
            if (showFeedback) showToast('Notification permission was dismissed.');
            return false;
          }
        } catch (e) {
          console.warn('[NativeBridge] requestPermission error:', e);
        }
      }

      if ('Notification' in window) {
        try {
          const res = await Notification.requestPermission();
          this.updateUI();
          return res === 'granted';
        } catch (e) {}
      }
      return false;
    },

    async send(title, options = {}) {
      // 1. Broadcast FCM push to all other flatmates in this room via secure Firebase queue
      if (!options.localOnly && options.broadcast !== false && window.FirebaseSync && typeof window.FirebaseSync.sendRoomNotification === 'function') {
        const curRoom = options.roomCode || RoomManager.activeRoom?.code || (typeof SyncEngine !== 'undefined' ? SyncEngine.roomCode : '');
        window.FirebaseSync.sendRoomNotification({
          roomCode: curRoom,
          title: title,
          body: options.body || '',
          tag: options.tag || 'tiffin-alert',
          data: options.data || {}
        });
      }

      // 2. Local status bar alert only if explicitly requested for self (e.g. test or reminder)
      if (options.localNotify || options.localOnly) {
        if (window.NativeBridge && window.NativeBridge.isNative) {
          await window.NativeBridge.sendNotification(title, options.body || '', options.tag || 'tiffin-alert');
        } else if ('Notification' in window && Notification.permission === 'granted') {
          try {
            new Notification(title, {
              body: options.body || '',
              icon: './icon.png',
              tag: options.tag || 'tiffin-alert'
            });
          } catch (e) {}
        }
      }
    }
  };

  // Pleasant Web Audio alert chime for join requests & alerts
  function playJoinAlertChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;

      // First pleasant chime tone (E5: 659.25Hz)
      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(659.25, now);
      gain1.gain.setValueAtTime(0, now);
      gain1.gain.linearRampToValueAtTime(0.28, now + 0.04);
      gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc1.start(now);
      osc1.stop(now + 0.35);

      // Second tone (A5: 880Hz)
      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(880, now + 0.14);
      gain2.gain.setValueAtTime(0, now + 0.14);
      gain2.gain.linearRampToValueAtTime(0.32, now + 0.18);
      gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
      osc2.connect(gain2);
      gain2.connect(ctx.destination);
      osc2.start(now + 0.14);
      osc2.stop(now + 0.55);
    } catch (e) {
      // AudioContext could be blocked if no user interaction yet
    }
  }

  const shownJoinRequestIds = new Set();

  // Real-time floating in-app popup notification for Admin when flatmate knocks
  function showJoinRequestBanner(req) {
    if (!req || !req.id) return;
    if (shownJoinRequestIds.has(req.id)) return;
    shownJoinRequestIds.add(req.id);

    let banner = document.getElementById('joinRequestBanner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'joinRequestBanner';
      banner.className = 'join-request-banner';
      document.body.appendChild(banner);
    }

    const applicantName = req.name || 'New Member';
    const applicantPhone = req.phone ? `(${req.phone})` : '';

    banner.innerHTML = `
      <div class="join-banner-left">
        <span class="join-banner-icon">🔔</span>
        <div>
          <div class="join-banner-title"><strong>${escapeHtml(applicantName)}</strong> requested to join flat</div>
          <div class="join-banner-sub">${escapeHtml(applicantPhone)} • Room #${escapeHtml(req.roomCode || '')}</div>
        </div>
      </div>
      <div class="join-banner-actions">
        <button class="join-banner-admit-btn" id="bannerAdmitBtn">Approve (1-Tap)</button>
        <button class="join-banner-decline-btn" id="bannerDeclineBtn">Decline</button>
        <button class="join-banner-review-btn" id="bannerReviewBtn">Review</button>
        <button class="join-banner-close-btn" id="bannerCloseBtn" title="Dismiss">✕</button>
      </div>
    `;

    banner.classList.add('active');

    playJoinAlertChime();
    triggerHaptic();

    const admitBtn = banner.querySelector('#bannerAdmitBtn');
    if (admitBtn) {
      admitBtn.addEventListener('click', () => {
        triggerHaptic();
        banner.classList.remove('active');
        RoomManager.approveRequest(req.id);
      });
    }

    const declineBtn = banner.querySelector('#bannerDeclineBtn');
    if (declineBtn) {
      declineBtn.addEventListener('click', () => {
        triggerHaptic();
        banner.classList.remove('active');
        RoomManager.declineRequest(req.id);
      });
    }

    const reviewBtn = banner.querySelector('#bannerReviewBtn');
    if (reviewBtn) {
      reviewBtn.addEventListener('click', () => {
        triggerHaptic();
        banner.classList.remove('active');
        const settingsModal = document.getElementById('settingsModal');
        if (settingsModal) {
          settingsModal.classList.add('active');
          document.querySelectorAll('.sub-tab').forEach(t => {
            t.classList.toggle('active', t.getAttribute('data-subtab') === 'members');
          });
          document.querySelectorAll('.subtab-content').forEach(c => {
            c.classList.toggle('active', c.id === 'subtab-members');
          });
          RoomManager.renderSettingsMembersTab();
          const pendingSection = document.getElementById('pendingRequestsContainer');
          if (pendingSection) {
            pendingSection.scrollIntoView({ behavior: 'smooth' });
          }
        }
      });
    }

    const closeBtn = banner.querySelector('#bannerCloseBtn');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        banner.classList.remove('active');
      });
    }

    setTimeout(() => {
      if (banner && banner.parentNode) {
        banner.classList.remove('active');
      }
    }, 20000);
  }

  // ==========================================================================
  

  // Create lean, reliable sync snapshot (< 2KB) preventing NTFY attachment conversion
  function getCompactSyncState(state) {
    if (!state || !state.days) return null;
    const compactDays = {};
    const yr = state.year || currentYear;
    const mo = state.month || currentMonth;
    const daysInM = getDaysInMonth(yr, mo);

    for (let d = 1; d <= daysInM; d++) {
      const day = state.days[d];
      if (!day) continue;
      const hasSabzi = !!(day.sabzi || (day.sabziUpdatedAt && day.sabziUpdatedAt > 0));
      const hasMeals = day.meals && Object.values(day.meals).some(m => m && (m.lunch || m.dinner));
      const hasTimestamps = day.mealTimestamps && Object.keys(day.mealTimestamps).length > 0;
      const hasAmul = day.amul && Object.values(day.amul).some(v => v > 0);

      if (hasSabzi || hasMeals || hasTimestamps || hasAmul) {
        compactDays[d] = {
          sabzi: day.sabzi || '',
          sabziUpdatedAt: day.sabziUpdatedAt || 0,
          meals: day.meals || {},
          mealTimestamps: day.mealTimestamps || {},
          amul: day.amul || {},
          amulTimestamps: day.amulTimestamps || {}
        };
      }
    }

    return {
      version: state.version || 4,
      year: yr,
      month: mo,
      lastModified: state.lastModified || new Date().toISOString(),
      rates: state.rates || CONFIG.defaultRates,
      provider: state.provider || CONFIG.defaultProvider,
      days: compactDays
    };
  }
  window.getCompactSyncState = getCompactSyncState;

  // ==========================================================================
  // REAL-TIME MULTI-USER CLOUD SYNC ENGINE
  // ==========================================================================
  const SyncEngine = {
    roomCode: CONFIG.defaultRoom,
    identity: 'Anjan',
    eventSource: null,
    status: 'disconnected',
    processedMessageIds: new Set(),

    init() {
      // 1. Room code from URL parameter, hash or storage
      const urlParams = new URLSearchParams(window.location.search);
      const queryRoom = urlParams.get('room') || urlParams.get('join');
      const hashMatch = window.location.hash.match(/#room=([a-zA-Z0-9_-]+)/);
      const urlRoom = queryRoom || (hashMatch ? hashMatch[1] : null);

      if (urlRoom) {
        this.roomCode = urlRoom.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
        localStorage.setItem('tiffin_sync_room', this.roomCode);
      } else {
        const activeRoom = RoomManager.session?.roomCode || RoomManager.activeRoom?.code;
        if (activeRoom) {
          this.roomCode = activeRoom.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
        } else {
          this.roomCode = localStorage.getItem('tiffin_sync_room') || CONFIG.defaultRoom;
        }
      }

      // 2. Roommate Identity
      this.identity = localStorage.getItem('tiffin_my_identity') || RoomManager.session?.name || '';
      updateIdentityUI(this.identity);

      // 3. Connect EventSource (Firebase Firestore onSnapshot handles cloud real-time updates natively)
      this.connect();
    },

    setRoomCode(newRoom) {
      if (!newRoom) return;
      const clean = newRoom.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
      if (clean === this.roomCode) return;
      this.roomCode = clean;
      localStorage.setItem('tiffin_sync_room', this.roomCode);
      this.processedMessageIds.clear();

      if (this.eventSource) {
        try { this.eventSource.close(); } catch (e) {}
        this.eventSource = null;
      }

      this.connect();
      this.catchUp();
      if (typeof FirebaseSync !== 'undefined' && FirebaseSync.subscribeRoom) {
        FirebaseSync.subscribeRoom(this.roomCode);
      }
      showToast(`Switched to room #${this.roomCode}`);
    },

    setIdentity(name) {
      this.identity = name;
      localStorage.setItem('tiffin_my_identity', name);
      updateIdentityUI(name);
    },

    updateStatusUI(status, label) {
      this.status = status;
      const btn = document.getElementById('liveSyncStatusBtn');
      const lbl = document.getElementById('syncStatusLabel');
      const modalTitle = document.getElementById('modalSyncStatusTitle');
      const modalDesc = document.getElementById('modalSyncStatusDesc');
      const roomInput = document.getElementById('roomCodeInput');

      if (btn) {
        btn.className = `sync-status-btn ${status}`;
        btn.title = `Cloud Sync: ${status}. Room: #${this.roomCode}. Tap for settings.`;
      }
      if (lbl) {
        lbl.textContent = label || (status === 'connected' ? 'Connected' : status === 'syncing' ? 'Syncing...' : 'Offline');
      }
      const settingsSync = document.getElementById('settingsSyncStatusText');
      if (settingsSync) {
        settingsSync.textContent = status === 'connected' ? `Cloud Sync: Connected (#${this.roomCode})` : status === 'syncing' ? 'Cloud Sync: Syncing...' : 'Cloud Sync: Offline';
      }
      if (modalTitle) {
        modalTitle.textContent = status === 'connected' ? `Connected (#${this.roomCode})` : status === 'syncing' ? 'Syncing with flatmates...' : 'Connecting to Cloud Room...';
      }
      if (modalDesc) {
        modalDesc.textContent = status === 'connected'
          ? `Connected in real-time to room #${this.roomCode}. Changes made on any phone appear instantly on all devices.`
          : `Establishing real-time connection to room #${this.roomCode}...`;
      }
      if (roomInput && document.activeElement !== roomInput) {
        roomInput.value = this.roomCode;
      }
    },

    getTopic(code) {
      const clean = (code || this.roomCode || CONFIG.defaultRoom)
        .toString()
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '-');
      return `tiffin_room_${clean}`;
    },

    connect() {
      if (this.eventSource) {
        try { this.eventSource.close(); } catch (e) {}
      }

      this.updateStatusUI('syncing', 'Connecting...');
      const url = `https://ntfy.sh/${this.getTopic(this.roomCode)}/sse`;

      try {
        this.eventSource = new EventSource(url);

        this.eventSource.onopen = () => {
          this.updateStatusUI('connected', 'Connected');
        };

        this.eventSource.onmessage = async (event) => {
          try {
            const raw = JSON.parse(event.data);
            if (raw.event === 'message') {
              if (this.processedMessageIds.has(raw.id)) return;
              this.processedMessageIds.add(raw.id);
              await this.processRawEvent(raw, false);
            }
          } catch (e) {
            console.warn('Sync parse error', e);
          }
        };

        this.eventSource.onerror = () => {
          this.updateStatusUI('offline', 'Reconnecting');
        };
      } catch (err) {
        console.warn('EventSource failed', err);
        this.updateStatusUI('offline', 'Offline');
      }
    },

    async catchUp() {
      try {
        const res = await fetch(`https://ntfy.sh/${this.getTopic(this.roomCode)}/json?poll=1&since=12h`);
        if (!res.ok) return;
        const text = await res.text();
        const lines = text.trim().split('\n');
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const raw = JSON.parse(line);
            if (raw.event === 'message' && !this.processedMessageIds.has(raw.id)) {
              this.processedMessageIds.add(raw.id);
              await this.processRawEvent(raw, true);
            }
          } catch (e) {}
        }
      } catch (e) {
        console.warn('Catch-up failed', e);
      }
    },

    async processRawEvent(raw, isCatchUp = false) {
      let payload = raw.message;
      if (raw.attachment && raw.attachment.url && (payload?.startsWith('You received a file:') || !payload || payload.startsWith('attachment'))) {
        try {
          const fileRes = await fetch(raw.attachment.url);
          if (fileRes.ok) {
            payload = await fileRes.text();
          }
        } catch (e) {}
      }
      if (payload) {
        this.handlePayload(payload, isCatchUp);
      }
    },

    async broadcast(action) {
      action.author = this.identity;
      action.timestamp = action.timestamp || Date.now();
      action.sourceId = this.getClientId();
      action.year = action.year || currentYear;
      action.month = action.month || currentMonth;

      const targetRoom = (action.roomCode || this.roomCode || CONFIG.defaultRoom)
        .toString()
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '-');

      this.updateStatusUI('syncing', 'Syncing...');
      try {
        const toAscii = (s) => (s || '').toString().replace(/[^\x20-\x7E]/g, '').trim();
        const headers = { 'Content-Type': 'application/json' };
        if (action.type === 'join_request') {
          headers['Title'] = 'Flatmate Knocking!';
          headers['Priority'] = 'high';
          headers['Tags'] = 'bell,door';
        }

        try {
          await fetch(`https://ntfy.sh/${this.getTopic(targetRoom)}`, {
            method: 'POST',
            body: JSON.stringify(action),
            headers: headers
          });
        } catch (netErr) {
          console.warn('[SyncEngine] NTFY POST warning:', netErr);
        }

        setTimeout(() => {
          if (this.status === 'syncing') this.updateStatusUI('connected', 'Connected');
        }, 300);
      } catch (e) {
        console.warn('Broadcast failed', e);
        this.updateStatusUI('offline', 'Sync Error');
      }
    },

    async broadcastFullState(reason) {
      logActivity(this.identity, 'Broadcast Full Ledger', reason || 'Full cloud sync');
      const code = this.roomCode || RoomManager.activeRoom?.code || RoomManager.session?.roomCode;
      if (code && typeof FirebaseSync !== 'undefined') {
        FirebaseSync.saveLedgerState(code, appState);
        FirebaseSync.fetchRoomFromServer(code);
      }
      await this.broadcast({
        type: 'room_meta_sync',
        roomCode: this.roomCode,
        state: getCompactSyncState(appState)
      });
      showToast('Broadcasted complete ledger to all flatmates');
    },

    handlePayload(rawPayload, isCatchUp = false) {
      let action;
      try {
        action = typeof rawPayload === 'string' ? JSON.parse(rawPayload) : rawPayload;
      } catch (e) {
        return;
      }

      // During live streaming, ignore self-echo to avoid redundant notifications/chimes.
      // During catch-up, process own actions so the chronological state is preserved.
      if (action.sourceId && action.sourceId === this.getClientId() && !isCatchUp) {
        return;
      }

      // If action belongs to a different month, persist silently in background (only for month-scoped data)
      const isGlobalAction = action.type && (
        action.type.startsWith('room_') ||
        action.type.startsWith('member_') ||
        action.type.startsWith('join_') ||
        action.type.startsWith('push_')
      );
      if (!isGlobalAction && action.year && action.month && (action.year !== currentYear || action.month !== currentMonth)) {
        try {
          const otherState = loadStateForMonth(action.year, action.month);
          const msgTime = Number(action.timestamp || 0);
          if (action.type === 'meal_update' && otherState.days[action.day]) {
            if (!otherState.days[action.day].mealTimestamps) otherState.days[action.day].mealTimestamps = {};
            const key = `${action.person}_${action.slot}`;
            const existingTime = Number(otherState.days[action.day].mealTimestamps[key] || 0);
            if (!msgTime || !existingTime || msgTime >= existingTime) {
              otherState.days[action.day].meals[action.person][action.slot] = action.value;
              otherState.days[action.day].mealTimestamps[key] = msgTime || Date.now();
            }
          } else if (action.type === 'sabzi_update' && otherState.days[action.day]) {
            const existingTime = Number(otherState.days[action.day].sabziUpdatedAt || 0);
            if (!msgTime || !existingTime || msgTime >= existingTime) {
              otherState.days[action.day].sabzi = action.sabzi;
              otherState.days[action.day].sabziUpdatedAt = msgTime || Date.now();
            }
          } else if (action.type === 'amul_update' && otherState.days[action.day]) {
            if (!otherState.days[action.day].amul) otherState.days[action.day].amul = {};
            otherState.days[action.day].amul[action.person] = action.value;
          } else if (action.type === 'day_reset' && otherState.days[action.day]) {
            otherState.days[action.day].sabzi = '';
            ROOMMATES.forEach(r => {
              if (otherState.days[action.day].meals && otherState.days[action.day].meals[r.id]) {
                otherState.days[action.day].meals[r.id] = { lunch: '', dinner: '' };
              }
            });
          } else if (action.type === 'month_reset') {
            const cleanOther = getDefaultDataForMonth(action.year, action.month);
            cleanOther.rates = otherState.rates;
            cleanOther.provider = otherState.provider;
            cleanOther.amulMembers = otherState.amulMembers;
            saveStateForMonth(action.year, action.month, cleanOther);
            return;
          }
          saveStateForMonth(action.year, action.month, otherState);
        } catch (e) {}
        return;
      }

      let modified = false;

      if (action.type === 'meal_update') {
        const { day, person, slot, value, author, timestamp } = action;
        const msgTime = Number(timestamp || action.time || 0);

        if (appState.days && appState.days[day] && appState.days[day].meals && appState.days[day].meals[person]) {
          if (!appState.days[day].mealTimestamps) appState.days[day].mealTimestamps = {};
          const existingTime = Number(appState.days[day].mealTimestamps[`${person}_${slot}`] || 0);

          // Reject older stale updates
          if (msgTime && existingTime && msgTime < existingTime) {
            console.log(`[Sync] Stale meal_update ignored (${msgTime} < ${existingTime}) for ${person} ${slot}`);
            return;
          }

          const oldVal = appState.days[day].meals[person][slot];
          if (oldVal !== value) {
            appState.days[day].meals[person][slot] = value;
            appState.days[day].mealTimestamps[`${person}_${slot}`] = msgTime || Date.now();
            logActivity(author, 'Meal Update', `${capitalize(person)} ${slot}: ${oldVal || 'Off'} ➜ ${value || 'Off'} (Day ${day})`);
            modified = true;
            if (!isCatchUp && author !== SyncEngine.identity) {
              showToast(`${getFirstName(author)} updated ${getFirstName(person)}'s ${slot}`, 'info', 1800);
            }
          } else if (msgTime && msgTime > existingTime) {
            appState.days[day].mealTimestamps[`${person}_${slot}`] = msgTime;
            modified = true;
          }
        }
      } else if (action.type === 'sabzi_update') {
        const { day, sabzi, author, timestamp } = action;
        const msgTime = Number(timestamp || action.time || 0);
        if (appState.days && appState.days[day]) {
          const existingTime = Number(appState.days[day].sabziUpdatedAt || 0);
          if (msgTime && existingTime && msgTime < existingTime) {
            console.log(`[Sync] Stale sabzi ignored (${msgTime} < ${existingTime})`);
            return;
          }
          const cleanSabzi = (sabzi || '').trim();
          if (appState.days[day].sabzi !== cleanSabzi) {
            appState.days[day].sabzi = cleanSabzi;
            appState.days[day].sabziUpdatedAt = msgTime || Date.now();
            logActivity(author, 'Sabzi Update', cleanSabzi ? `Day ${day} dish set to "${cleanSabzi}"` : `Day ${day} dish cleared`);
            modified = true;
            if (!isCatchUp && author !== SyncEngine.identity) {
              if (cleanSabzi) {
                showToast(`${getFirstName(author)} set dish: "${cleanSabzi}"`, 'info', 1800);
              } else {
                showToast(`${getFirstName(author)} cleared dish for Day ${day}`, 'info', 1800);
              }
            }
          }
        }
      } else if (action.type === 'bulk_dinner_half') {
        const { day, author, timestamp } = action;
        const msgTime = Number(timestamp || Date.now());
        if (appState.days && appState.days[day]) {
          if (!appState.days[day].mealTimestamps) appState.days[day].mealTimestamps = {};
          ROOMMATES.forEach(r => {
            if (appState.days[day].meals && appState.days[day].meals[r.id]) {
              appState.days[day].meals[r.id].dinner = 'Half';
              appState.days[day].mealTimestamps[`${r.id}_dinner`] = msgTime;
            }
          });
          logActivity(author, 'Bulk Dinner Half', `Marked all roommates Dinner Half for Day ${day}`);
          modified = true;
          if (!isCatchUp && author !== SyncEngine.identity) {
            showToast(`${getFirstName(author)} marked dinner Half`, 'info', 1800);
          }
        }
      } else if (action.type === 'amul_update') {
        const { day, person, value, author, timestamp } = action;
        const msgTime = Number(timestamp || 0);
        if (appState.days && appState.days[day]) {
          if (!appState.days[day].amul) appState.days[day].amul = {};
          if (!appState.days[day].amulTimestamps) appState.days[day].amulTimestamps = {};
          const existingTime = Number(appState.days[day].amulTimestamps[person] || 0);
          if (msgTime && existingTime && msgTime < existingTime) {
            return;
          }
          if (appState.days[day].amul[person] !== value) {
            appState.days[day].amul[person] = value;
            appState.days[day].amulTimestamps[person] = msgTime || Date.now();
            logActivity(author, 'Milk Update', `${capitalize(person)} milk packets: ${value} (Day ${day})`);
            modified = true;
          }
        }
      } else if (
        action.type === 'member_joined' ||
        action.type === 'member_left' ||
        action.type === 'member_added' ||
        action.type === 'member_kicked' ||
        action.type === 'admin_promoted' ||
        action.type === 'room_roster_changed'
      ) {
        if (isCatchUp) return; // Never replay old 12h NTFY roster events; Firestore holds authoritative roster
        const targetRoom = (action.roomCode || '').toString().toUpperCase().trim();
        const myRoom = (RoomManager.activeRoom?.code || RoomManager.session?.roomCode || SyncEngine.roomCode || '').toString().toUpperCase().trim();
        if (targetRoom && myRoom && targetRoom !== myRoom) return;

        const syncCode = targetRoom || myRoom;
        if (syncCode && typeof FirebaseSync !== 'undefined' && FirebaseSync.fetchRoomFromServer) {
          // Pull authoritative atomic roster from Cloud Firestore instead of doing unreliable peer array unions
          FirebaseSync.fetchRoomFromServer(syncCode).catch(e => {
            console.warn('[SyncEngine] Roster refresh error:', e);
          });
        }
      } else if (action.type === 'request_room_sync') {
        const myRoomCode = RoomManager.activeRoom?.code || RoomManager.session?.roomCode;
        if (myRoomCode && myRoomCode.toUpperCase() === (action.roomCode || '').toUpperCase()) {
          if (RoomManager.session?.status === 'approved' && RoomManager.activeRoom) {
            SyncEngine.broadcast({
              type: 'room_meta_sync',
              roomCode: myRoomCode,
              state: getCompactSyncState(appState)
            });
          }
        }
      } else if (action.type === 'room_meta_sync') {
        if (isCatchUp) return; // Do not replay old 12h states during catch-up
        const myRoomCode = (RoomManager.activeRoom?.code || RoomManager.session?.roomCode || SyncEngine.roomCode || '').toString().toUpperCase().trim();
        const actionCode = (action.roomCode || '').toString().toUpperCase().trim();
        if (actionCode === myRoomCode || !myRoomCode || !actionCode) {
          if (action.roomData && (actionCode || myRoomCode) && typeof FirebaseSync !== 'undefined' && FirebaseSync.fetchRoomFromServer) {
            const incomingVer = Number(action.roomData.membershipVersion || 0);
            const currentVer = Number(RoomManager.activeRoom?.membershipVersion || 0);
            if (incomingVer > currentVer) {
              FirebaseSync.fetchRoomFromServer(actionCode || myRoomCode).catch(() => {});
            }
          }

          // Ensure meal slots exist in appState for all active roommates
          if (appState && appState.days) {
            for (let d = 1; d <= CONFIG.daysInMonth; d++) {
              if (appState.days[d]) {
                if (!appState.days[d].meals) appState.days[d].meals = {};
                ROOMMATES.forEach(r => {
                  if (!appState.days[d].meals[r.id]) {
                    appState.days[d].meals[r.id] = { lunch: '', dinner: '' };
                  }
                });
              }
            }
          }

          if (action.state && action.state.days) {
            const incomingDays = action.state.days;
            for (let d = 1; d <= CONFIG.daysInMonth; d++) {
              if (incomingDays[d] && appState.days[d]) {
                const incD = incomingDays[d];
                const locD = appState.days[d];

                // Merge sabzi with strict timestamp comparison (prevents ghost resurrection)
                const incSabziTime = Number(incD.sabziUpdatedAt || 0);
                const locSabziTime = Number(locD.sabziUpdatedAt || 0);
                if (incSabziTime > locSabziTime) {
                  locD.sabzi = (incD.sabzi || '').trim();
                  locD.sabziUpdatedAt = incSabziTime;
                }

                // Merge meals per person per slot with timestamps
                const incMeals = incD.meals || {};
                const incMealTimes = incD.mealTimestamps || {};
                if (!locD.mealTimestamps) locD.mealTimestamps = {};

                Object.keys(incMeals).forEach(pId => {
                  if (!locD.meals[pId]) {
                    locD.meals[pId] = { lunch: '', dinner: '' };
                  }
                  ['lunch', 'dinner'].forEach(slot => {
                    const key = `${pId}_${slot}`;
                    const incT = Number(incMealTimes[key] || 0);
                    const locT = Number(locD.mealTimestamps[key] || 0);

                    if (incT > 0 && locT > 0) {
                      if (incT >= locT) {
                        locD.meals[pId][slot] = incMeals[pId][slot] || '';
                        locD.mealTimestamps[key] = incT;
                      }
                    } else if (incT > 0 && locT === 0) {
                      locD.meals[pId][slot] = incMeals[pId][slot] || '';
                      locD.mealTimestamps[key] = incT;
                    } else if (locT === 0 && !locD.meals[pId][slot] && incMeals[pId][slot]) {
                      // Initial baseline copy if never edited locally
                      locD.meals[pId][slot] = incMeals[pId][slot];
                    }
                  });
                });

                // Merge Amul milk
                if (incD.amul) {
                  if (!locD.amul) locD.amul = {};
                  if (!locD.amulTimestamps) locD.amulTimestamps = {};
                  const incAmulTimes = incD.amulTimestamps || {};
                  Object.keys(incD.amul).forEach(pId => {
                    const incT = Number(incAmulTimes[pId] || 0);
                    const locT = Number(locD.amulTimestamps[pId] || 0);
                    if (incT >= locT) {
                      locD.amul[pId] = incD.amul[pId];
                      if (incT) locD.amulTimestamps[pId] = incT;
                    }
                  });
                }
              }
            }
            if (action.state.rates && RoomManager.isAdmin() === false) {
              appState.rates = { ...appState.rates, ...action.state.rates };
            }
          }
          saveStateToStorage(appState);
          renderAll();
        }
      } else if (action.type === 'push_sub_registered') {
        if (action.subscription && action.subscription.endpoint) {
          try {
            const subs = JSON.parse(localStorage.getItem('tiffin_room_push_subs') || '{}');
            subs[action.subscription.endpoint] = {
              subscription: action.subscription,
              endpoint: action.subscription.endpoint,
              memberId: action.memberId || 'member',
              memberName: action.memberName || 'Flatmate',
              updatedAt: Date.now()
            };
            localStorage.setItem('tiffin_room_push_subs', JSON.stringify(subs));
          } catch (e) {}
        }
      }

      if (modified) {
        saveStateToStorage(appState);
        renderAll();
      }
    },

    getClientId() {
      let id = sessionStorage.getItem('tiffin_client_id');
      if (!id) {
        id = 'client_' + Math.random().toString(36).substring(2, 9);
        sessionStorage.setItem('tiffin_client_id', id);
      }
      return id;
    }
  };

  // ==========================================================================
  // REAL-TIME FIREBASE CLOUD REALTIME ENGINE (Two-way Firestore synchronization)
  // ==========================================================================
  function handleCloudSyncUpdate(cloudData) {
    if (!cloudData) return;
    if (cloudData._roomDeleted) {
      if (RoomManager.session || RoomManager.activeRoom) {
        console.warn('[Sync] Active flat room was dissolved or deleted from cloud.');
        alert('This flat has been dissolved or removed. Returning to the main screen.');
        RoomManager.hardResetLocalSession();
        RoomManager.showGateModal('join');
        RoomManager.updateHeaderRoomUI();
        RoomManager.renderSettingsMembersTab();
        renderAll();
      }
      return;
    }
    if (!cloudData.roomData) return;

    const cloudRoom = { ...cloudData.roomData };
    const activeCode = (RoomManager.session?.roomCode || RoomManager.activeRoom?.code || SyncEngine.roomCode || localStorage.getItem('tiffin_sync_room') || '').toString().toUpperCase().trim();
    if (activeCode && String(cloudRoom.code || '').toUpperCase() !== activeCode) {
      return; // Snapshot is from another room
    }

    // Ignore out-of-order stale snapshots if we already hold a strictly newer membershipVersion
    const incomingVer = Number(cloudRoom.membershipVersion || 0);
    const localVer = Number(RoomManager.activeRoom?.membershipVersion || 0);
    if (incomingVer > 0 && localVer > 0 && incomingVer < localVer) {
      return;
    }

    const kickedList = Array.isArray(cloudRoom.kickedMembers) ? cloudRoom.kickedMembers : [];
    const leftList = Array.isArray(cloudRoom.leftMembers) ? cloudRoom.leftMembers : [];
    const rawMembers = Array.isArray(cloudRoom.members) ? cloudRoom.members : [];

    // Canonical clean roster strictly obeying server truth (never re-insert departed users)
    const sanitizedMembers = rawMembers.filter(m => {
      if (!m || (!m.name && !m.id)) return false;
      if (kickedList.some(km => RoomManager.findMatchingMember([m], km))) return false;
      const leftRec = leftList.find(lm => RoomManager.findMatchingMember([m], lm));
      if (leftRec) {
        const joinedTs = m.joinedAt ? new Date(m.joinedAt).getTime() : 0;
        if (Number(leftRec.leftAt || 0) >= joinedTs) return false;
      }
      return true;
    });

    // Enforce single authoritative admin role matching cloudRoom.adminId
    const authAdminId = cloudRoom.adminId || sanitizedMembers.find(m => m.role === 'admin')?.id || '';
    sanitizedMembers.forEach(m => {
      if (authAdminId) {
        m.role = (m.id === authAdminId) ? 'admin' : 'member';
      } else {
        m.role = (m.role === 'admin') ? 'admin' : 'member';
      }
    });

    const previousMembers = Array.isArray(RoomManager.activeRoom?.members) ? RoomManager.activeRoom.members : [];
    const newMembers = sanitizedMembers.filter(cm => !previousMembers.some(pm => pm.id === cm.id));
    const departedMembers = previousMembers.filter(pm => !sanitizedMembers.some(cm => cm.id === pm.id));

    if (RoomManager.session && RoomManager.session.roomCode) {
      const wasAdmin = Boolean(RoomManager.session.role === 'admin');
      const sessionCandidate = {
        id: RoomManager.session.memberId,
        name: RoomManager.session.name,
        phone: RoomManager.session.phone
      };

      const matchedMember = RoomManager.findMatchingMember(sanitizedMembers, sessionCandidate);

      if (!matchedMember) {
        // Current user is no longer in the authoritative cloud roster -> NEVER resurrect!
        const isKicked = kickedList.some(km => RoomManager.findMatchingMember([sessionCandidate], km));
        const isLeft = leftList.some(lm => RoomManager.findMatchingMember([sessionCandidate], lm));

        RoomManager.hardResetLocalSession();
        RoomManager.showGateModal('join');
        RoomManager.updateHeaderRoomUI();
        RoomManager.renderSettingsMembersTab();
        renderAll();

        if (isKicked) {
          alert(`You have been removed from flat #${cloudRoom.code} by the admin.`);
        } else if (isLeft) {
          showToast(`You have left flat #${cloudRoom.code}.`, 'info');
        } else {
          showToast(`Your membership in flat #${cloudRoom.code} has ended.`, 'info');
        }
        return;
      }

      // Sync session identity & authoritative role (handles admin promotion OR step-down seamlessly)
      RoomManager.session.role = matchedMember.role || 'member';
      RoomManager.session.memberId = matchedMember.id;
      RoomManager.session.name = matchedMember.name;
      if (matchedMember.phone && !RoomManager.session.phone) {
        RoomManager.session.phone = matchedMember.phone;
      }

      RoomManager.activeRoom = {
        ...cloudRoom,
        members: sanitizedMembers,
        leftMembers: leftList,
        kickedMembers: kickedList
      };
      RoomManager.saveActiveRoom();
      try {
        localStorage.setItem(`tiffin_room_${cloudRoom.code}`, JSON.stringify(RoomManager.activeRoom));
        localStorage.setItem('tiffin_session', JSON.stringify(RoomManager.session));
        localStorage.setItem('tiffin_user_session', JSON.stringify(RoomManager.session));
      } catch (e) {}
      ROOMMATES = RoomManager.activeRoom.members;

      if (cloudRoom.adminPin) {
        CONFIG.adminPassword = cloudRoom.adminPin;
      }

      if (appState && Array.isArray(appState.amulMembers)) {
        const activeIds = new Set(ROOMMATES.map(r => r.id));
        const goneIds = new Set([...leftList, ...kickedList].map(x => x.id).filter(Boolean));
        appState.amulMembers = appState.amulMembers.filter(id => activeIds.has(id) || !goneIds.has(id));
      }

      if (activeSheetFilter !== 'all' && !ROOMMATES.some(r => r.id === activeSheetFilter)) {
        activeSheetFilter = 'all';
      }

      const roommatesGrid = document.getElementById('roommatesLoggerGrid');
      if (roommatesGrid) delete roommatesGrid.dataset.lastSig;
      lastMasterSheetSignature = '';
      lastAnalyticsSignature = '';

      // Prompt new Admin to set PIN if they were promoted
      const isPromotedAdmin = matchedMember.role === 'admin' && cloudRoom.adminPinNeedsReset && (
        cloudRoom.newAdminId === matchedMember.id ||
        !wasAdmin ||
        !RoomManager.pinPromptDismissed
      );
      if (isPromotedAdmin) {
        RoomManager.showNewAdminPinModal(cloudRoom.name || 'My Flat');
      }

      // Ensure meal slots exist in appState for all roommates across all days
      if (appState && appState.days) {
        for (let d = 1; d <= (CONFIG.daysInMonth || 31); d++) {
          if (!appState.days[d]) {
            const dateObj = new Date(currentYear, currentMonth - 1, d);
            const dayOfWeek = DAY_NAMES[dateObj.getDay()];
            appState.days[d] = {
              day: d,
              dayOfWeek: dayOfWeek,
              dateFormatted: `${dayOfWeek}, Day ${d}`,
              dateShort: `Day ${d}`,
              sabzi: '',
              sabziUpdatedAt: 0,
              meals: {},
              mealTimestamps: {},
              amul: {},
              amulTimestamps: {}
            };
          }
          if (!appState.days[d].meals) appState.days[d].meals = {};
          if (!appState.days[d].amul) appState.days[d].amul = {};
          ROOMMATES.forEach(r => {
            if (!appState.days[d].meals[r.id]) {
              appState.days[d].meals[r.id] = { lunch: '', dinner: '' };
            }
            if (appState.days[d].amul[r.id] === undefined) {
              appState.days[d].amul[r.id] = 0;
            }
          });
        }
      }

      RoomManager.updateHeaderRoomUI();
      RoomManager.renderSettingsMembersTab();
      populateHeaderIdentityDropdown();
      setupSheetFilterControls();
      if (typeof updateIdentityUI === 'function') {
        updateIdentityUI(RoomManager.session?.name || '');
      }
      renderAll();

      if (newMembers.length > 0 && previousMembers.length > 0) {
        newMembers.forEach(nm => {
          playJoinAlertChime();
          showToast(`${nm.name} joined the flat! 👥`, 'success', 3500);
        });
      }
      if (departedMembers.length > 0 && previousMembers.length > 0) {
        departedMembers.forEach(dm => {
          showToast(`${dm.name} left the flat 👋`, 'info', 3500);
        });
      }
    } else {
      RoomManager.activeRoom = {
        ...cloudRoom,
        members: sanitizedMembers,
        leftMembers: leftList,
        kickedMembers: kickedList
      };
      RoomManager.saveActiveRoom();
      ROOMMATES = RoomManager.activeRoom.members;
      setupSheetFilterControls();
      renderAll();
    }

    // 2. Synchronize Ledger State (Days, Meals, Sabzi, Amul)
    let modified = false;
    let targetState = null;
    const currentMonthKey = `${currentYear}_${currentMonth}`;

    // Prefer month-scoped ledger snapshot if available
    if (cloudData.months && cloudData.months[currentMonthKey]) {
      targetState = cloudData.months[currentMonthKey];
    } else if (cloudData.state) {
      if (!cloudData.state.year || !cloudData.state.month ||
          (cloudData.state.year === currentYear && cloudData.state.month === currentMonth)) {
        targetState = cloudData.state;
      } else {
        // State is for another month; store safely without corrupting active view
        try {
          saveStateForMonth(cloudData.state.year, cloudData.state.month, cloudData.state);
        } catch (e) {}
      }
    }

    if (targetState && targetState.days && appState && appState.days) {
      const incomingDays = targetState.days;
      for (let d = 1; d <= (CONFIG.daysInMonth || 31); d++) {
        if (incomingDays[d]) {
          if (!appState.days[d]) {
            const dateObj = new Date(currentYear, currentMonth - 1, d);
            const dayOfWeek = DAY_NAMES[dateObj.getDay()];
            appState.days[d] = {
              day: d,
              dayOfWeek: dayOfWeek,
              dateFormatted: `${dayOfWeek}, Day ${d}`,
              dateShort: `Day ${d}`,
              sabzi: '',
              sabziUpdatedAt: 0,
              meals: {},
              mealTimestamps: {},
              amul: {},
              amulTimestamps: {}
            };
          }
          const incD = incomingDays[d];
          const locD = appState.days[d];

          // Merge sabzi with timestamp & baseline fallback
          const incSabziT = Number(incD.sabziUpdatedAt || 0);
          const locSabziT = Number(locD.sabziUpdatedAt || 0);
          if (incSabziT > locSabziT) {
            locD.sabzi = (incD.sabzi || '').trim();
            locD.sabziUpdatedAt = incSabziT;
            modified = true;
          } else if (locSabziT === 0 && !locD.sabzi && incD.sabzi) {
            locD.sabzi = (incD.sabzi || '').trim();
            locD.sabziUpdatedAt = incSabziT || Date.now();
            modified = true;
          }

          // Merge meals with timestamp & baseline fallback
          const incMeals = incD.meals || {};
          const incTimes = incD.mealTimestamps || {};
          if (!locD.meals) locD.meals = {};
          if (!locD.mealTimestamps) locD.mealTimestamps = {};

          Object.keys(incMeals).forEach(pId => {
            if (!locD.meals[pId]) locD.meals[pId] = { lunch: '', dinner: '' };
            ['lunch', 'dinner'].forEach(slot => {
              const key = `${pId}_${slot}`;
              const incT = Number(incTimes[key] || 0);
              const locT = Number(locD.mealTimestamps[key] || 0);
              if (incT > locT) {
                locD.meals[pId][slot] = incMeals[pId][slot] || '';
                locD.mealTimestamps[key] = incT;
                modified = true;
              } else if (locT === 0 && !locD.meals[pId][slot] && incMeals[pId][slot]) {
                locD.meals[pId][slot] = incMeals[pId][slot];
                if (incT) locD.mealTimestamps[key] = incT;
                modified = true;
              }
            });
          });

          // Merge Amul milk with timestamp & baseline fallback
          if (incD.amul) {
            if (!locD.amul) locD.amul = {};
            if (!locD.amulTimestamps) locD.amulTimestamps = {};
            const incAmulTimes = incD.amulTimestamps || {};
            Object.keys(incD.amul).forEach(pId => {
              const incT = Number(incAmulTimes[pId] || 0);
              const locT = Number(locD.amulTimestamps[pId] || 0);
              if (incT > locT) {
                locD.amul[pId] = incD.amul[pId];
                locD.amulTimestamps[pId] = incT;
                modified = true;
              } else if (locT === 0 && !locD.amul[pId] && incD.amul[pId]) {
                locD.amul[pId] = incD.amul[pId];
                if (incT) locD.amulTimestamps[pId] = incT;
                modified = true;
              }
            });
          }
        }
      }
    }

    if (modified) {
      saveStateToStorage(appState);
      renderAll();
    }
  }

  // Hook FirebaseSync listener into the app
  if (window.FirebaseSync && typeof window.FirebaseSync.onRoomDataChange === 'function') {
    window.FirebaseSync.onRoomDataChange(handleCloudSyncUpdate);
  }
  window.handleCloudSyncUpdate = handleCloudSyncUpdate;

  // --- Calculation Helpers ---
  function getRates() {
    return appState.rates || CONFIG.defaultRates;
  }

  function getMealCost(val) {
    if (!val) return 0;
    const v = val.toLowerCase();
    const rates = getRates();
    if (v === 'half') return Number(rates.half) || 80;
    if (v === 'full') return Number(rates.full) || 110;
    if (v === 'special') return Number(rates.special) || 90;
    return 0;
  }

  function getRoommateDayCost(roommateId, dayNum) {
    const dayData = appState.days[dayNum];
    if (!dayData || !dayData.meals[roommateId]) return 0;
    const m = dayData.meals[roommateId];
    let total = 0;
    if (m.lunch) total += getMealCost(m.lunch);
    if (m.dinner) total += getMealCost(m.dinner);
    return total;
  }

  function getDayTotalCost(dayNum) {
    let sum = 0;
    ROOMMATES.forEach(r => {
      sum += getRoommateDayCost(r.id, dayNum);
    });
    return sum;
  }

  function getRoommateMonthlyStats(roommateId) {
    let halfCount = 0;
    let fullCount = 0;
    let specialCount = 0;
    let tiffinTotal = 0;
    const rates = getRates();

    for (let d = 1; d <= CONFIG.daysInMonth; d++) {
      const day = appState.days[d];
      if (!day) continue;
      const m = day.meals[roommateId];
      if (!m) continue;

      ['lunch', 'dinner'].forEach(slot => {
        const val = (m[slot] || '').toLowerCase();
        if (val === 'half') { halfCount++; tiffinTotal += Number(rates.half); }
        else if (val === 'full') { fullCount++; tiffinTotal += Number(rates.full); }
        else if (val === 'special') { specialCount++; tiffinTotal += Number(rates.special); }
      });
    }

    // Amul milk calculation
    let milkPackets = 0;
    for (let d = 1; d <= CONFIG.daysInMonth; d++) {
      const day = appState.days[d];
      if (day && day.amul && day.amul[roommateId]) {
        milkPackets += Number(day.amul[roommateId]) || 0;
      }
    }
    const milkTotal = milkPackets * (Number(rates.amulPacket) || 35);

    return {
      halfCount,
      fullCount,
      specialCount,
      totalMeals: halfCount + fullCount + specialCount,
      tiffinTotal,
      milkPackets,
      milkTotal,
      grandTotal: tiffinTotal
    };
  }

  function getFlatTotals() {
    let tiffinTotal = 0;
    let totalMeals = 0;
    let milkTotal = 0;

    ROOMMATES.forEach(r => {
      const stats = getRoommateMonthlyStats(r.id);
      tiffinTotal += stats.tiffinTotal;
      totalMeals += stats.totalMeals;
      milkTotal += stats.milkTotal;
    });

    return {
      tiffinTotal,
      totalMeals,
      milkTotal,
      combinedTotal: tiffinTotal + milkTotal
    };
  }

  // --- Creative Cartoon Headshot Avatar Generator ---
  function getCartoonAvatarSvg(nameOrId, size = 36) {
    const seed = String(nameOrId || 'user').toLowerCase();
    let hash = 0;
    for (let i = 0; i < seed.length; i++) {
      hash = (hash << 5) - hash + seed.charCodeAt(i);
      hash |= 0;
    }
    const idx = Math.abs(hash) % 8;
    const uid = Math.abs(hash).toString(36);

    const avatars = [
      // 0: Chef Chill (Toque hat, wink, rosy cheeks)
      `<defs><linearGradient id="av0_${uid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#10b981"/><stop offset="100%" stop-color="#047857"/></linearGradient></defs><circle cx="50" cy="50" r="48" fill="url(#av0_${uid})"/><circle cx="50" cy="58" r="26" fill="#fde68a"/><path d="M30 46 C25 32, 40 22, 50 26 C60 22, 75 32, 70 46 Z" fill="#ffffff"/><rect x="32" y="44" width="36" height="8" rx="2" fill="#e2e8f0"/><path d="M38 58 Q42 54 46 58" stroke="#1e293b" stroke-width="2.5" fill="none" stroke-linecap="round"/><circle cx="58" cy="57" r="2.5" fill="#1e293b"/><circle cx="36" cy="63" r="4" fill="#f87171" opacity="0.6"/><circle cx="64" cy="63" r="4" fill="#f87171" opacity="0.6"/><path d="M44 64 Q50 72 56 64" stroke="#1e293b" stroke-width="2.5" fill="#f43f5e" stroke-linecap="round"/>`,

      // 1: Cool Dude (Sunglasses & Pompadour)
      `<defs><linearGradient id="av1_${uid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#06b6d4"/><stop offset="100%" stop-color="#0e7490"/></linearGradient></defs><circle cx="50" cy="50" r="48" fill="url(#av1_${uid})"/><circle cx="50" cy="56" r="26" fill="#fed7aa"/><path d="M26 48 C24 30, 48 20, 68 28 C76 34, 76 46, 74 48 C68 40, 52 38, 26 48 Z" fill="#1e293b"/><rect x="32" y="50" width="16" height="11" rx="3" fill="#0f172a"/><rect x="52" y="50" width="16" height="11" rx="3" fill="#0f172a"/><line x1="48" y1="54" x2="52" y2="54" stroke="#0f172a" stroke-width="2.5"/><line x1="34" y1="52" x2="40" y2="58" stroke="#ffffff" stroke-width="1.5" opacity="0.7"/><line x1="54" y1="52" x2="60" y2="58" stroke="#ffffff" stroke-width="1.5" opacity="0.7"/><path d="M46 68 Q56 70 58 64" stroke="#1e293b" stroke-width="2.5" fill="none" stroke-linecap="round"/>`,

      // 2: Nerd Specs (Freckles & circular glasses)
      `<defs><linearGradient id="av2_${uid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#a855f7"/><stop offset="100%" stop-color="#6b21a8"/></linearGradient></defs><circle cx="50" cy="50" r="48" fill="url(#av2_${uid})"/><path d="M24 48 C22 28, 44 24, 52 24 C64 24, 76 30, 76 48 Z" fill="#f97316"/><circle cx="50" cy="57" r="25" fill="#fde68a"/><path d="M32 40 Q40 48 48 40 Q56 48 64 40" stroke="#f97316" stroke-width="5" fill="none" stroke-linecap="round"/><circle cx="39" cy="56" r="9" stroke="#1e293b" stroke-width="2.5" fill="#ffffff" opacity="0.9"/><circle cx="61" cy="56" r="9" stroke="#1e293b" stroke-width="2.5" fill="#ffffff" opacity="0.9"/><line x1="48" y1="56" x2="52" y2="56" stroke="#1e293b" stroke-width="2.5"/><circle cx="40" cy="56" r="3" fill="#1e293b"/><circle cx="62" cy="56" r="3" fill="#1e293b"/><circle cx="34" cy="68" r="1.5" fill="#ea580c"/><circle cx="66" cy="68" r="1.5" fill="#ea580c"/><path d="M43 70 Q50 77 57 70 Z" fill="#ffffff" stroke="#1e293b" stroke-width="2"/>`,

      // 3: Beanie Bro (Hipster beanie & cozy beard)
      `<defs><linearGradient id="av3_${uid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#f59e0b"/><stop offset="100%" stop-color="#b45309"/></linearGradient></defs><circle cx="50" cy="50" r="48" fill="url(#av3_${uid})"/><circle cx="50" cy="58" r="26" fill="#fed7aa"/><path d="M26 48 C26 26, 74 26, 74 48 Z" fill="#e11d48"/><rect x="24" y="44" width="52" height="8" rx="3" fill="#be123c"/><path d="M36 56 Q41 53 46 56" stroke="#1e293b" stroke-width="2.5" fill="none" stroke-linecap="round"/><path d="M54 56 Q59 53 64 56" stroke="#1e293b" stroke-width="2.5" fill="none" stroke-linecap="round"/><path d="M40 66 Q50 63 60 66 Q55 74 50 74 Q45 74 40 66 Z" fill="#451a03"/><path d="M45 76 Q50 79 55 76" stroke="#1e293b" stroke-width="2" fill="none" stroke-linecap="round"/>`,

      // 4: Silly Winker (Tongue Out & Cyan Hair)
      `<defs><linearGradient id="av4_${uid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#ec4899"/><stop offset="100%" stop-color="#be185d"/></linearGradient></defs><circle cx="50" cy="50" r="48" fill="url(#av4_${uid})"/><path d="M26 44 L32 26 L42 36 L50 22 L58 36 L68 26 L74 44 Z" fill="#06b6d4"/><circle cx="50" cy="58" r="25" fill="#fde68a"/><path d="M35 56 L44 56 L37 60" stroke="#1e293b" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><circle cx="61" cy="56" r="4" fill="#1e293b"/><circle cx="62" cy="54" r="1.5" fill="#ffffff"/><circle cx="34" cy="64" r="4" fill="#fb7185" opacity="0.6"/><circle cx="66" cy="64" r="4" fill="#fb7185" opacity="0.6"/><path d="M42 66 Q50 74 58 66" stroke="#1e293b" stroke-width="2.5" fill="none" stroke-linecap="round"/><path d="M48 69 C48 76, 56 76, 56 69 Z" fill="#f43f5e"/>`,

      // 5: Gentle Monocle (Curled Mustache & Monocle)
      `<defs><linearGradient id="av5_${uid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#3b82f6"/><stop offset="100%" stop-color="#1d4ed8"/></linearGradient></defs><circle cx="50" cy="50" r="48" fill="url(#av5_${uid})"/><path d="M26 46 C26 28, 50 24, 74 36 C74 48, 70 48, 26 46 Z" fill="#1e293b"/><circle cx="50" cy="58" r="26" fill="#fed7aa"/><circle cx="60" cy="54" r="7" stroke="#fbbf24" stroke-width="2" fill="none"/><path d="M67 55 Q72 65 70 75" stroke="#fbbf24" stroke-width="1.2" fill="none"/><circle cx="39" cy="54" r="2.5" fill="#1e293b"/><circle cx="60" cy="54" r="2.5" fill="#1e293b"/><path d="M34 64 Q42 61 50 66 Q58 61 66 64 Q68 60 62 60 Q50 62 50 66 Q50 62 38 60 Q32 60 34 64 Z" fill="#0f172a"/>`,

      // 6: Panda Munch (Cute Panda Head)
      `<defs><linearGradient id="av6_${uid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#14b8a6"/><stop offset="100%" stop-color="#0f766e"/></linearGradient></defs><circle cx="50" cy="50" r="48" fill="url(#av6_${uid})"/><circle cx="28" cy="34" r="10" fill="#1e293b"/><circle cx="72" cy="34" r="10" fill="#1e293b"/><circle cx="50" cy="56" r="27" fill="#ffffff"/><ellipse cx="38" cy="52" rx="7" ry="9" fill="#1e293b" transform="rotate(-15 38 52)"/><ellipse cx="62" cy="52" rx="7" ry="9" fill="#1e293b" transform="rotate(15 62 52)"/><circle cx="39" cy="51" r="2.5" fill="#ffffff"/><circle cx="61" cy="51" r="2.5" fill="#ffffff"/><ellipse cx="50" cy="62" rx="3.5" ry="2.5" fill="#1e293b"/><path d="M46 66 Q50 69 54 66" stroke="#1e293b" stroke-width="2" fill="none" stroke-linecap="round"/><circle cx="31" cy="62" r="4" fill="#fda4af" opacity="0.7"/><circle cx="69" cy="62" r="4" fill="#fda4af" opacity="0.7"/>`,

      // 7: Cat Chef (Anime Tabby with Bowtie)
      `<defs><linearGradient id="av7_${uid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#f43f5e"/><stop offset="100%" stop-color="#be123c"/></linearGradient></defs><circle cx="50" cy="50" r="48" fill="url(#av7_${uid})"/><polygon points="25,44 32,24 45,36" fill="#f97316"/><polygon points="28,40 33,28 41,36" fill="#fecdd3"/><polygon points="75,44 68,24 55,36" fill="#f97316"/><polygon points="72,40 67,28 59,36" fill="#fecdd3"/><circle cx="50" cy="56" r="26" fill="#fb923c"/><path d="M36 53 L41 49 L46 53" stroke="#ffffff" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M54 53 L59 49 L64 53" stroke="#ffffff" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><line x1="24" y1="58" x2="33" y2="59" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round"/><line x1="24" y1="63" x2="34" y2="62" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round"/><line x1="76" y1="58" x2="67" y2="59" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round"/><line x1="76" y1="63" x2="66" y2="62" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round"/><polygon points="48,60 52,60 50,62" fill="#be123c"/><path d="M44 64 Q47 67 50 64 Q53 67 56 64" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round"/><polygon points="44,78 56,78 50,82" fill="#10b981"/><polygon points="44,86 56,86 50,82" fill="#10b981"/><circle cx="50" cy="82" r="2" fill="#facc15"/>`
    ];

    return `<svg viewBox="0 0 100 100" width="${size}" height="${size}" class="cartoon-avatar-svg" style="display:block; border-radius:50%; flex-shrink:0;">${avatars[idx]}</svg>`;
  }

  // --- Rendering UI Modules ---

  function updateIdentityUI(name) {
    const activeName = name || RoomManager.session?.name || (typeof SyncEngine !== 'undefined' ? SyncEngine.identity : '') || 'You';
    const cleanFirst = getFirstName(activeName);

    const userNameEl = document.getElementById('headerUserNameText');
    if (userNameEl) {
      userNameEl.textContent = cleanFirst;
    }

    const currentMember = (ROOMMATES || []).find(r => (r.name || '').toLowerCase() === activeName.toLowerCase() || getFirstName(r.name || '').toLowerCase() === cleanFirst.toLowerCase());
    const isCurAdmin = currentMember?.role === 'admin' || (typeof RoomManager !== 'undefined' && RoomManager.isAdmin());

    const avatarSvg = getCartoonAvatarSvg(currentMember?.id || activeName, 22);

    const dot = document.querySelector('.user-avatar-dot');
    if (dot) {
      dot.innerHTML = avatarSvg;
      if (isCurAdmin) {
        dot.classList.add('is-admin');
      } else {
        dot.classList.remove('is-admin');
      }
    }

    const settingsAvatarDot = document.getElementById('settingsProfileAvatarDot');
    if (settingsAvatarDot) {
      settingsAvatarDot.innerHTML = getCartoonAvatarSvg(currentMember?.id || activeName, 36);
    }

    const settingsProfileName = document.getElementById('settingsLockedProfileName');
    if (settingsProfileName) {
      settingsProfileName.textContent = activeName;
    }

    const settingsProfileRole = document.getElementById('settingsLockedProfileRole');
    if (settingsProfileRole) {
      settingsProfileRole.textContent = isCurAdmin ? 'Flat Admin 👑' : 'Flatmate (Member)';
    }
  }

  function updateHeaderUserAvatarDot() {
    updateIdentityUI(RoomManager.session?.name || (typeof SyncEngine !== 'undefined' ? SyncEngine.identity : ''));
  }

  function populateHeaderIdentityDropdown() {
    updateIdentityUI(RoomManager.session?.name || (typeof SyncEngine !== 'undefined' ? SyncEngine.identity : ''));
  }

  function handleAddNewMember() {
    if (!RoomManager.isAdmin()) {
      showToast('Only Flat Admin can add members.', 'warning');
      return;
    }
    const raw = prompt('Enter new flatmate / roommate name:');
    if (!raw || !raw.trim()) return;
    const cleanName = raw.trim();
    const existing = ROOMMATES.find(r => r.name.toLowerCase() === cleanName.toLowerCase() || getFirstName(r.name).toLowerCase() === getFirstName(cleanName).toLowerCase());
    if (existing) {
      showToast(`${cleanName} is already a member of this flat.`);
      return;
    }

    RoomManager.addMemberDirectly(cleanName, '');
  }

  function setupHeaderIdentityControls() {
    updateIdentityUI(RoomManager.session?.name || (typeof SyncEngine !== 'undefined' ? SyncEngine.identity : ''));
  }

  // ---------------------------------------------------------------------------
  // Push Notification Queuing (FCM Backend via Firebase Firestore Queue)
  // ---------------------------------------------------------------------------
  let mealNotifyTimer = null;
  let pendingMealUpdates = [];

  function queueMealPushNotification(person, slot, val, day) {
    if (typeof FirebaseSync === 'undefined') return;
    const author = (typeof SyncEngine !== 'undefined' && SyncEngine.identity) ? SyncEngine.identity : 'Flatmate';
    pendingMealUpdates.push({ person, slot, val, day });

    if (mealNotifyTimer) clearTimeout(mealNotifyTimer);
    mealNotifyTimer = setTimeout(() => {
      if (pendingMealUpdates.length === 0) return;
      const updates = [...pendingMealUpdates];
      pendingMealUpdates = [];

      const summary = updates.map(u => `${capitalize(u.person)} ${u.slot}: ${u.val || 'Off'}`).join(', ');
      const curRoom = RoomManager.activeRoom?.code || (typeof SyncEngine !== 'undefined' ? SyncEngine.roomCode : '');
      FirebaseSync.sendRoomNotification({
        roomCode: curRoom,
        title: 'Meal Updated 🍱',
        body: `${capitalize(author)} updated: ${summary}`,
        tag: 'tiffin-meal-update'
      });
    }, 2000);
  }

  let sabziNotifyTimer = null;
  function queueSabziPushNotification(sabzi, day) {
    if (typeof FirebaseSync === 'undefined') return;
    const author = (typeof SyncEngine !== 'undefined' && SyncEngine.identity) ? SyncEngine.identity : 'Flatmate';
    if (sabziNotifyTimer) clearTimeout(sabziNotifyTimer);
    sabziNotifyTimer = setTimeout(() => {
      const dish = (sabzi || '').trim();
      if (dish) {
        const curRoom = RoomManager.activeRoom?.code || (typeof SyncEngine !== 'undefined' ? SyncEngine.roomCode : '');
        FirebaseSync.sendRoomNotification({
          roomCode: curRoom,
          title: 'Dish Updated 🍲',
          body: `${capitalize(author)} set Day ${day} dish: "${dish}"`,
          tag: 'tiffin-sabzi'
        });
      }
    }, 1500);
  }

  // 1. Daily Logger Render
  function renderDailyLogger() {
    const dayData = appState.days[selectedDay];
    if (!dayData) return;

    // Header date info
    const dayTitle = document.getElementById('currentDayTitle');
    const daySummary = document.getElementById('daySummarySubtitle');
    const dayTagPill = document.getElementById('dayTagPill');
    const sabziInput = document.getElementById('sabziInput');
    const jumpLabel = document.getElementById('jumpTodayLabel');

    const dateObj = new Date(currentYear, currentMonth - 1, selectedDay);
    const dayOfWeek = DAY_NAMES[dateObj.getDay()];
    const monthShort = MONTH_SHORTS[currentMonth - 1];
    const monthName = MONTH_NAMES[currentMonth - 1];
    const isRealToday = isSameDay(currentYear, currentMonth, selectedDay);
    const isLocked = isDayLocked(currentYear, currentMonth, selectedDay);

    if (dayTitle) dayTitle.textContent = `${dayOfWeek}, ${selectedDay} ${monthShort}`;
    if (dayTagPill) {
      if (isRealToday) {
        dayTagPill.textContent = 'Today';
        dayTagPill.className = 'badge-pill today-pill';
        dayTagPill.style.display = 'inline-flex';
        dayTagPill.title = 'Current day — meal edits open';
      } else if (isLocked) {
        dayTagPill.textContent = '🔒 Locked';
        dayTagPill.className = 'badge-pill text-rose';
        dayTagPill.style.display = 'inline-flex';
        dayTagPill.title = 'Meals on this date are locked. Only Admin can edit with password.';
      } else {
        dayTagPill.textContent = '🔓 Unlocked';
        dayTagPill.className = 'badge-pill text-emerald';
        dayTagPill.style.display = 'inline-flex';
        dayTagPill.title = 'Admin unlocked for this session';
      }
    }
    if (jumpLabel) {
      const realTodayDay = now.getDate();
      const realTodayMonth = MONTH_SHORTS[now.getMonth()];
      jumpLabel.textContent = (now.getFullYear() === currentYear && (now.getMonth() + 1) === currentMonth)
        ? `Today (Day ${realTodayDay})`
        : `Today (${realTodayMonth} ${realTodayDay})`;
    }

    const dayCost = getDayTotalCost(selectedDay);
    let dayMealsCount = 0;
    ROOMMATES.forEach(r => {
      const m = dayData.meals?.[r.id];
      if (m?.lunch) dayMealsCount++;
      if (m?.dinner) dayMealsCount++;
    });

    if (daySummary) {
      daySummary.textContent = `${dayMealsCount} meal${dayMealsCount === 1 ? '' : 's'} logged • ₹${dayCost}`;
    }

    // Sabzi / Menu Note UI (Banner vs Input)
    const sabziBanner = document.getElementById('sabziDisplayBanner');
    const sabziDishSpan = document.getElementById('sabziDisplayDish');
    const sabziInputRow = document.getElementById('sabziInputRow');

    const hasSabzi = !!(dayData.sabzi && dayData.sabzi.trim());
    if (hasSabzi) {
      if (sabziDishSpan) sabziDishSpan.textContent = dayData.sabzi;
      if (sabziBanner) sabziBanner.style.display = 'flex';
      if (sabziInputRow && document.activeElement !== sabziInput) sabziInputRow.style.display = 'none';
    } else {
      if (sabziBanner) sabziBanner.style.display = 'none';
      if (sabziInputRow) sabziInputRow.style.display = 'flex';
    }

    if (sabziInput && document.activeElement !== sabziInput) {
      sabziInput.value = dayData.sabzi || '';
    }

    // Populate Date Dropdown if empty
    const select = document.getElementById('daySelectInput');
    if (select && select.options.length === 0) {
      populateDateSelectors();
    }
    if (select) select.value = selectedDay;

    // Roommate Cards Grid (Zero-Flicker: signature caching + atomic DOM replacement)
    const container = document.getElementById('roommatesLoggerGrid');
    if (!container) return;

    if (ROOMMATES.length === 0) {
      if (container.dataset.lastSig !== 'empty') {
        container.dataset.lastSig = 'empty';
        container.innerHTML = `
          <div class="card" style="text-align:center; padding:32px 16px; margin:16px 0;">
            <div style="font-size:2rem; margin-bottom:8px;">👥</div>
            <h3 style="font-size:1.1rem; color:var(--text-main); margin-bottom:6px;">No Roommates in this Room</h3>
            <p style="font-size:0.88rem; color:var(--text-muted); margin-bottom:16px;">Add flatmates or share your room invite link to start logging meals.</p>
            <button id="emptyStateAddMemberBtn" class="primary-btn glow-btn btn-sm" style="margin:0 auto;">
              <span>+ Add Roommates</span>
            </button>
          </div>
        `;
        const btn = document.getElementById('emptyStateAddMemberBtn');
        if (btn) {
          btn.addEventListener('click', () => {
            const settingsBtn = document.getElementById('headerSettingsBtn');
            if (settingsBtn) settingsBtn.click();
          });
        }
      }
      return;
    }

    const rates = getRates();
    const loggerSignature = `${selectedDay}-${currentMonth}-${currentYear}-${ROOMMATES.map(r => r.id + ':' + (r.role || '')).join(',')}-${JSON.stringify(dayData.meals)}-${dayData.sabzi || ''}-${rates.half}-${rates.full}-${rates.special}`;

    if (container.dataset.lastSig !== loggerSignature) {
      container.dataset.lastSig = loggerSignature;

      let cardsHtml = '';
      ROOMMATES.forEach(r => {
        const m = dayData.meals[r.id] || { lunch: '', dinner: '' };
        const individualCost = getRoommateDayCost(r.id, selectedDay);
        const fName = getFirstName(r.name);
        const isRoomAdmin = r.role === 'admin';

        const renderSlotHtml = (slotName, currentVal) => `
          <div class="meal-slot-group">
            <div class="meal-slot-label-row">
              <span class="slot-label">${slotName}</span>
              <span class="slot-current-badge">${currentVal || 'Off'}</span>
            </div>
            <div class="segment-toggle">
              <button class="seg-btn ${!currentVal ? 'active off' : ''}" data-person="${r.id}" data-slot="${slotName}" data-val="">
                <span>Off</span>
                <span class="seg-price">₹0</span>
              </button>
              <button class="seg-btn ${currentVal === 'Half' ? 'active half' : ''}" data-person="${r.id}" data-slot="${slotName}" data-val="Half">
                <span>Half</span>
                <span class="seg-price">₹${rates.half}</span>
              </button>
              <button class="seg-btn ${currentVal === 'Full' ? 'active full' : ''}" data-person="${r.id}" data-slot="${slotName}" data-val="Full">
                <span>Full</span>
                <span class="seg-price">₹${rates.full}</span>
              </button>
              <button class="seg-btn ${currentVal === 'Special' ? 'active special' : ''}" data-person="${r.id}" data-slot="${slotName}" data-val="Special">
                <span>Special</span>
                <span class="seg-price">₹${rates.special}</span>
              </button>
            </div>
          </div>
        `;

        cardsHtml += `
          <div class="roommate-card">
            <div class="roommate-card-header">
              <div class="roommate-info">
                <div class="roommate-avatar" style="overflow:hidden; display:flex; align-items:center; justify-content:center; background:none;">
                  ${getCartoonAvatarSvg(r.id || r.name, 34)}
                </div>
                <div class="roommate-name-wrap">
                  <span class="roommate-name">${escapeHtml(fName)}</span>
                  ${isRoomAdmin ? '<span class="admin-crown-badge" title="Flat Admin">👑</span>' : ''}
                </div>
              </div>
              <div class="roommate-day-cost">
                <span class="day-cost-val">₹${individualCost}</span>
              </div>
            </div>
            ${renderSlotHtml('Lunch', m.lunch)}
            ${renderSlotHtml('Dinner', m.dinner)}
          </div>
        `;
      });

      // Atomic single-pass DOM insertion - Zero blank flash
      container.innerHTML = cardsHtml;
    }

    // Attach Event Delegation on container ONCE (Never re-bind listeners per render)
    if (!container.dataset.eventsBound) {
      container.dataset.eventsBound = 'true';
      container.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        triggerHaptic();
        const person = btn.getAttribute('data-person');
        const slot = btn.getAttribute('data-slot').toLowerCase();
        const val = btn.getAttribute('data-val');

        const executeMealChange = () => {
          const timestamp = Date.now();
          if (!appState.days[selectedDay].mealTimestamps) {
            appState.days[selectedDay].mealTimestamps = {};
          }
          appState.days[selectedDay].mealTimestamps[`${person}_${slot}`] = timestamp;
          appState.days[selectedDay].meals[person][slot] = val;

          logActivity(SyncEngine.identity, 'Logged Meal', `${capitalize(person)} ${slot}: ${val || 'Off'}`);
          queueMealPushNotification(person, slot, val, selectedDay);
          persistAndBroadcast({
            type: 'meal_update',
            year: currentYear,
            month: currentMonth,
            day: selectedDay,
            person: person,
            slot: slot,
            value: val,
            timestamp: timestamp
          });
        };

        if (isDayLocked(currentYear, currentMonth, selectedDay)) {
          requireAdminPassword(
            () => {
              unlockDayForSession(currentYear, currentMonth, selectedDay);
              executeMealChange();
              showToast('Admin override: Meal updated', 'success');
            },
            '🔒 Day Locked',
            `Meals can only be changed on the same day. Modifying Day ${selectedDay} requires the Admin Password.`
          );
        } else {
          executeMealChange();
        }
      });
    }
  }

  // 2. Master Sheet Matrix Render (Optimized: Zero-Flicker & Atomic Render)
  let lastMasterSheetSignature = '';
  function renderMasterSheet() {
    const thead = document.getElementById('masterSheetHead');
    const tbody = document.getElementById('masterSheetBody');
    const tfoot = document.getElementById('masterSheetFooter');
    if (!tbody || !tfoot) return;

    const searchTerm = (document.getElementById('sheetSearchInput')?.value || '').toLowerCase().trim();
    const rates = getRates();
    const grandFlatTotal = getFlatTotals().tiffinTotal;

    const isAll = (activeSheetFilter === 'all');
    const activePerson = !isAll ? ROOMMATES.find(x => x.id === activeSheetFilter) : null;

    // Fast signature cache to eliminate visual redraw flickering when data hasn't changed
    const currentSignature = `${currentYear}_${currentMonth}_${activeSheetFilter}_${searchTerm}_${ROOMMATES.map(r => r.id + r.name + r.role).join('|')}_${CONFIG.daysInMonth}_${rates.half}_${rates.full}_${rates.special}_${grandFlatTotal}`;
    const daysDataSig = Object.keys(appState.days || {}).map(d => `${d}:${appState.days[d]?.sabzi || ''}:${JSON.stringify(appState.days[d]?.meals || {})}`).join(';');
    const fullSig = `${currentSignature}__${daysDataSig}`;

    if (fullSig === lastMasterSheetSignature && tbody.children.length > 0) {
      return; // Data has not changed; preserve existing DOM with zero flicker
    }
    lastMasterSheetSignature = fullSig;

    // Render Table Header dynamically (only when header structure changes)
    if (thead) {
      const headerSig = `${activeSheetFilter}_${ROOMMATES.map(r => r.id + r.name + r.role + (r.avatarColor || '')).join('|')}_${CONFIG.daysInMonth}`;
      if (thead.dataset.lastHeaderSig !== headerSig) {
        thead.dataset.lastHeaderSig = headerSig;
        if (isAll) {
          if (ROOMMATES.length === 0) {
            thead.innerHTML = `
              <tr class="header-group-row">
                <th class="th-sticky th-date"><div class="td-sticky-cell-content">Date</div></th>
                <th class="th-sticky th-menu"><div class="td-sticky-cell-content">Sabzi / Note</div></th>
                <th class="th-day-total">Day Total</th>
              </tr>
              <tr class="header-sub-row">
                <th class="th-sticky th-date-sub"><div class="td-sticky-cell-content">${CONFIG.daysInMonth} Days</div></th>
                <th class="th-sticky th-menu-sub"><div class="td-sticky-cell-content">Dish</div></th>
                <th>Amount</th>
              </tr>
            `;
          } else {
            const personHeaders = ROOMMATES.map(r => `
              <th colspan="2" class="th-person" style="background:${r.avatarColor || '#00d26a'}; color:#ffffff">${escapeHtml(getFirstName(r.name))}${r.role === 'admin' ? ' 👑' : ''}</th>
            `).join('');
            const slotHeaders = ROOMMATES.map(() => `<th>Lunch</th><th>Dinner</th>`).join('');

            thead.innerHTML = `
              <tr class="header-group-row">
                <th class="th-sticky th-date"><div class="td-sticky-cell-content">Date</div></th>
                <th class="th-sticky th-menu"><div class="td-sticky-cell-content">Sabzi / Note</div></th>
                ${personHeaders}
                <th class="th-day-total">Day Total</th>
              </tr>
              <tr class="header-sub-row">
                <th class="th-sticky th-date-sub"><div class="td-sticky-cell-content">${CONFIG.daysInMonth} Days</div></th>
                <th class="th-sticky th-menu-sub"><div class="td-sticky-cell-content">Dish</div></th>
                ${slotHeaders}
                <th>Amount</th>
              </tr>
            `;
          }
        } else if (activePerson) {
          thead.innerHTML = `
            <tr class="header-group-row">
              <th class="th-sticky th-date"><div class="td-sticky-cell-content">Date</div></th>
              <th class="th-sticky th-menu"><div class="td-sticky-cell-content">Sabzi / Note</div></th>
              <th colspan="2" class="th-person" style="background:${activePerson.avatarColor || '#00d26a'}; color:#ffffff">${escapeHtml(getFirstName(activePerson.name))}${activePerson.role === 'admin' ? ' 👑' : ''}</th>
              <th class="th-day-total">Day Total</th>
            </tr>
            <tr class="header-sub-row">
              <th class="th-sticky th-date-sub"><div class="td-sticky-cell-content">${CONFIG.daysInMonth} Days</div></th>
              <th class="th-sticky th-menu-sub"><div class="td-sticky-cell-content">Dish</div></th>
              <th>Lunch</th><th>Dinner</th>
              <th>Amount</th>
            </tr>
          `;
        }
      }
    }

    if (ROOMMATES.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="4" style="text-align:center; padding:32px 16px; color:var(--text-muted);">
            No roommates in this room yet. Add members in <strong>Settings &gt; Room &amp; Members</strong>.
          </td>
        </tr>
      `;
      tfoot.innerHTML = '';
      return;
    }

    // Build all rows in memory first, then set innerHTML in one atomic paint
    let rowsHtml = '';
    for (let d = 1; d <= CONFIG.daysInMonth; d++) {
      const dayData = appState.days[d];
      if (!dayData) continue;

      if (searchTerm) {
        const matchesDate = dayData.dateFormatted.toLowerCase().includes(searchTerm);
        const matchesSabzi = (dayData.sabzi || '').toLowerCase().includes(searchTerm);
        if (!matchesDate && !matchesSabzi) continue;
      }

      const isToday = (now.getFullYear() === currentYear && (now.getMonth() + 1) === currentMonth && d === now.getDate());
      const dayTotal = getDayTotalCost(d);

      // Helper to generate interactive cell (Lunch / Dinner with Half, Full, Special, Off)
      const makeCell = (person, slot) => {
        const val = dayData.meals?.[person]?.[slot] || '';
        let valClass = 'val-off';
        let displayVal = '-';
        if (val === 'Half') { valClass = 'val-half'; displayVal = `H (₹${rates.half})`; }
        else if (val === 'Full') { valClass = 'val-full'; displayVal = `F (₹${rates.full})`; }
        else if (val === 'Special') { valClass = 'val-special'; displayVal = `Sp (₹${rates.special})`; }

        return `<td class="cell-interactive ${valClass}" data-day="${d}" data-person="${person}" data-slot="${slot}" title="Click to cycle meal for ${person}">${displayVal}</td>`;
      };

      if (isAll) {
        let memberCells = '';
        ROOMMATES.forEach(r => {
          memberCells += makeCell(r.id, 'lunch') + makeCell(r.id, 'dinner');
        });

        rowsHtml += `
          <tr class="${isToday ? 'row-today' : ''}">
            <td class="td-sticky-date" title="${dayData.dateFormatted}">
              <div class="td-sticky-cell-content">${dayData.dayOfWeek.slice(0, 3)}, ${d} ${MONTH_SHORTS[currentMonth - 1]}</div>
            </td>
            <td class="td-sticky-menu" data-day="${d}" title="${dayData.sabzi ? escapeHtml(dayData.sabzi) : 'Click to edit sabzi'}">
              <div class="td-sticky-cell-content">${dayData.sabzi ? escapeHtml(dayData.sabzi) : '<span style="opacity:0.35">+ Edit</span>'}</div>
            </td>
            ${memberCells}
            <td style="font-weight:700; font-family:var(--font-mono); color:${dayTotal > 0 ? 'var(--emerald)' : 'var(--text-dim)'}">
              ₹${dayTotal}
            </td>
          </tr>
        `;
      } else if (activePerson) {
        rowsHtml += `
          <tr class="${isToday ? 'row-today' : ''}">
            <td class="td-sticky-date" title="${dayData.dateFormatted}">
              <div class="td-sticky-cell-content">${dayData.dayOfWeek.slice(0, 3)}, ${d} ${MONTH_SHORTS[currentMonth - 1]}</div>
            </td>
            <td class="td-sticky-menu" data-day="${d}" title="${dayData.sabzi ? escapeHtml(dayData.sabzi) : 'Click to edit sabzi'}">
              <div class="td-sticky-cell-content">${dayData.sabzi ? escapeHtml(dayData.sabzi) : '<span style="opacity:0.35">+ Edit</span>'}</div>
            </td>
            ${makeCell(activePerson.id, 'lunch')}
            ${makeCell(activePerson.id, 'dinner')}
            <td style="font-weight:700; font-family:var(--font-mono); color:${dayTotal > 0 ? 'var(--emerald)' : 'var(--text-dim)'}">
              ₹${dayTotal}
            </td>
          </tr>
        `;
      }
    }

    // In-place DOM update or atomic replacement for Zero-Flicker
    const canUpdateInPlace = (
      !searchTerm &&
      tbody.dataset.renderedFilter === activeSheetFilter &&
      tbody.dataset.renderedRoommates === ROOMMATES.map(r => r.id).join(',') &&
      tbody.children.length === CONFIG.daysInMonth
    );

    if (canUpdateInPlace) {
      // In-place DOM update without destroying elements or causing reflow / flicker
      for (let d = 1; d <= CONFIG.daysInMonth; d++) {
        const tr = tbody.children[d - 1];
        const dayData = appState.days[d];
        if (!tr || !dayData) continue;

        // Sabzi cell (index 1)
        const menuCell = tr.children[1];
        if (menuCell) {
          const currentSabzi = dayData.sabzi || '';
          if (menuCell.dataset.lastSabzi !== currentSabzi) {
            menuCell.dataset.lastSabzi = currentSabzi;
            menuCell.title = currentSabzi ? currentSabzi : 'Click to edit sabzi';
            const innerContent = menuCell.querySelector('.td-sticky-cell-content');
            if (innerContent) {
              innerContent.innerHTML = currentSabzi ? escapeHtml(currentSabzi) : '<span style="opacity:0.35">+ Edit</span>';
            }
          }
        }

        // Helper to update interactive cell
        const updateCell = (cell, val) => {
          if (!cell) return;
          let valClass = 'val-off';
          let displayVal = '-';
          if (val === 'Half') { valClass = 'val-half'; displayVal = `H (₹${rates.half})`; }
          else if (val === 'Full') { valClass = 'val-full'; displayVal = `F (₹${rates.full})`; }
          else if (val === 'Special') { valClass = 'val-special'; displayVal = `Sp (₹${rates.special})`; }

          const targetClass = `cell-interactive ${valClass}`;
          if (cell.className !== targetClass) cell.className = targetClass;
          if (cell.textContent !== displayVal) cell.textContent = displayVal;
        };

        let colIdx = 2;
        if (isAll) {
          ROOMMATES.forEach(r => {
            const lunchCell = tr.children[colIdx++];
            const dinnerCell = tr.children[colIdx++];
            updateCell(lunchCell, dayData.meals?.[r.id]?.lunch || '');
            updateCell(dinnerCell, dayData.meals?.[r.id]?.dinner || '');
          });
        } else if (activePerson) {
          const lunchCell = tr.children[colIdx++];
          const dinnerCell = tr.children[colIdx++];
          updateCell(lunchCell, dayData.meals?.[activePerson.id]?.lunch || '');
          updateCell(dinnerCell, dayData.meals?.[activePerson.id]?.dinner || '');
        }

        // Day total cell (last child)
        const totalCell = tr.children[colIdx];
        if (totalCell) {
          const dayTotal = getDayTotalCost(d);
          const totalText = `₹${dayTotal}`;
          if (totalCell.textContent.trim() !== totalText) totalCell.textContent = totalText;
          totalCell.style.color = dayTotal > 0 ? 'var(--emerald)' : 'var(--text-dim)';
        }
      }
    } else {
      // Re-render rows once, then stamp datasets for subsequent in-place updates
      tbody.innerHTML = rowsHtml;
      tbody.dataset.renderedFilter = activeSheetFilter;
      tbody.dataset.renderedRoommates = ROOMMATES.map(r => r.id).join(',');
      tbody.dataset.renderedDays = CONFIG.daysInMonth;
    }

    // Attach Event Delegation on tbody ONCE (Never re-bind hundreds of listeners per render)
    if (!tbody.dataset.eventsBound) {
      tbody.dataset.eventsBound = 'true';
      tbody.addEventListener('click', (e) => {
        const cell = e.target.closest('.cell-interactive');
        if (cell) {
          triggerHaptic();
          const d = parseInt(cell.getAttribute('data-day'));
          const person = cell.getAttribute('data-person');
          const slot = cell.getAttribute('data-slot');

          const applyCellChange = () => {
            if (!appState.days[d].meals) appState.days[d].meals = {};
            if (!appState.days[d].meals[person]) appState.days[d].meals[person] = { lunch: '', dinner: '' };

            const curVal = appState.days[d].meals[person][slot] || '';
            let nextVal = '';
            if (!curVal) nextVal = 'Half';
            else if (curVal === 'Half') nextVal = 'Full';
            else if (curVal === 'Full') nextVal = 'Special';
            else nextVal = '';

            const timestamp = Date.now();
            if (!appState.days[d].mealTimestamps) {
              appState.days[d].mealTimestamps = {};
            }
            appState.days[d].mealTimestamps[`${person}_${slot}`] = timestamp;
            appState.days[d].meals[person][slot] = nextVal;

            logActivity(SyncEngine.identity, 'Meal Update', `${capitalize(person)} ${slot}: ${nextVal || 'Off'} (Day ${d})`);
            persistAndBroadcast({
              type: 'meal_update',
              year: currentYear,
              month: currentMonth,
              day: d,
              person: person,
              slot: slot,
              value: nextVal,
              timestamp: timestamp
            });
          };

          if (isDayLocked(currentYear, currentMonth, d)) {
            requireAdminPassword(
              () => {
                unlockDayForSession(currentYear, currentMonth, d);
                applyCellChange();
                showToast('Admin override: Meal updated', 'success');
              },
              '🔒 Day Locked',
              `Meals can only be changed on the same day. Modifying Day ${d} requires the Admin Password.`
            );
          } else {
            applyCellChange();
          }
          return;
        }

        const menuCell = e.target.closest('.td-sticky-menu');
        if (menuCell) {
          triggerHaptic();
          const d = parseInt(menuCell.getAttribute('data-day'));
          const currentSabzi = appState.days[d].sabzi || '';

          const applyDishChange = () => {
            const newDish = prompt(`Enter Sabzi / Dish for ${d} ${MONTH_NAMES[currentMonth - 1]}:`, currentSabzi);
            if (newDish !== null) {
              const timestamp = Date.now();
              appState.days[d].sabzi = newDish.trim();
              appState.days[d].sabziUpdatedAt = timestamp;
              logActivity(SyncEngine.identity, 'Updated Sabzi from Sheet', `Day ${d}: "${newDish.trim()}"`);
              persistAndBroadcast({
                type: 'sabzi_update',
                year: currentYear,
                month: currentMonth,
                day: d,
                sabzi: newDish.trim(),
                timestamp: timestamp
              });
              showToast(`Updated dish for ${d} ${MONTH_SHORTS[currentMonth - 1]}`);
            }
          };

          if (isDayLocked(currentYear, currentMonth, d)) {
            requireAdminPassword(
              () => {
                unlockDayForSession(currentYear, currentMonth, d);
                applyDishChange();
                showToast('Admin override: Dish updated', 'success');
              },
              '🔒 Day Locked',
              `Modifying Day ${d} dish requires the Admin Password.`
            );
          } else {
            applyDishChange();
          }
        }
      });
    }

    // Master Sheet Footer Totals (cached to avoid redundant layout shifts)
    if (tfoot) {
      const footerSig = `${activeSheetFilter}_${grandFlatTotal}_${ROOMMATES.map(r => r.id + getRoommateMonthlyStats(r.id).tiffinTotal).join('|')}`;
      if (tfoot.dataset.lastFooterSig !== footerSig) {
        tfoot.dataset.lastFooterSig = footerSig;
        if (isAll) {
          const memberFooters = ROOMMATES.map(r => {
            const stats = getRoommateMonthlyStats(r.id);
            return `<td colspan="2">₹${stats.tiffinTotal}</td>`;
          }).join('');

          tfoot.innerHTML = `
            <tr>
              <td class="td-sticky-date" style="font-weight:800; color:var(--text-main);"><div class="td-sticky-cell-content">Total</div></td>
              <td class="td-sticky-menu"><div class="td-sticky-cell-content">—</div></td>
              ${memberFooters}
              <td style="font-size:1rem; color:var(--emerald);">₹${grandFlatTotal}</td>
            </tr>
          `;
        } else if (activePerson) {
          const pStats = getRoommateMonthlyStats(activePerson.id);
          tfoot.innerHTML = `
            <tr>
              <td class="td-sticky-date" style="font-weight:800; color:var(--text-main);"><div class="td-sticky-cell-content">Total</div></td>
              <td class="td-sticky-menu"><div class="td-sticky-cell-content">—</div></td>
              <td colspan="2" style="font-size:0.95rem; font-weight:800; color:var(--accent-light);">₹${pStats.tiffinTotal}</td>
              <td style="font-size:1rem; color:var(--emerald);">₹${grandFlatTotal}</td>
            </tr>
          `;
        }
      }
    }
  }

  // 4. Analytics & Split Render (Zero-Flicker: Signature Cached + Atomic Render)
  let lastAnalyticsSignature = '';
  function renderAnalytics() {
    const flatTotals = getFlatTotals();
    const rates = getRates();

    const statExpense = document.getElementById('statsTotalExpense');
    const statMeals = document.getElementById('statsTotalMeals');
    const splitRatesSub = document.getElementById('splitRatesSubtitle');

    if (statExpense) statExpense.textContent = `₹${flatTotals.tiffinTotal}`;
    if (statMeals) statMeals.textContent = `${flatTotals.totalMeals} total meals in ${MONTH_NAMES[currentMonth - 1]}`;
    if (splitRatesSub) splitRatesSub.textContent = `${MONTH_NAMES[currentMonth - 1]} ${currentYear} • Live Rates: Half ₹${rates.half} • Full ₹${rates.full} • Special ₹${rates.special}`;

    const list = document.getElementById('roommateSplitBarsList');
    const dishesGrid = document.getElementById('popularDishesGrid');
    if (!list) return;

    // Signature caching: skip re-rendering if data hasn't changed
    const analyticsSig = `${currentYear}-${currentMonth}-${flatTotals.tiffinTotal}-${flatTotals.totalMeals}-${ROOMMATES.map(r => r.id + ':' + (r.role || '')).join(',')}-${appState._stateHash || ''}-${rates.half}-${rates.full}-${rates.special}`;
    if (lastAnalyticsSignature === analyticsSig && list.children.length > 0) {
      return;
    }
    lastAnalyticsSignature = analyticsSig;

    // Calculate stats for all roommates and find max spend
    const roommateStats = ROOMMATES.map(r => {
      const stats = getRoommateMonthlyStats(r.id);
      const shareOfTotal = flatTotals.tiffinTotal > 0 ? ((stats.tiffinTotal / flatTotals.tiffinTotal) * 100).toFixed(1) : 0;
      return { r, stats, shareOfTotal };
    });

    const maxSpend = Math.max(...roommateStats.map(item => item.stats.tiffinTotal), 1);

    let splitHtml = '';
    roommateStats.forEach(({ r, stats, shareOfTotal }) => {
      const relativePct = stats.tiffinTotal > 0 ? Math.min(100, Math.max(10, Math.round((stats.tiffinTotal / maxSpend) * 100))) : 0;
      const fName = getFirstName(r.name);
      const isRoomAdmin = r.role === 'admin';

      splitHtml += `
        <div class="split-row-item">
          <div class="split-row-header">
            <div class="split-person-details">
              <div class="roommate-avatar" style="width:30px; height:30px; overflow:hidden; display:flex; align-items:center; justify-content:center; background:none;">${getCartoonAvatarSvg(r.id || r.name, 30)}</div>
              <div class="roommate-name-wrap">
                <strong style="font-size:0.95rem">${escapeHtml(fName)}</strong>
                ${isRoomAdmin ? '<span class="admin-crown-badge" title="Flat Admin">👑</span>' : ''}
              </div>
            </div>
            <div class="split-amount-wrap">
              <span class="split-share-pct" title="${shareOfTotal}% of flat total">${relativePct}%</span>
              <span class="split-cost">₹${stats.tiffinTotal}</span>
            </div>
          </div>
          <div class="split-bar-track">
            <div class="split-bar-fill" style="width:${relativePct}%; background:${r.avatarColor}"></div>
          </div>
          <div class="split-actions-sub">
            <span>${stats.halfCount} Half (₹${stats.halfCount * rates.half}) • ${stats.fullCount} Full (₹${stats.fullCount * rates.full})${stats.specialCount ? ` • ${stats.specialCount} Special (₹${stats.specialCount * rates.special})` : ''}</span>
            <span style="font-family:var(--font-mono); font-weight:700;">${stats.totalMeals} Meals</span>
          </div>
        </div>
      `;
    });
    list.innerHTML = splitHtml;

    // Popular Dishes Counter
    const dishCounts = {};
    for (let d = 1; d <= CONFIG.daysInMonth; d++) {
      const sabzi = (appState.days[d]?.sabzi || '').trim();
      if (sabzi) {
        dishCounts[sabzi] = (dishCounts[sabzi] || 0) + 1;
      }
    }

    if (dishesGrid) {
      const sortedDishes = Object.entries(dishCounts).sort((a, b) => b[1] - a[1]);
      if (sortedDishes.length === 0) {
        dishesGrid.innerHTML = '<p class="helper-text">No sabzis recorded yet. Start logging dishes in Daily Logger!</p>';
      } else {
        let dishesHtml = '';
        sortedDishes.forEach(([dish, count]) => {
          dishesHtml += `
            <div class="dish-tile">
              <span class="dish-tile-name">${escapeHtml(dish)}</span>
              <span class="dish-tile-count">${count} day${count === 1 ? '' : 's'} cooked</span>
            </div>
          `;
        });
        dishesGrid.innerHTML = dishesHtml;
      }
    }
  }

  // Helper: Build NPCI-Compliant Universal UPI Deep Link URI
  // Compatible with PhonePe, Paytm, Google Pay, BHIM, and Cred
  function buildUpiUri(provider, roommateName, amount) {
    const rawUpi = (provider && provider.upi ? provider.upi : (CONFIG.defaultProvider?.upi || '')).trim();
    if (!rawUpi) return '';

    // Payee VPA: trim whitespace.
    // Critical: Keep literal '@' - NEVER encode as '%40' because PhonePe/Paytm regex parser breaks on '%40'
    const pa = rawUpi.replace(/\s+/g, '');

    // Payee Name: clean alphanumeric and spaces, max 50 chars
    let rawName = (provider && provider.name ? provider.name : (CONFIG.defaultProvider?.name || 'Tiffin Provider')).trim();
    let cleanName = rawName.replace(/[^a-zA-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleanName) cleanName = 'Tiffin Provider';
    if (cleanName.length > 50) cleanName = cleanName.substring(0, 50);
    const pn = encodeURIComponent(cleanName);

    // Transaction Note: alphanumeric and spaces ONLY, max 50 chars
    // Strictly NO hyphens, brackets, or special symbols (PhonePe & BHIM reject these with "could not fetch details")
    const cleanRoommate = (roommateName || 'Roommate').replace(/[^a-zA-Z0-9 ]/g, ' ').trim();
    const monthShort = (MONTH_SHORTS && MONTH_SHORTS[currentMonth - 1]) ? MONTH_SHORTS[currentMonth - 1] : 'Month';
    let cleanNote = `Tiffin ${monthShort} ${currentYear} ${cleanRoommate}`.replace(/[^a-zA-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleanNote.length > 50) cleanNote = cleanNote.substring(0, 50);
    const tn = encodeURIComponent(cleanNote);

    // Amount: positive decimal formatted to exactly 2 decimal places (e.g. 1800.00)
    // If <= 0 or not numeric, omit am= per NPCI specification so user can enter amount in UPI app
    const numAmount = Number(amount);
    const hasValidAmount = !isNaN(numAmount) && numAmount > 0;

    let uri = `upi://pay?pa=${pa}&pn=${pn}`;
    if (hasValidAmount) {
      uri += `&am=${numAmount.toFixed(2)}`;
    }
    uri += `&tn=${tn}&cu=INR`;

    return uri;
  }

  // 5. UPI Direct Settlement Render
  function renderUpiSettlement() {
    const roommateSelect = document.getElementById('upiRoommateSelect');
    if (!roommateSelect) return;

    if (!selectedUpiRoommate && ROOMMATES.length > 0) {
      selectedUpiRoommate = ROOMMATES[0].id;
    }

    if (roommateSelect.options.length === 0 || roommateSelect.options.length !== ROOMMATES.length) {
      roommateSelect.innerHTML = '';
      ROOMMATES.forEach(r => {
        const opt = document.createElement('option');
        opt.value = r.id;
        opt.textContent = r.role === 'admin' ? `👑 ${getFirstName(r.name)}` : getFirstName(r.name);
        roommateSelect.appendChild(opt);
      });
      roommateSelect.value = selectedUpiRoommate || (ROOMMATES[0] ? ROOMMATES[0].id : '');
    }

    const provider = appState.provider && appState.provider.upi 
      ? appState.provider 
      : (CONFIG.defaultProvider || { name: 'Sandhya Tiwari', upi: 'sandhyatiwari0205@oksbi', phone: '' });

    // Display cook details
    const nameDisplay = document.getElementById('upiCookNameDisplay');
    const vpaDisplay = document.getElementById('upiCookVpaDisplay');
    const phoneDisplay = document.getElementById('upiCookPhoneDisplay');
    if (nameDisplay) nameDisplay.textContent = provider.name || 'Sandhya Tiwari';
    if (vpaDisplay) vpaDisplay.textContent = provider.upi || 'sandhyatiwari0205@oksbi';
    if (phoneDisplay) phoneDisplay.textContent = provider.phone ? `Mobile: ${provider.phone}` : 'Tiffin & Mess Provider';

    const roommateObj = ROOMMATES.find(r => r.id === selectedUpiRoommate) || ROOMMATES[0];
    if (!roommateObj) {
      const displayAmount = document.getElementById('upiDisplayAmount');
      if (displayAmount) displayAmount.textContent = '0';
      return;
    }
    const stats = getRoommateMonthlyStats(roommateObj.id);
    const amountToPay = (customUpiAmount !== null) ? customUpiAmount : stats.tiffinTotal;

    const displayAmount = document.getElementById('upiDisplayAmount');
    if (displayAmount) displayAmount.textContent = amountToPay;

    const fName = getFirstName(roommateObj.name);
    const amountNote = document.getElementById('upiAmountNote');
    if (amountNote) {
      amountNote.textContent = customUpiAmount !== null 
        ? `Custom payment entered for ${fName}`
        : `${fName}'s ${MONTH_NAMES[currentMonth - 1]} bill (${stats.totalMeals} meals)`;
    }

    // Dynamic NPCI-Compliant UPI Deep Link
    const upiUri = buildUpiUri(provider, fName, amountToPay);

    const payLink = document.getElementById('upiDirectPayLink');
    if (payLink) payLink.href = upiUri || '#';

    // Dynamic QR Code Rendering
    const qrContainer = document.getElementById('upiQrCodeContainer');
    if (qrContainer && window.QRCode) {
      if (!upiUri) {
        qrContainer.innerHTML = `<div style="font-size:0.75rem; color:#94a3b8; text-align:center; padding:20px 10px;">Configure Cook UPI ID in Settings</div>`;
      } else {
        try {
          const svg = window.QRCode.generateSVG(upiUri, {
            size: 190,
            margin: 1,
            color: '#090e17',
            background: '#ffffff'
          });
          qrContainer.innerHTML = svg;
        } catch (err) {
          qrContainer.innerHTML = `<span style="font-size:0.75rem; color:#f43f5e">QR code generator error</span>`;
        }
      }
    }
  }

  // 6. Amul Milk Tracker Render
  function renderAmulTracker() {
    const dayData = appState.days[selectedDay];
    if (!dayData) return;

    if (!appState.amulMembers || !Array.isArray(appState.amulMembers) || appState.amulMembers.length === 0) {
      appState.amulMembers = (ROOMMATES.length > 0 ? ROOMMATES.map(r => r.id) : []);
    }
    const members = appState.amulMembers;

    const rates = getRates();
    const amulBadge = document.getElementById('amulPriceBadge');
    if (amulBadge) amulBadge.textContent = `₹${rates.amulPacket || 35} / packet`;

    const amulDayLabel = document.getElementById('amulCurrentDayLabel');
    if (amulDayLabel) amulDayLabel.textContent = dayData.dateShort;

    const formatRupees = (val) => (val % 1 === 0 ? `₹${val}` : `₹${val.toFixed(1)}`);
    const formatPkts = (val) => (val % 1 === 0 ? `${val} pkt` : `${val.toFixed(1)} pkt`);

    // 1. Relative Bar Graph (Replacing old summary cards)
    let grandTotalPackets = 0;
    let grandTotalCost = 0;

    const memberStatsList = members.map(personId => {
      const stats = getRoommateMonthlyStats(personId);
      grandTotalPackets += stats.milkPackets;
      grandTotalCost += stats.milkTotal;
      const roommateObj = ROOMMATES.find(r => r.id === personId) || {
        id: personId,
        name: capitalize(personId),
        avatarColor: '#00d4ff'
      };
      return { personId, r: roommateObj, stats };
    });

    const maxMilkCost = Math.max(...memberStatsList.map(item => item.stats.milkTotal), 1);

    const amulBarsList = document.getElementById('amulSplitBarsList');
    const dailyGrid = document.getElementById('amulOptionsGrid');
    const theadRow = document.getElementById('amulTableHeadRow');
    const tbody = document.getElementById('amulTableBody');
    const tfoot = document.getElementById('amulTableFooter');

    // Signature caching to avoid redundant DOM tearing
    const amulSig = `${currentYear}-${currentMonth}-${selectedDay}-${members.join(',')}-${rates.amulPacket || 35}-${grandTotalPackets}-${grandTotalCost}-${JSON.stringify(dayData.amul || {})}`;
    const amulTab = document.getElementById('amulSplitBarsList');
    if (amulTab && amulTab.dataset.lastSig === amulSig && tbody && tbody.children.length > 0) {
      return;
    }
    if (amulTab) amulTab.dataset.lastSig = amulSig;

    if (amulBarsList) {
      let barsHtml = '';
      memberStatsList.forEach(({ personId, r, stats }) => {
        const relativePct = stats.milkTotal > 0 ? Math.min(100, Math.max(10, Math.round((stats.milkTotal / maxMilkCost) * 100))) : 0;
        const displayName = getFirstName(r.name);

        barsHtml += `
          <div class="split-row-item">
            <div class="split-row-header">
              <div class="split-person-details">
                <div class="roommate-avatar" style="width:30px; height:30px; overflow:hidden; display:flex; align-items:center; justify-content:center; background:none;">${getCartoonAvatarSvg(personId || r.name, 30)}</div>
                <strong style="font-size:0.95rem">${escapeHtml(displayName)}</strong>
                ${members.length > 1 ? `<button class="amul-remove-btn" data-person="${personId}" title="Remove ${escapeHtml(displayName)} from Amul Tracker" style="margin-left:8px; cursor:pointer; background:none; border:none; color:var(--text-dim); font-size:0.8rem; line-height:1; padding:2px 4px;">✕</button>` : ''}
              </div>
              <div class="split-amount-wrap">
                <span class="split-share-pct">${relativePct}%</span>
                <span class="split-cost">${formatRupees(stats.milkTotal)}</span>
              </div>
            </div>
            <div class="split-bar-track">
              <div class="split-bar-fill" style="width:${relativePct}%; background:${r.avatarColor}"></div>
            </div>
            <div class="split-actions-sub">
              <span>${stats.milkPackets} packet${stats.milkPackets === 1 ? '' : 's'} (${stats.milkPackets} × ₹${rates.amulPacket || 35})</span>
              <span style="font-family:var(--font-mono); font-weight:700;">${formatRupees(stats.milkTotal)}</span>
            </div>
          </div>
        `;
      });
      amulBarsList.innerHTML = barsHtml;
    }

    // 2. Dynamic Daily Quick Logging Grid
    if (dailyGrid) {
      let dailyHtml = '';
      members.forEach(personId => {
        const displayName = getFirstName(ROOMMATES.find(r => r.id === personId)?.name || personId);
        const curVal = Number(dayData.amul?.[personId]) || 0;

        dailyHtml += `
          <div class="amul-person-box">
            <div class="amul-person-header">
              <span class="stepper-name">${escapeHtml(displayName)}</span>
              <span class="amul-current-selected">${curVal ? `${curVal} pkt` : '0 pkt'}</span>
            </div>
            <div class="amul-pill-group" data-person="${personId}">
              <button class="amul-pill-btn ${curVal === 0 ? 'active' : ''}" data-qty="0">Off</button>
              <button class="amul-pill-btn ${curVal === 0.5 ? 'active' : ''}" data-qty="0.5">0.5</button>
              <button class="amul-pill-btn ${curVal === 1 ? 'active' : ''}" data-qty="1">1</button>
              <button class="amul-pill-btn ${curVal === 2 ? 'active' : ''}" data-qty="2">2</button>
            </div>
          </div>
        `;
      });
      dailyGrid.innerHTML = dailyHtml;
    }

    // 3. Dynamic Table Header
    if (theadRow) {
      let headHtml = `<th class="th-sticky th-date">Date</th>`;
      members.forEach(personId => {
        const displayName = getFirstName(ROOMMATES.find(r => r.id === personId)?.name || personId);
        headHtml += `<th>${displayName} (Pkt)</th>`;
      });
      headHtml += `<th>Day Total</th>`;
      theadRow.innerHTML = headHtml;
    }

    // 4. Dynamic Table Body
    if (tbody) {
      const pktRate = Number(rates.amulPacket) || 35;
      let tbodyHtml = '';

      for (let d = 1; d <= CONFIG.daysInMonth; d++) {
        const dData = appState.days[d];
        let dayTotalPkts = 0;
        const isSelDay = (d === selectedDay);

        let cellsHtml = `<td class="td-sticky-date"><span class="td-sticky-cell-content">${escapeHtml(dData.dateShort)}</span></td>`;

        members.forEach(personId => {
          const pkt = Number(dData?.amul?.[personId]) || 0;
          dayTotalPkts += pkt;
          cellsHtml += `
            <td class="cell-interactive ${pkt > 0 ? 'val-special' : 'val-off'} cell-amul-interactive" data-day="${d}" data-person="${personId}" title="Click to cycle: Off -> 0.5 -> 1 -> 2 -> Off">
              ${pkt ? `${pkt} pkt` : '-'}
            </td>
          `;
        });

        const dayCost = dayTotalPkts * pktRate;
        cellsHtml += `
          <td style="font-family:var(--font-mono); font-weight:700; color:${dayCost > 0 ? 'var(--cyan)' : 'var(--text-dim)'}">
            ${dayCost > 0 ? formatRupees(dayCost) : '-'}
          </td>
        `;

        tbodyHtml += `<tr ${isSelDay ? 'style="background-color:rgba(6, 182, 212, 0.12);"' : ''}>${cellsHtml}</tr>`;
      }
      tbody.innerHTML = tbodyHtml;

      // 5. Dynamic Table Footer (Contributions visible at bottom of table)
      if (tfoot) {
        let pktsRowHtml = `<td class="td-sticky-date" style="font-weight:700;"><span class="td-sticky-cell-content">Total Pkts</span></td>`;
        let costRowHtml = `<td class="td-sticky-date" style="font-weight:800; border-top:1px dashed rgba(255,255,255,0.15); color:var(--text-main);"><span class="td-sticky-cell-content">Total Bill</span></td>`;

        members.forEach(personId => {
          const stats = getRoommateMonthlyStats(personId);
          pktsRowHtml += `<td style="font-family:var(--font-mono); font-weight:700;">${stats.milkPackets} pkt</td>`;
          costRowHtml += `<td style="font-family:var(--font-mono); font-weight:800; color:var(--cyan); border-top:1px dashed rgba(255,255,255,0.15);">${formatRupees(stats.milkTotal)}</td>`;
        });

        pktsRowHtml += `<td style="font-family:var(--font-mono); font-weight:800; color:var(--text-main);">${grandTotalPackets} pkt</td>`;
        costRowHtml += `<td style="font-family:var(--font-mono); font-weight:800; color:var(--emerald); border-top:1px dashed rgba(255,255,255,0.15);">${formatRupees(grandTotalCost)}</td>`;

        tfoot.innerHTML = `<tr>${pktsRowHtml}</tr><tr>${costRowHtml}</tr>`;
      }

      // Cell Click to Cycle: Event Delegation on tbody ONCE
      if (!tbody.dataset.eventsBound) {
        tbody.dataset.eventsBound = 'true';
        tbody.addEventListener('click', (e) => {
          const cell = e.target.closest('.cell-amul-interactive');
          if (!cell) return;
          triggerHaptic();
          const d = parseInt(cell.getAttribute('data-day'));
          const p = cell.getAttribute('data-person');
          const cur = Number(appState.days[d]?.amul?.[p]) || 0;
          let next = 0;
          if (cur === 0) next = 0.5;
          else if (cur === 0.5) next = 1;
          else if (cur === 1) next = 2;
          else next = 0;

          if (!appState.days[d].amul) appState.days[d].amul = {};
          appState.days[d].amul[p] = next;
          logActivity(SyncEngine.identity, 'Milk Packets', `${capitalize(p)}: ${next} pkt (Day ${d})`);
          persistAndBroadcast({
            type: 'amul_update',
            year: currentYear,
            month: currentMonth,
            day: d,
            person: p,
            value: next
          });
          renderAmulTracker();
        });
      }
    }
  }

  // 7. Share & WhatsApp Summary Generation
  function generateWhatsAppSummaryText() {
    const totals = getFlatTotals();
    const rates = getRates();
    const provider = appState.provider || CONFIG.defaultProvider;
    const mNameUpper = MONTH_NAMES[currentMonth - 1].toUpperCase();

    let text = `🍛 *TIFFIN EXPENSE SUMMARY - ${mNameUpper} ${currentYear}*\n`;
    text += `Flat Tiffin Ledger • Cook: ${provider.name}\n`;
    text += `Rate: Half ₹${rates.half} | Full ₹${rates.full} | Special ₹${rates.special}\n`;
    text += `──────────────────────\n`;

    ROOMMATES.forEach(r => {
      const stats = getRoommateMonthlyStats(r.id);
      text += `*${r.name}*: ₹${stats.tiffinTotal}\n`;
      text += `  └ ${stats.halfCount} Half, ${stats.fullCount} Full${stats.specialCount ? `, ${stats.specialCount} Special` : ''} (${stats.totalMeals} meals)\n`;
    });

    text += `──────────────────────\n`;
    text += `💰 *TOTAL EXPENSE: ₹${totals.tiffinTotal}* (${totals.totalMeals} meals)\n`;
    text += `👩‍🍳 *UPI Payee:* ${provider.name}\n`;
    text += `📲 *UPI ID:* \`${provider.upi}\`\n\n`;
    text += `Please settle directly via UPI with your name in note!`;

    return text;
  }

  function renderExportView() {
    const shareUrlInput = document.getElementById('shareUrlDisplay');
    if (shareUrlInput) {
      shareUrlInput.value = 'https://github.com/anjanpatel2010/Tiffin-Tracker';
    }

    const waPre = document.getElementById('waSummaryText');
    if (waPre) {
      waPre.textContent = generateWhatsAppSummaryText();
    }
  }

  function renderAuditLog() {
    const container = document.getElementById('auditLogList');
    if (!container) return;

    const logs = appState.auditLog || [];
    if (logs.length === 0) {
      if (container.dataset.lastSig !== 'empty') {
        container.dataset.lastSig = 'empty';
        container.innerHTML = '<p class="helper-text">No activity recorded yet.</p>';
      }
      return;
    }

    const latestTime = logs[0]?.timeFormatted || '';
    const logSig = `${logs.length}-${latestTime}`;
    if (container.dataset.lastSig === logSig && container.children.length > 0) {
      return;
    }
    container.dataset.lastSig = logSig;

    let auditHtml = '';
    logs.slice(0, 50).forEach(log => {
      auditHtml += `
        <div class="audit-log-item">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <span class="audit-author">${escapeHtml(log.author)}</span>
            <span class="audit-time">${escapeHtml(log.timeFormatted || '')}</span>
          </div>
          <div style="font-weight:600; color:var(--text-main); font-size:0.75rem;">${escapeHtml(log.action)}</div>
          <div style="color:var(--text-muted); font-size:0.7rem;">${escapeHtml(log.details)}</div>
        </div>
      `;
    });
    container.innerHTML = auditHtml;
  }

  // Master Render Coordinator (Debounced with requestAnimationFrame for Zero-Flicker)
  let renderAllPending = false;
  function renderAll() {
    if (renderAllPending) return;
    renderAllPending = true;
    requestAnimationFrame(() => {
      renderAllPending = false;
      renderDailyLogger();
      renderMasterSheet();
      renderAnalytics();
      renderUpiSettlement();
      renderAmulTracker();
      renderExportView();
      renderAuditLog();
    });
  }

  // ==========================================================================
  // UI INTERACTIVITY & EVENT HANDLERS
  // ==========================================================================

  function switchTab(target) {
    document.querySelectorAll('.nav-tab').forEach(t => {
      t.classList.toggle('active', t.getAttribute('data-tab') === target);
    });
    document.querySelectorAll('.m-nav-tab').forEach(t => {
      t.classList.toggle('active', t.getAttribute('data-tab') === target);
    });
    document.querySelectorAll('.view-panel').forEach(panel => {
      panel.classList.toggle('active', panel.id === `view-${target}`);
    });
    window.scrollTo(0, 0);
  }

  function handleUrlHash() {
    const raw = (window.location.hash || '').replace('#', '').trim();
    if (!raw) return;
    if (raw === 'polls' || raw.startsWith('poll/')) {
      const pollId = raw.startsWith('poll/') ? raw.slice(5) : null;
      if (typeof openPollsModal === 'function') {
        openPollsModal(pollId);
      }
      return;
    }
    if (raw === 'month-modal') {
      const modal = document.getElementById('monthPickerModal');
      if (modal) {
        modalDisplayedYear = currentYear;
        const yearDisplay = document.getElementById('pickerYearVal');
        const monthsGrid = document.getElementById('monthsPickerGrid');
        if (yearDisplay) yearDisplay.textContent = modalDisplayedYear;
        if (monthsGrid) {
          monthsGrid.innerHTML = '';
          MONTH_SHORTS.forEach((shortName, idx) => {
            const mNum = idx + 1;
            const btn = document.createElement('button');
            btn.className = 'month-select-btn';
            if (modalDisplayedYear === currentYear && mNum === currentMonth) btn.classList.add('active');
            btn.textContent = shortName;
            btn.addEventListener('click', () => {
              triggerHaptic();
              switchMonth(modalDisplayedYear, mNum);
              modal.classList.remove('active');
            });
            monthsGrid.appendChild(btn);
          });
        }
        modal.classList.add('active');
      }
      return;
    }
    const clean = raw.replace('view-', '');
    if (['logger', 'sheet', 'split', 'upi', 'amul'].includes(clean)) {
      switchTab(clean);
    }
  }

  function setupNavigation() {
    const tabs = document.querySelectorAll('.nav-tab, .m-nav-tab');
    tabs.forEach(tab => {
      tab.addEventListener('click', () => {
        triggerHaptic();
        const target = tab.getAttribute('data-tab');
        switchTab(target);
      });
    });

    window.addEventListener('hashchange', handleUrlHash);
    handleUrlHash();

    const settingsNotifBtn = document.getElementById('settingsNotificationBtn');
    if (settingsNotifBtn) {
      settingsNotifBtn.addEventListener('click', () => {
        triggerHaptic();
        NotificationManager.requestPermission(true);
      });
    }
  }

  function setupDateControls() {
    const prevBtn = document.getElementById('prevDayBtn');
    const nextBtn = document.getElementById('nextDayBtn');
    const jumpTodayBtn = document.getElementById('jumpTodayBtn');
    const daySelect = document.getElementById('daySelectInput');
    const sheetJumpTodayBtn = document.getElementById('sheetJumpTodayBtn');

    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        triggerHaptic();
        if (selectedDay > 1) {
          selectedDay--;
          renderAll();
        } else {
          // Rollover to previous month's last day
          let prevY = currentYear;
          let prevM = currentMonth - 1;
          if (prevM < 1) { prevM = 12; prevY--; }
          switchMonth(prevY, prevM);
          selectedDay = CONFIG.daysInMonth;
          renderAll();
        }
      });
    }

    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        triggerHaptic();
        if (selectedDay < CONFIG.daysInMonth) {
          selectedDay++;
          renderAll();
        } else {
          // Rollover to next month's Day 1
          let nextY = currentYear;
          let nextM = currentMonth + 1;
          if (nextM > 12) { nextM = 1; nextY++; }
          switchMonth(nextY, nextM);
          selectedDay = 1;
          renderAll();
        }
      });
    }

    if (jumpTodayBtn) {
      jumpTodayBtn.addEventListener('click', () => {
        triggerHaptic();
        const d = new Date();
        const realY = d.getFullYear();
        const realM = d.getMonth() + 1;
        if (currentYear !== realY || currentMonth !== realM) {
          switchMonth(realY, realM);
        } else {
          selectedDay = CONFIG.todayDay;
          renderAll();
        }
        showToast(`Jumped to Today (Day ${d.getDate()} ${MONTH_SHORTS[realM - 1]})`);
      });
    }

    if (sheetJumpTodayBtn) {
      sheetJumpTodayBtn.addEventListener('click', () => {
        triggerHaptic();
        const d = new Date();
        const realY = d.getFullYear();
        const realM = d.getMonth() + 1;
        if (currentYear !== realY || currentMonth !== realM) {
          switchMonth(realY, realM);
        } else {
          selectedDay = CONFIG.todayDay;
          renderAll();
        }
        const row = document.querySelector('.row-today');
        if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }

    if (daySelect) {
      daySelect.addEventListener('change', (e) => {
        selectedDay = parseInt(e.target.value);
        renderAll();
      });
    }
  }

  function setupSabziControls() {
    const sabziInput = document.getElementById('sabziInput');
    const clearBtn = document.getElementById('clearSabziBtn');

    let debounceTimer = null;
    if (sabziInput) {
      sabziInput.addEventListener('input', (e) => {
        const timestamp = Date.now();
        appState.days[selectedDay].sabzi = e.target.value;
        appState.days[selectedDay].sabziUpdatedAt = timestamp;
        saveStateToStorage(appState);
        renderMasterSheet();

        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          logActivity(SyncEngine.identity, 'Sabzi Update', `Day ${selectedDay} dish set to "${e.target.value}"`);
          queueSabziPushNotification(e.target.value, selectedDay);
          SyncEngine.broadcast({
            type: 'sabzi_update',
            year: currentYear,
            month: currentMonth,
            day: selectedDay,
            sabzi: e.target.value,
            timestamp: timestamp
          });
        }, 400);
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        triggerHaptic();
        const clearDishAction = () => {
          const timestamp = Date.now();
          appState.days[selectedDay].sabzi = '';
          appState.days[selectedDay].sabziUpdatedAt = timestamp;
          if (sabziInput) sabziInput.value = '';
          renderDailyLogger();
          renderMasterSheet();
          logActivity(SyncEngine.identity, 'Cleared Sabzi', `Day ${selectedDay}`);
          persistAndBroadcast({
            type: 'sabzi_update',
            year: currentYear,
            month: currentMonth,
            day: selectedDay,
            sabzi: '',
            timestamp: timestamp
          });
        };

        if (isDayLocked(currentYear, currentMonth, selectedDay)) {
          requireAdminPassword(
            () => {
              unlockDayForSession(currentYear, currentMonth, selectedDay);
              clearDishAction();
              showToast('Admin override: Dish cleared', 'success');
            },
            '🔒 Day Locked',
            `Clearing Day ${selectedDay} dish requires the Admin Password.`
          );
        } else {
          clearDishAction();
        }
      });
    }

    // Change / Edit dish button on banner
    const editBannerBtn = document.getElementById('editSabziBannerBtn');
    if (editBannerBtn) {
      editBannerBtn.addEventListener('click', () => {
        triggerHaptic();
        const openDishEditor = () => {
          const banner = document.getElementById('sabziDisplayBanner');
          const inputRow = document.getElementById('sabziInputRow');
          if (banner) banner.style.display = 'none';
          if (inputRow) inputRow.style.display = 'flex';
          if (sabziInput) sabziInput.focus();
        };

        if (isDayLocked(currentYear, currentMonth, selectedDay)) {
          requireAdminPassword(
            () => {
              unlockDayForSession(currentYear, currentMonth, selectedDay);
              openDishEditor();
              showToast('Admin override: Dish unlocked', 'success');
            },
            '🔒 Day Locked',
            `Modifying Day ${selectedDay} dish requires the Admin Password.`
          );
        } else {
          openDishEditor();
        }
      });
    }
  }

  function setupFastActions() {
    const clearTodayBtn = document.getElementById('clearTodayMealsBtn');

    if (clearTodayBtn) {
      clearTodayBtn.addEventListener('click', () => {
        triggerHaptic();
        requireAdminPassword(() => {
          const timestamp = Date.now();
          appState.days[selectedDay].sabzi = '';
          appState.days[selectedDay].sabziUpdatedAt = timestamp;
          if (!appState.days[selectedDay].mealTimestamps) {
            appState.days[selectedDay].mealTimestamps = {};
          }
          ROOMMATES.forEach(r => {
            if (appState.days[selectedDay].meals && appState.days[selectedDay].meals[r.id]) {
              appState.days[selectedDay].meals[r.id] = { lunch: '', dinner: '' };
              appState.days[selectedDay].mealTimestamps[`${r.id}_lunch`] = timestamp;
              appState.days[selectedDay].mealTimestamps[`${r.id}_dinner`] = timestamp;
            }
          });
          logActivity(SyncEngine.identity, 'Admin Action', `Reset meals for Day ${selectedDay}`);
          persistAndBroadcast({
            type: 'day_reset',
            year: currentYear,
            month: currentMonth,
            day: selectedDay,
            timestamp: timestamp
          });
          showToast(`Meals for Day ${selectedDay} reset to Off`);
        });
      });
    }

    function handleMonthReset() {
      triggerHaptic();
      requireAdminPassword(() => {
        const cleanState = getDefaultDataForMonth(currentYear, currentMonth);
        cleanState.rates = { ...appState.rates };
        cleanState.provider = { ...appState.provider };
        cleanState.amulMembers = [...(appState.amulMembers || (ROOMMATES.length > 0 ? ROOMMATES.map(r => r.id) : []))];
        appState = cleanState;

        logActivity(SyncEngine.identity, 'Admin Action', `Hard Reset: Erased month ledger for ${MONTH_NAMES[currentMonth - 1]} ${currentYear}`);
        persistAndBroadcast({
          type: 'month_reset',
          year: currentYear,
          month: currentMonth
        });
        showToast(`💥 Month ledger for ${MONTH_NAMES[currentMonth - 1]} ${currentYear} has been reset!`);
      });
    }

    const settingsResetMonthBtn = document.getElementById('settingsResetMonthBtn');
    if (settingsResetMonthBtn) {
      settingsResetMonthBtn.addEventListener('click', () => {
        const modal = document.getElementById('settingsModal');
        if (modal) modal.classList.remove('active');
        handleMonthReset();
      });
    }
  }

  function setupUpiControls() {
    const select = document.getElementById('upiRoommateSelect');
    const copyUpiId = document.getElementById('cookUpiIdCopy');
    const copyLinkBtn = document.getElementById('copyUpiLinkBtn');
    const editCustomBtn = document.getElementById('editCustomAmountBtn');
    const mainPayBtn = document.getElementById('upiDirectPayLink');
    const gpayBtn = document.getElementById('payViaGPayBtn');
    const phonepeBtn = document.getElementById('payViaPhonePeBtn');
    const paytmBtn = document.getElementById('payViaPaytmBtn');

    if (select) {
      select.addEventListener('change', (e) => {
        selectedUpiRoommate = e.target.value;
        customUpiAmount = null;
        renderUpiSettlement();
      });
    }

    const triggerUpiLaunch = (targetPackage = 'all') => {
      triggerHaptic();
      const provider = appState.provider && appState.provider.upi 
        ? appState.provider 
        : (CONFIG.defaultProvider || { name: 'Sandhya Tiwari', upi: 'sandhyatiwari0205@oksbi', phone: '' });

      const cleanUpi = (provider && provider.upi ? provider.upi : '').trim();
      if (!cleanUpi) {
        showToast('Please configure Cook UPI ID in Settings first!');
        const settingsModal = document.getElementById('settingsModal');
        if (settingsModal) {
          settingsModal.classList.add('active');
          settingsModal.style.display = 'flex';
          const ratesTab = document.querySelector('.settings-tab-btn[data-subtab="subtab-rates"]');
          if (ratesTab) ratesTab.click();
        }
        return;
      }

      const roommateObj = ROOMMATES.find(r => r.id === selectedUpiRoommate) || ROOMMATES[0];
      const stats = roommateObj ? getRoommateMonthlyStats(roommateObj.id) : { tiffinTotal: 0 };
      const amountToPay = (customUpiAmount !== null) ? customUpiAmount : stats.tiffinTotal;
      const fName = roommateObj ? getFirstName(roommateObj.name) : 'Roommate';

      const upiUri = buildUpiUri(provider, fName, amountToPay);
      if (!upiUri) return;

      if (window.NativeAppInstaller && typeof window.NativeAppInstaller.launchUpi === 'function') {
        window.NativeAppInstaller.launchUpi(upiUri, targetPackage);
      } else if (window.NativeAppInstaller && typeof window.NativeAppInstaller.openExternalUrl === 'function') {
        window.NativeAppInstaller.openExternalUrl(upiUri);
      } else {
        window.location.href = upiUri;
      }
    };

    if (mainPayBtn) {
      mainPayBtn.addEventListener('click', (e) => {
        e.preventDefault();
        triggerUpiLaunch('all');
      });
    }

    if (gpayBtn) {
      gpayBtn.addEventListener('click', (e) => {
        e.preventDefault();
        triggerUpiLaunch('com.google.android.apps.nbu.paisa.user');
      });
    }

    if (phonepeBtn) {
      phonepeBtn.addEventListener('click', (e) => {
        e.preventDefault();
        triggerUpiLaunch('com.phonepe.app');
      });
    }

    if (paytmBtn) {
      paytmBtn.addEventListener('click', (e) => {
        e.preventDefault();
        triggerUpiLaunch('net.one97.paytm');
      });
    }

    if (copyUpiId) {
      copyUpiId.addEventListener('click', () => {
        triggerHaptic();
        const provider = appState.provider && appState.provider.upi 
          ? appState.provider 
          : (CONFIG.defaultProvider || { upi: 'sandhyatiwari0205@oksbi' });
        copyToClipboard(provider.upi);
        showToast(`Copied UPI ID: ${provider.upi}`);
      });
    }

    if (copyLinkBtn) {
      copyLinkBtn.addEventListener('click', () => {
        triggerHaptic();
        const provider = appState.provider && appState.provider.upi 
          ? appState.provider 
          : (CONFIG.defaultProvider || { name: 'Sandhya Tiwari', upi: 'sandhyatiwari0205@oksbi' });
        const roommateObj = ROOMMATES.find(r => r.id === selectedUpiRoommate) || ROOMMATES[0];
        const stats = roommateObj ? getRoommateMonthlyStats(roommateObj.id) : { tiffinTotal: 0 };
        const amountToPay = (customUpiAmount !== null) ? customUpiAmount : stats.tiffinTotal;
        const fName = roommateObj ? getFirstName(roommateObj.name) : 'Roommate';

        const upiUri = buildUpiUri(provider, fName, amountToPay);
        if (upiUri) {
          copyToClipboard(upiUri);
          showToast('Copied universal UPI payment link');
        } else {
          showToast('Please configure Cook UPI ID first');
        }
      });
    }

    if (editCustomBtn) {
      editCustomBtn.addEventListener('click', () => {
        const val = prompt('Enter custom amount in ₹:', document.getElementById('upiDisplayAmount').textContent);
        if (val !== null && !isNaN(val) && Number(val) >= 0) {
          customUpiAmount = Math.round(Number(val));
          renderUpiSettlement();
          showToast(`Custom amount set to ₹${customUpiAmount}`);
        }
      });
    }
  }

  function setupAmulControls() {
    // 1. Delegated click on pill buttons
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('.amul-pill-btn');
      if (!btn) return;
      triggerHaptic();

      const group = btn.closest('.amul-pill-group');
      if (!group) return;
      const person = group.getAttribute('data-person');
      const targetQty = parseFloat(btn.getAttribute('data-qty'));
      const cur = Number(appState.days[selectedDay]?.amul?.[person]) || 0;
      const nextVal = (targetQty === cur && targetQty !== 0) ? 0 : targetQty;

      const timestamp = Date.now();
      if (!appState.days[selectedDay].amul) {
        appState.days[selectedDay].amul = {};
      }
      if (!appState.days[selectedDay].amulTimestamps) {
        appState.days[selectedDay].amulTimestamps = {};
      }
      appState.days[selectedDay].amul[person] = nextVal;
      appState.days[selectedDay].amulTimestamps[person] = timestamp;
      logActivity(SyncEngine.identity, 'Milk Packets', `${capitalize(person)}: ${nextVal} pkt (Day ${selectedDay})`);
      persistAndBroadcast({
        type: 'amul_update',
        year: currentYear,
        month: currentMonth,
        day: selectedDay,
        person: person,
        value: nextVal,
        timestamp: timestamp
      });
      renderAmulTracker();
    });

    // 2. Remove Member from Amul Tracker
    document.addEventListener('click', (e) => {
      const removeBtn = e.target.closest('.amul-remove-btn');
      if (!removeBtn) return;
      triggerHaptic();
      const personId = removeBtn.getAttribute('data-person');
      if (!personId) return;

      if ((appState.amulMembers || []).length <= 1) {
        showToast('At least 1 member must remain in Amul tracker.');
        return;
      }

      appState.amulMembers = (appState.amulMembers || []).filter(p => p !== personId);
      logActivity(SyncEngine.identity, 'Milk Tracker', `Removed ${capitalize(personId)} from Amul Tracker`);
      persistAndBroadcast({
        type: 'amul_members_update',
        members: appState.amulMembers
      });
      showToast(`Removed ${capitalize(personId)} from milk tracker`);
      renderAmulTracker();
    });

    // 3. Add Member Modal controls
    const addMemberBtn = document.getElementById('addAmulMemberBtn');
    const modal = document.getElementById('addAmulMemberModal');
    const closeBtn = document.getElementById('closeAddAmulMemberBtn');
    const memberSelect = document.getElementById('amulMemberSelect');
    const customGroup = document.getElementById('amulCustomNameGroup');
    const customInput = document.getElementById('amulCustomNameInput');
    const confirmBtn = document.getElementById('confirmAddAmulMemberBtn');

    if (addMemberBtn && modal && memberSelect) {
      addMemberBtn.addEventListener('click', () => {
        triggerHaptic();
        const currentMembers = appState.amulMembers || (ROOMMATES.length > 0 ? ROOMMATES.map(r => r.id) : []);
        memberSelect.innerHTML = '';

        ROOMMATES.forEach(r => {
          if (!currentMembers.includes(r.id)) {
            const opt = document.createElement('option');
            opt.value = r.id;
            opt.textContent = getFirstName(r.name);
            memberSelect.appendChild(opt);
          }
        });

        const customOpt = document.createElement('option');
        customOpt.value = 'custom';
        customOpt.textContent = '+ Add Custom Name...';
        memberSelect.appendChild(customOpt);

        if (customGroup) customGroup.style.display = memberSelect.value === 'custom' ? 'block' : 'none';
        if (customInput) customInput.value = '';

        modal.classList.add('active');
      });

      memberSelect.addEventListener('change', () => {
        if (customGroup) {
          customGroup.style.display = memberSelect.value === 'custom' ? 'block' : 'none';
          if (memberSelect.value === 'custom' && customInput) customInput.focus();
        }
      });

      if (closeBtn) {
        closeBtn.addEventListener('click', () => modal.classList.remove('active'));
      }

      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.remove('active');
      });

      if (confirmBtn) {
        confirmBtn.addEventListener('click', () => {
          triggerHaptic();
          let newId = memberSelect.value;
          let displayName = '';

          if (newId === 'custom') {
            const typed = (customInput ? customInput.value : '').trim();
            if (!typed) {
              alert('Please enter a member name');
              return;
            }
            newId = typed.toLowerCase().replace(/[^a-z0-9]/g, '');
            displayName = getFirstName(typed);
          } else {
            displayName = getFirstName(ROOMMATES.find(r => r.id === newId)?.name || newId);
          }

          if (!newId) return;

          if (!appState.amulMembers) appState.amulMembers = (ROOMMATES.length > 0 ? ROOMMATES.map(r => r.id) : []);
          if (appState.amulMembers.includes(newId)) {
            showToast('Member already in Amul tracker');
            modal.classList.remove('active');
            return;
          }

          appState.amulMembers.push(newId);
          logActivity(SyncEngine.identity, 'Added Milk Member', `Added ${displayName} to Amul Tracker`);
          persistAndBroadcast({
            type: 'amul_members_update',
            members: appState.amulMembers
          });
          modal.classList.remove('active');
          showToast(`Added ${displayName} to Amul Milk Tracker!`);
          renderAmulTracker();
        });
      }
    }
  }

  // --- Sheet Column Filter Controls ---
  function setupSheetFilterControls() {
    const chipsContainer = document.getElementById('sheetFilterChips');
    if (chipsContainer) {
      chipsContainer.innerHTML = `
        <button class="sheet-filter-btn ${activeSheetFilter === 'all' ? 'active' : ''}" data-filter="all">All Flatmates</button>
        ${ROOMMATES.map(r => `<button class="sheet-filter-btn ${activeSheetFilter === r.id ? 'active' : ''}" data-filter="${r.id}">${escapeHtml(getFirstName(r.name))}</button>`).join('')}
      `;
    }
    const filterBtns = document.querySelectorAll('#sheetFilterChips .sheet-filter-btn');
    filterBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        triggerHaptic();
        filterBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        activeSheetFilter = btn.getAttribute('data-filter');
        renderMasterSheet();
      });
    });
  }

  // --- Month & Year Picker Controls ---
  let modalDisplayedYear = currentYear;

  function setupMonthControls() {
    const prevBtn = document.getElementById('headerPrevMonthBtn');
    const nextBtn = document.getElementById('headerNextMonthBtn');
    const pickerBtn = document.getElementById('headerMonthPickerBtn');
    const dateStripPickerBtn = document.getElementById('dateStripMonthPickerBtn');
    const sheetPrevBtn = document.getElementById('sheetPrevMonthBtn');
    const sheetNextBtn = document.getElementById('sheetNextMonthBtn');
    const sheetPickerBtn = document.getElementById('sheetMonthPickerBtn');
    const modal = document.getElementById('monthPickerModal');
    const closeBtn = document.getElementById('closeMonthPickerBtn');
    const prevYearBtn = document.getElementById('pickerPrevYearBtn');
    const nextYearBtn = document.getElementById('pickerNextYearBtn');
    const yearDisplay = document.getElementById('pickerYearVal');
    const monthsGrid = document.getElementById('monthsPickerGrid');
    const jumpCurrentBtn = document.getElementById('jumpCurrentRealMonthBtn');

    const handlePrevMonth = () => {
      triggerHaptic();
      let y = currentYear;
      let m = currentMonth - 1;
      if (m < 1) { m = 12; y--; }
      switchMonth(y, m);
    };

    const handleNextMonth = () => {
      triggerHaptic();
      let y = currentYear;
      let m = currentMonth + 1;
      if (m > 12) { m = 1; y++; }
      switchMonth(y, m);
    };

    if (prevBtn) prevBtn.addEventListener('click', handlePrevMonth);
    if (nextBtn) nextBtn.addEventListener('click', handleNextMonth);
    if (sheetPrevBtn) sheetPrevBtn.addEventListener('click', handlePrevMonth);
    if (sheetNextBtn) sheetNextBtn.addEventListener('click', handleNextMonth);

    function renderMonthPickerGrid() {
      if (!yearDisplay || !monthsGrid) return;
      yearDisplay.textContent = modalDisplayedYear;
      monthsGrid.innerHTML = '';

      MONTH_SHORTS.forEach((shortName, idx) => {
        const mNum = idx + 1;
        const btn = document.createElement('button');
        btn.className = 'month-select-btn';
        if (modalDisplayedYear === currentYear && mNum === currentMonth) {
          btn.classList.add('active');
        }
        btn.textContent = shortName;
        btn.addEventListener('click', () => {
          triggerHaptic();
          switchMonth(modalDisplayedYear, mNum);
          if (modal) modal.classList.remove('active');
        });
        monthsGrid.appendChild(btn);
      });
    }

    const openMonthPicker = () => {
      triggerHaptic();
      modalDisplayedYear = currentYear;
      renderMonthPickerGrid();
      if (modal) modal.classList.add('active');
    };

    if (pickerBtn && modal) pickerBtn.addEventListener('click', openMonthPicker);
    if (dateStripPickerBtn && modal) dateStripPickerBtn.addEventListener('click', openMonthPicker);
    if (sheetPickerBtn && modal) sheetPickerBtn.addEventListener('click', openMonthPicker);

    if (closeBtn && modal) {
      closeBtn.addEventListener('click', () => {
        modal.classList.remove('active');
      });
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.remove('active');
      });
    }

    if (prevYearBtn) {
      prevYearBtn.addEventListener('click', () => {
        triggerHaptic();
        modalDisplayedYear--;
        renderMonthPickerGrid();
      });
    }

    if (nextYearBtn) {
      nextYearBtn.addEventListener('click', () => {
        triggerHaptic();
        modalDisplayedYear++;
        renderMonthPickerGrid();
      });
    }

    if (jumpCurrentBtn) {
      jumpCurrentBtn.addEventListener('click', () => {
        triggerHaptic();
        const d = new Date();
        switchMonth(d.getFullYear(), d.getMonth() + 1);
        if (modal) modal.classList.remove('active');
      });
    }
  }

  // --- Settings & Pricing Modal Setup ---
  function setupSettingsControls() {
    const settingsBtn = document.getElementById('headerSettingsBtn');
    const modal = document.getElementById('settingsModal');
    const closeBtn = document.getElementById('closeSettingsBtn');
    const subTabs = document.querySelectorAll('.sub-tab');

    if (settingsBtn && modal) {
      settingsBtn.addEventListener('click', () => {
        triggerHaptic();
        loadSettingsValues();
        renderAuditLog();
        modal.classList.add('active');
      });
    }

    if (closeBtn && modal) {
      closeBtn.addEventListener('click', () => {
        modal.classList.remove('active');
      });
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.remove('active');
      });
    }

    subTabs.forEach(tab => {
      tab.addEventListener('click', () => {
        triggerHaptic();
        const target = tab.getAttribute('data-subtab');
        subTabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        document.querySelectorAll('.subtab-content').forEach(c => {
          c.classList.toggle('active', c.id === `subtab-${target}`);
        });
      });
    });

    // Save Pricing Rates (Only Admin can change)
    const saveRatesBtn = document.getElementById('saveRatesBtn');
    if (saveRatesBtn) {
      saveRatesBtn.addEventListener('click', () => {
        triggerHaptic();
        if (!RoomManager.isAdmin()) {
          showToast('Permission denied: Only Flat Admin can change meal rates.');
          return;
        }

        const half = Number(document.getElementById('rateHalfInput')?.value) || 80;
        const full = Number(document.getElementById('rateFullInput')?.value) || 110;
        const special = Number(document.getElementById('rateSpecialInput')?.value) || 90;
        const amul = Number(document.getElementById('rateAmulInput')?.value) || 35;

        appState.rates = { half, full, special, amulPacket: amul };
        logActivity(SyncEngine.identity, 'Updated Rates', `Half: ₹${half}, Full: ₹${full}, Special: ₹${special}, Milk: ₹${amul}`);
        persistAndBroadcast({
          type: 'rates_updated',
          rates: appState.rates
        });
        showToast('Pricing rates updated & ledger recalculated!');
      });
    }

    // Save Provider Details
    const saveProviderBtn = document.getElementById('saveProviderBtn');
    if (saveProviderBtn) {
      saveProviderBtn.addEventListener('click', () => {
        triggerHaptic();
        const name = document.getElementById('providerNameInput')?.value.trim() || 'Sandhya Tiwari';
        const upi = document.getElementById('providerUpiInput')?.value.trim() || 'sandhyatiwari0205@oksbi';
        const phone = document.getElementById('providerPhoneInput')?.value.trim() || '';

        appState.provider = { name, upi, phone };
        logActivity(SyncEngine.identity, 'Updated Provider', `Payee: ${name} (${upi})`);
        persistAndBroadcast({
          type: 'full_sync',
          state: appState,
          reason: 'Updated provider details'
        });
        showToast('Tiffin provider details updated!');
      });
    }

    // Clear Audit Log
    const clearAuditLogBtn = document.getElementById('clearAuditLogBtn');
    if (clearAuditLogBtn) {
      clearAuditLogBtn.addEventListener('click', () => {
        requireAdminPassword(() => {
          appState.auditLog = [];
          saveStateToStorage(appState);
          renderAuditLog();
          showToast('Audit log cleared');
        });
      });
    }

    // Force App Update & Cache Purge
    const forceUpdateBtn = document.getElementById('forceUpdateAppBtn');
    if (forceUpdateBtn) {
      forceUpdateBtn.addEventListener('click', async () => {
        triggerHaptic();
        showToast('Purging offline cache & fetching newest version...', 'info');
        try {
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map(k => caches.delete(k)));
          }
          if ('serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            for (let reg of regs) {
              await reg.unregister();
            }
          }
        } catch (err) {
          console.warn('Cache purge error:', err);
        }
        setTimeout(() => {
          window.location.reload(true);
        }, 400);
      });
    }
  }

  function loadSettingsValues() {
    const rates = getRates();
    const provider = appState.provider || CONFIG.defaultProvider;

    const rHalf = document.getElementById('rateHalfInput');
    const rFull = document.getElementById('rateFullInput');
    const rSpec = document.getElementById('rateSpecialInput');
    const rAmul = document.getElementById('rateAmulInput');
    const saveRatesBtn = document.getElementById('saveRatesBtn');
    const lockNotice = document.getElementById('pricingAdminLockNotice');
    const adminNameSpan = document.getElementById('pricingAdminNameDisplay');

    if (rHalf) rHalf.value = rates.half;
    if (rFull) rFull.value = rates.full;
    if (rSpec) rSpec.value = rates.special;
    if (rAmul) rAmul.value = rates.amulPacket;

    // Admin permissions check: only admin can modify meal rates or access danger zone
    const isAdmin = RoomManager.isAdmin();
    const adminName = getFirstName(RoomManager.activeRoom?.adminName || 'Admin');

    const dangerTab = document.querySelector('.sub-tab[data-subtab="danger"]');
    if (dangerTab) {
      dangerTab.style.display = isAdmin ? 'flex' : 'none';
    }

    [rHalf, rFull, rSpec, rAmul].forEach(inp => {
      if (inp) {
        inp.disabled = !isAdmin;
        inp.classList.toggle('rate-input-locked', !isAdmin);
      }
    });

    if (lockNotice) {
      lockNotice.style.display = isAdmin ? 'none' : 'flex';
      if (adminNameSpan) adminNameSpan.textContent = adminName;
    }
    if (saveRatesBtn) {
      saveRatesBtn.style.display = isAdmin ? 'inline-flex' : 'none';
    }

    const pName = document.getElementById('providerNameInput');
    const pUpi = document.getElementById('providerUpiInput');
    const pPhone = document.getElementById('providerPhoneInput');

    if (pName) pName.value = provider.name;
    if (pUpi) pUpi.value = provider.upi;
    if (pPhone) pPhone.value = provider.phone || '';

    const idSelect = document.getElementById('settingsIdentitySelect');
    if (idSelect) {
      idSelect.innerHTML = '';
      ROOMMATES.forEach(r => {
        const opt = document.createElement('option');
        opt.value = r.name;
        const fName = getFirstName(r.name);
        opt.textContent = r.role === 'admin' ? `👑 ${fName}` : fName;
        idSelect.appendChild(opt);
      });
      idSelect.value = SyncEngine.identity || (ROOMMATES[0] ? ROOMMATES[0].name : '');
    }
  }

  // --- Password Prompt Modal ("Flower" / Admin Security PIN) ---
  const adminUnlockedDays = new Set();

  function isSameDay(year, month, day) {
    const today = new Date();
    return today.getFullYear() === year &&
           (today.getMonth() + 1) === month &&
           today.getDate() === day;
  }

  function isDayLocked(year, month, day) {
    // 1. Flat Admin NEVER requires a password to edit ANY day (past, today, or future)
    if (typeof RoomManager !== 'undefined' && RoomManager.isAdmin()) return false;
    // 2. Normal user: Today (current day) is always freely editable without password
    if (isSameDay(year, month, day)) return false;
    // 3. Normal user: Unlocked for this session via admin password entry
    const key = `${year}-${month}-${day}`;
    if (adminUnlockedDays.has(key)) return false;
    // 4. Normal user editing ANY other date (past or future) REQUIRES Admin Password
    return true;
  }

  function unlockDayForSession(year, month, day) {
    const key = `${year}-${month}-${day}`;
    adminUnlockedDays.add(key);
  }

  function requireAdminPassword(onSuccess, customTitle, customDesc) {
    // Flat Admin NEVER needs password
    if (typeof RoomManager !== 'undefined' && RoomManager.isAdmin()) {
      if (typeof onSuccess === 'function') onSuccess();
      return;
    }

    pendingPasswordCallback = onSuccess;
    const modal = document.getElementById('passwordPromptModal');
    const input = document.getElementById('adminPasswordInput');
    const err = document.getElementById('passwordErrorMsg');
    const titleEl = modal?.querySelector('.modal-title');
    const descEl = modal?.querySelector('.card-desc');

    if (titleEl) titleEl.textContent = customTitle || 'Admin Password Required';
    if (descEl) descEl.textContent = customDesc || 'Only Flat Admin can edit meals for other dates. Enter Admin Password:';

    if (input) input.value = '';
    if (err) err.style.display = 'none';
    if (modal) modal.classList.add('active');
    if (input) setTimeout(() => input.focus(), 200);
  }

  function setupPasswordPromptControls() {
    const modal = document.getElementById('passwordPromptModal');
    const closeBtn = document.getElementById('closePasswordPromptBtn');
    const confirmBtn = document.getElementById('confirmPasswordBtn');
    const input = document.getElementById('adminPasswordInput');
    const err = document.getElementById('passwordErrorMsg');

    const handleConfirm = () => {
      const entered = (input?.value || '').trim();
      const currentPin = (CONFIG.adminPassword || RoomManager.activeRoom?.adminPin || 'Flower').trim();
      if (entered && entered === currentPin) {
        if (modal) modal.classList.remove('active');
        if (pendingPasswordCallback) {
          const cb = pendingPasswordCallback;
          pendingPasswordCallback = null;
          cb();
        }
      } else {
        if (err) err.style.display = 'block';
        triggerHaptic();
      }
    };

    if (confirmBtn) confirmBtn.addEventListener('click', handleConfirm);
    if (input) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') handleConfirm();
      });
    }

    if (closeBtn && modal) {
      closeBtn.addEventListener('click', () => {
        modal.classList.remove('active');
        pendingPasswordCallback = null;
      });
    }
  }

  // --- Room & Multi-Tenant Group Access Manager ---
  const RoomManager = {
    session: null,
    activeRoom: null,
    pinPromptDismissed: false,

    isAdmin() {
      if (!this.session) return false;
      // 1. Authoritative check against activeRoom roster when loaded
      if (this.activeRoom && Array.isArray(this.activeRoom.members) && this.activeRoom.members.length > 0) {
        const me = this.findMatchingMember(this.activeRoom.members, {
          id: this.session.memberId,
          name: this.session.name,
          phone: this.session.phone
        });
        if (me) {
          const authAdminId = this.activeRoom.adminId || this.activeRoom.members.find(x => x.role === 'admin')?.id;
          const isAuthAdmin = authAdminId ? (me.id === authAdminId) : (me.role === 'admin');
          this.session.role = isAuthAdmin ? 'admin' : 'member';
          return isAuthAdmin;
        }
        return false;
      }

      // 2. Fallback before roster finishes loading
      const myPhone = this.normalizePhone(this.session.phone);
      const adminPhone = this.normalizePhone(this.activeRoom?.adminPhone);
      if (myPhone && adminPhone && myPhone.length >= 10 && myPhone === adminPhone) {
        return true;
      }
      const myName = (this.session.name || '').trim().toLowerCase();
      const adminName = (this.activeRoom?.adminName || '').trim().toLowerCase();
      if (myName && adminName && myName === adminName) {
        return true;
      }
      return this.session.role === 'admin';
    },

    hardResetLocalSession() {
      const keysToRemove = [
        'tiffin_session',
        'tiffin_user_session',
        'tiffin_applicant',
        'tiffin_pending_join_req',
        'tiffin_sync_room',
        'tiffin_my_identity'
      ];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (key.startsWith('tiffin_room_') || key === 'tiffin_pending_join_req' || key === 'tiffin_applicant')) {
          keysToRemove.push(key);
        }
      }
      keysToRemove.forEach(k => {
        try { localStorage.removeItem(k); } catch (e) {}
      });

      this.session = null;
      this.activeRoom = null;
      ROOMMATES = [];

      SyncEngine.setRoomCode('');
      SyncEngine.setIdentity('');

      if (typeof FirebaseSync !== 'undefined' && FirebaseSync.isAvailable) {
        FirebaseSync.unsubscribeRoom();
      }
    },

    normalizePhone(p) {
      return (p || '').toString().replace(/\D/g, '').slice(-10);
    },

    findMatchingMember(members, candidate) {
      if (!Array.isArray(members) || !candidate) return null;
      const cId = (candidate.id || '').trim().toLowerCase();
      const cPhone = this.normalizePhone(candidate.phone);
      const cName = (candidate.name || '').trim().toLowerCase();

      return members.find(m => {
        if (!m) return false;
        const mId = (m.id || '').trim().toLowerCase();
        if (cId && mId && cId === mId) return true;

        const mPhone = this.normalizePhone(m.phone);
        if (cPhone && mPhone && cPhone.length >= 10 && cPhone === mPhone) return true;

        const mName = (m.name || '').trim().toLowerCase();
        if (cName && mName && cName === mName) return true;

        return false;
      }) || null;
    },

    deduplicateMembers(membersList, adminName) {
      if (!Array.isArray(membersList)) return [];

      const cleanAdminFirst = getFirstName(adminName || '').toLowerCase();
      const unique = [];
      const idMap = new Map(); // oldId -> canonicalId

      membersList.forEach(m => {
        if (!m || (!m.name && !m.id)) return;
        const n = (m.name || '').trim().toLowerCase();
        const id = (m.id || '').trim().toLowerCase();
        if ((n === 'admin' || id === 'admin') && membersList.length > 1) {
          return; // Purge dummy admin
        }

        const matchIdx = unique.findIndex(u => this.findMatchingMember([u], m));
        if (matchIdx >= 0) {
          const existing = unique[matchIdx];
          idMap.set(m.id, existing.id);
          existing.role = (existing.role === 'admin' || m.role === 'admin') ? 'admin' : (existing.role || m.role || 'member');
          if (!existing.phone && m.phone) existing.phone = m.phone;
          if (m.name && m.name.length > existing.name.length) existing.name = m.name;
        } else {
          unique.push({ ...m });
        }
      });

      // Migrate meal data and votes for any merged IDs so data is never lost
      if (idMap.size > 0 && typeof appState !== 'undefined' && appState && appState.days) {
        idMap.forEach((canonicalId, oldId) => {
          if (!canonicalId || !oldId || canonicalId === oldId) return;
          for (let d = 1; d <= (CONFIG.daysInMonth || 31); d++) {
            const day = appState.days[d];
            if (day && day.meals && day.meals[oldId]) {
              if (!day.meals[canonicalId]) day.meals[canonicalId] = { lunch: '', dinner: '' };
              if (!day.meals[canonicalId].lunch && day.meals[oldId].lunch) day.meals[canonicalId].lunch = day.meals[oldId].lunch;
              if (!day.meals[canonicalId].dinner && day.meals[oldId].dinner) day.meals[canonicalId].dinner = day.meals[oldId].dinner;
              delete day.meals[oldId];
            }
            if (day && day.amul && day.amul[oldId] !== undefined) {
              if (!day.amul[canonicalId] && day.amul[oldId]) day.amul[canonicalId] = day.amul[oldId];
              delete day.amul[oldId];
            }
          }
        });
      }

      return unique;
    },

    cleanupAdminDuplicates(roomData) {
      if (!roomData || !Array.isArray(roomData.members)) return;
      const adminName = (roomData.adminName || '').trim();

      // 1. Purge dummy "Admin" / "admin" placeholder if real named members exist
      const realNamedMembers = roomData.members.filter(m => {
        const n = (m.name || '').trim().toLowerCase();
        const id = (m.id || '').trim().toLowerCase();
        return n !== 'admin' && id !== 'admin' && n.length > 0;
      });

      if (realNamedMembers.length > 0) {
        roomData.members = roomData.members.filter(m => {
          const n = (m.name || '').trim().toLowerCase();
          const id = (m.id || '').trim().toLowerCase();
          return n !== 'admin' && id !== 'admin';
        });
      }

      // 2. Deduplicate without ever inventing or re-inserting absent users
      roomData.members = this.deduplicateMembers(roomData.members, adminName);

      // 3. Enforce single authoritative Admin role matching roomData.adminId (or adminName/Phone)
      const adminId = roomData.adminId;
      if (adminId) {
        roomData.members.forEach(m => {
          m.role = (m.id === adminId) ? 'admin' : 'member';
        });
      }

      // 4. Strictly purge any kicked or left members from active members list
      if (Array.isArray(roomData.kickedMembers) && roomData.kickedMembers.length > 0) {
        roomData.members = roomData.members.filter(m =>
          m && !roomData.kickedMembers.some(km => this.findMatchingMember([m], km))
        );
      }
      if (Array.isArray(roomData.leftMembers) && roomData.leftMembers.length > 0) {
        roomData.members = roomData.members.filter(m => {
          if (!m) return false;
          const leftRec = roomData.leftMembers.find(lm => this.findMatchingMember([m], lm));
          if (!leftRec) return true;
          const joinedTs = m.joinedAt ? new Date(m.joinedAt).getTime() : 0;
          return Number(leftRec.leftAt || 0) < joinedTs;
        });
      }
    },

    showInAppJoinBanner(memberName, roomCode) {
      // Disabled per user request (keeps UI clean and un-cluttered)
      const banner = document.getElementById('adminJoinNoticeBanner');
      if (banner) banner.style.display = 'none';
    },

    init() {
      // 1. Purge legacy mock data / Alex session if present
      localStorage.removeItem('tiffin_showcase_mock');
      try {
        const rawSession = localStorage.getItem('tiffin_session') || localStorage.getItem('tiffin_user_session');
        if (rawSession) {
          const parsed = JSON.parse(rawSession);
          if (parsed && (parsed.name === 'Alex' || parsed.roomCode === 'TF-FLAT')) {
            this.hardResetLocalSession();
          } else {
            this.session = parsed;
          }
        }
      } catch (e) {
        this.session = null;
      }

      // 2. Check room code and credentials in URL query or hash
      const urlParams = new URLSearchParams(window.location.search);
      const urlRoom = urlParams.get('room') || urlParams.get('join') || (window.location.hash.startsWith('#room=') ? window.location.hash.slice(6) : null);
      const urlPin = urlParams.get('pin');
      const urlPhone = urlParams.get('phone');
      const urlName = urlParams.get('name');

      if (urlRoom && urlPin) {
        // Direct multi-device 1-click sync link (e.g. mobile to PC)
        const cleanRoom = urlRoom.toUpperCase().trim();
        this.enterRoom(cleanRoom, urlPhone || '', urlPin, urlName || 'Admin', true);
        try {
          window.history.replaceState(null, '', window.location.pathname);
        } catch (e) {}
        this.updateHeaderRoomUI();
        return;
      }

      if (urlRoom) {
        const cleanCode = urlRoom.toUpperCase().trim();
        // If user already had a session for a DIFFERENT room, reset so they join this new flat
        if (this.session && this.session.roomCode && this.session.roomCode.toUpperCase() !== cleanCode) {
          this.hardResetLocalSession();
        }

        const codeInput = document.getElementById('gateRoomCode');
        if (codeInput) codeInput.value = cleanCode;

        const banner = document.getElementById('gateInviteBanner');
        const codeSpan = document.getElementById('gateInviteRoomCode');
        if (banner && codeSpan) {
          codeSpan.textContent = cleanCode;
          banner.style.display = 'flex';
        }

        // Connect SyncEngine immediately to this room code
        SyncEngine.setRoomCode(cleanCode);
      }

      // 3. Load active room data or show Gate
      if (this.session && this.session.roomCode && this.session.name) {
        this.session.status = 'approved';
        localStorage.setItem('tiffin_session', JSON.stringify(this.session));
        localStorage.setItem('tiffin_user_session', JSON.stringify(this.session));
        this.loadRoom(this.session.roomCode);
        this.hideGateModal();
        setTimeout(() => showStartupWelcomePrompt(), 600);
      } else {
        this.showGateModal('join');
      }

      this.updateHeaderRoomUI();

      // Ensure window focus, page visibility, and mobile Cordova/Capacitor resume refresh room members from server
      const refreshActiveRoom = () => {
        const code = this.session?.roomCode || this.activeRoom?.code || localStorage.getItem('tiffin_sync_room');
        if (code && typeof FirebaseSync !== 'undefined' && FirebaseSync.fetchRoomFromServer) {
          FirebaseSync.fetchRoomFromServer(code).then(snap => {
            if (snap) handleCloudSyncUpdate(snap);
          }).catch(e => console.warn('[RoomManager] background refresh error:', e));
        }
      };
      window.addEventListener('focus', refreshActiveRoom);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') refreshActiveRoom();
      });
      document.addEventListener('resume', refreshActiveRoom);
    },

    loadRoom(roomCode) {
      const codeKey = roomCode.toUpperCase().trim();
      let roomData = null;
      try {
        const raw = localStorage.getItem(`tiffin_room_${codeKey}`);
        if (raw) roomData = JSON.parse(raw);
      } catch (e) {}

      if (!roomData) {
        roomData = {
          code: codeKey,
          name: this.session?.groupName || 'My Flat',
          adminName: this.session?.role === 'admin' ? this.session.name : 'Admin',
          adminPhone: this.session?.role === 'admin' ? this.session.phone : '',
          adminPin: CONFIG.adminPassword || '',
          requireApproval: true,
          createdAt: new Date().toISOString(),
          members: [],
          pendingRequests: []
        };
      }
      if (roomData.requireApproval === undefined) {
        roomData.requireApproval = true;
      }

      this.activeRoom = roomData;
      if (window.FirebaseBridge) {
        try {
          window.FirebaseBridge.setCustomKey('active_room', codeKey);
          if (this.session && this.session.name) {
            window.FirebaseBridge.setUserId(this.session.name);
          }
        } catch (e) {}
      }
      this.cleanupAdminDuplicates(this.activeRoom);
      this.saveActiveRoom();
      SyncEngine.setRoomCode(codeKey);
      if (typeof FirebaseSync !== 'undefined' && FirebaseSync.isAvailable) {
        FirebaseSync.subscribeRoom(codeKey);
        const cachedFcm = localStorage.getItem('tiffin_fcm_token');
        if (cachedFcm) {
          FirebaseSync.registerFcmToken(cachedFcm);
        }
        if (FirebaseSync.fetchRoomFromServer) {
          FirebaseSync.fetchRoomFromServer(codeKey).then(snap => {
            if (snap) handleCloudSyncUpdate(snap);
          }).catch(e => console.warn('[RoomManager] fetchRoomFromServer in loadRoom:', e));
        }
        if (FirebaseSync.latestSnapshot) {
          handleCloudSyncUpdate(FirebaseSync.latestSnapshot);
        }
      }

      // Synchronize ROOMMATES
      if (FirebaseSync && FirebaseSync.latestSnapshot && FirebaseSync.latestSnapshot.roomData) {
        const snapRoom = FirebaseSync.latestSnapshot.roomData;
        if (Array.isArray(snapRoom.members) && snapRoom.members.length > 0) {
          this.activeRoom.members = snapRoom.members;
        }
      }
      if (this.activeRoom.members && this.activeRoom.members.length > 0) {
        ROOMMATES = this.activeRoom.members;
      } else if (this.session && this.session.status === 'approved') {
        const adminMember = {
          id: this.session.memberId || ('m_' + this.sanitizeId(this.session.name)),
          name: this.session.name,
          phone: this.session.phone || '',
          role: this.session.role === 'admin' ? 'admin' : 'member',
          avatarColor: '#00d26a',
          joinedAt: new Date().toISOString()
        };
        this.activeRoom.members = [adminMember];
        ROOMMATES = [adminMember];
        this.saveActiveRoom();
      }
      setupSheetFilterControls();

      // Reload ledger state for this room
      appState = loadStateForMonth(currentYear, currentMonth);

      if (roomData.adminPin) {
        CONFIG.adminPassword = roomData.adminPin;
      }

      if (this.session && this.session.name) {
        SyncEngine.setIdentity(this.session.name);
      }

      this.updateHeaderRoomUI();
      this.updatePendingBadges();
      this.renderSettingsMembersTab();
      populateHeaderIdentityDropdown();

      // Alert Admin with popup notification if there are pending join requests
      if (this.isAdmin() && Array.isArray(this.activeRoom.pendingRequests) && this.activeRoom.pendingRequests.length > 0) {
        this.activeRoom.pendingRequests.forEach(req => {
          showJoinRequestBanner(req);
        });
      }
    },

    saveActiveRoom() {
      if (!this.activeRoom) return;
      try {
        if (Array.isArray(this.activeRoom.kickedMembers) && Array.isArray(this.activeRoom.members)) {
          this.activeRoom.members = this.activeRoom.members.filter(m =>
            m && !this.activeRoom.kickedMembers.some(km => this.findMatchingMember([m], km))
          );
        }
        if (Array.isArray(this.activeRoom.leftMembers) && Array.isArray(this.activeRoom.members)) {
          this.activeRoom.members = this.activeRoom.members.filter(m => {
            if (!m) return false;
            const leftRec = this.activeRoom.leftMembers.find(lm => this.findMatchingMember([m], lm));
            if (!leftRec) return true;
            const joinedTs = m.joinedAt ? new Date(m.joinedAt).getTime() : 0;
            return Number(leftRec.leftAt || 0) < joinedTs;
          });
        }
        localStorage.setItem(`tiffin_room_${this.activeRoom.code}`, JSON.stringify(this.activeRoom));
      } catch (e) {}
    },

    async createRoom(adminName, adminPhone, groupName, adminPin) {
      const cleanName = (adminName || 'Admin').trim();
      const cleanPhone = (adminPhone || '').trim();
      const cleanGroup = (groupName || 'My Flat').trim();
      const cleanPin = (adminPin || '').trim();

      const createBtn = document.getElementById('gateCreateSubmitBtn');
      const createBtnSpan = createBtn?.querySelector('span');
      if (createBtn) createBtn.disabled = true;
      if (createBtnSpan) createBtnSpan.textContent = 'Creating Flat...';

      try {
        const memberId = 'm_' + this.sanitizeId(cleanName) + '_' + Date.now().toString().slice(-4);
        const nowIso = new Date().toISOString();
        const adminMember = {
          id: memberId,
          name: cleanName,
          phone: cleanPhone,
          role: 'admin',
          avatarColor: '#00d26a',
          joinedAt: nowIso
        };

        const initialState = getDefaultDataForMonth(currentYear, currentMonth);
        let createdRoomData = null;
        let finalCode = '';

        if (typeof FirebaseSync !== 'undefined' && typeof FirebaseSync.createRoom === 'function') {
          for (let attempt = 0; attempt < 8; attempt++) {
            const candidateCode = String(Math.floor(1000 + Math.random() * 9000));
            const roomPayload = {
              code: candidateCode,
              name: cleanGroup,
              adminId: memberId,
              adminName: cleanName,
              adminPhone: cleanPhone,
              adminPin: cleanPin,
              adminPinNeedsReset: false,
              membershipVersion: 1,
              createdAt: nowIso,
              members: [adminMember],
              leftMembers: [],
              kickedMembers: []
            };
            const res = await FirebaseSync.createRoom(roomPayload, initialState, currentYear, currentMonth);
            if (res && res.success) {
              createdRoomData = res.roomData;
              finalCode = candidateCode;
              break;
            }
            if (res && res.collision) {
              continue; // Retry another random 4-digit code
            }
            alert(res?.error || 'Could not create flat in cloud. Check internet connection and try again.');
            return false;
          }
        } else {
          alert('Cloud service unavailable. Please check internet connection.');
          return false;
        }

        if (!createdRoomData || !finalCode) {
          alert('Failed to allocate a unique room code. Please try again.');
          return false;
        }

        this.activeRoom = createdRoomData;
        this.session = {
          memberId: adminMember.id,
          name: cleanName,
          phone: cleanPhone,
          role: 'admin',
          groupName: cleanGroup,
          roomCode: finalCode,
          status: 'approved',
          joinedAtTs: Date.now()
        };

        localStorage.setItem('tiffin_session', JSON.stringify(this.session));
        localStorage.setItem('tiffin_user_session', JSON.stringify(this.session));
        localStorage.setItem('tiffin_sync_room', finalCode);
        localStorage.setItem('tiffin_my_identity', cleanName);
        this.saveActiveRoom();

        ROOMMATES = [adminMember];
        CONFIG.adminPassword = cleanPin;
        appState = initialState;
        saveStateToStorage(appState);

        if (typeof FirebaseSync !== 'undefined' && FirebaseSync.isAvailable) {
          FirebaseSync.subscribeRoom(finalCode);
          const cachedFcm = localStorage.getItem('tiffin_fcm_token');
          if (cachedFcm) FirebaseSync.registerFcmToken(cachedFcm);
        }

        SyncEngine.setRoomCode(finalCode);
        SyncEngine.setIdentity(cleanName);
        setupSheetFilterControls();

        this.hideGateModal();
        this.updateHeaderRoomUI();
        this.updatePendingBadges();
        this.renderSettingsMembersTab();
        updateIdentityUI(cleanName);
        renderAll();

        showToast(`Group "${cleanGroup}" created! Room Code: ${finalCode}`, 'success', 4000);
        setTimeout(() => showStartupWelcomePrompt(), 500);
        return true;
      } finally {
        if (createBtn) createBtn.disabled = false;
        if (createBtnSpan) createBtnSpan.textContent = 'Create Flat';
      }
    },

    async enterRoom(roomCode, phone, pin, name, isDirectSync = false) {
      const cleanCode = (roomCode || '').toUpperCase().trim();
      const cleanPhone = (phone || '').trim();
      const cleanPin = (pin || '').trim();
      const cleanName = (name || '').trim();

      if (!cleanCode) {
        showToast('Please enter a 4-digit Room Code.', 'warning');
        return false;
      }
      if (!cleanName && !cleanPin) {
        showToast('Please enter your name.', 'warning');
        return false;
      }

      const submitBtn = document.getElementById('gateJoinSubmitBtn');
      const submitText = document.getElementById('gateJoinSubmitText');
      if (submitBtn) submitBtn.disabled = true;
      if (submitText) submitText.textContent = 'Connecting...';

      try {
        const avatarColors = ['#00d4ff', '#a78bfa', '#ff3b5c', '#ffb800', '#10b981', '#38bdf8', '#f43f5e', '#ec4899'];
        const memberId = 'm_' + this.sanitizeId(cleanName || 'Admin') + '_' + Date.now().toString().slice(-4);
        const newMemberCandidate = {
          id: memberId,
          name: cleanName || 'Admin',
          phone: cleanPhone || '',
          role: cleanPin ? 'admin' : 'member',
          avatarColor: avatarColors[Math.floor(Math.random() * avatarColors.length)],
          joinedAt: new Date().toISOString()
        };

        if (typeof FirebaseSync === 'undefined' || typeof FirebaseSync.joinRoom !== 'function') {
          alert('Cloud connection unavailable. Please check internet connection.');
          return false;
        }

        const result = await FirebaseSync.joinRoom(cleanCode, newMemberCandidate, cleanPin);
        if (!result || !result.success) {
          alert(result?.error || `Could not join Room #${cleanCode}. Please check the room code and internet connection.`);
          return false;
        }

        const targetRoom = result.roomData;
        const serverState = result.state;
        const allMonths = result.months;

        if (!targetRoom) {
          alert(`Room #${cleanCode} data could not be retrieved. Please try again.`);
          return false;
        }

        localStorage.removeItem('tiffin_applicant');
        localStorage.removeItem('tiffin_pending_join_req');

        const finalMember = result.member || newMemberCandidate;
        const actualRole = finalMember.role || (cleanPin ? 'admin' : 'member');
        const actualName = finalMember.name || cleanName || 'Flatmate';

        this.session = {
          memberId: finalMember.id,
          name: actualName,
          phone: finalMember.phone || cleanPhone || '',
          role: actualRole,
          groupName: targetRoom.name || 'My Flat',
          roomCode: cleanCode,
          status: 'approved',
          joinedAtTs: Date.now()
        };
        localStorage.setItem('tiffin_session', JSON.stringify(this.session));
        localStorage.setItem('tiffin_user_session', JSON.stringify(this.session));
        localStorage.setItem('tiffin_sync_room', cleanCode);
        localStorage.setItem('tiffin_my_identity', actualName);

        this.activeRoom = targetRoom;
        this.cleanupAdminDuplicates(this.activeRoom);
        this.saveActiveRoom();

        ROOMMATES = this.activeRoom.members || [];
        if (targetRoom.adminPin) {
          CONFIG.adminPassword = targetRoom.adminPin;
        }

        // Adopt existing month ledgers cleanly from server
        if (allMonths && typeof allMonths === 'object') {
          Object.keys(allMonths).forEach(mKey => {
            const parts = mKey.split('_');
            if (parts.length === 2 && allMonths[mKey]?.days) {
              saveStateForMonth(Number(parts[0]), Number(parts[1]), allMonths[mKey]);
            }
          });
        }
        if (serverState && serverState.days) {
          saveStateForMonth(currentYear, currentMonth, serverState);
          appState = serverState;
        } else {
          appState = loadStateForMonth(currentYear, currentMonth);
        }

        if (appState && appState.days) {
          for (let d = 1; d <= (CONFIG.daysInMonth || 31); d++) {
            if (appState.days[d]) {
              if (!appState.days[d].meals) appState.days[d].meals = {};
              ROOMMATES.forEach(r => {
                if (!appState.days[d].meals[r.id]) {
                  appState.days[d].meals[r.id] = { lunch: '', dinner: '' };
                }
              });
            }
          }
          saveStateToStorage(appState);
        }

        if (typeof FirebaseSync !== 'undefined' && FirebaseSync.isAvailable) {
          FirebaseSync.subscribeRoom(cleanCode);
          const cachedFcm = localStorage.getItem('tiffin_fcm_token');
          if (cachedFcm) FirebaseSync.registerFcmToken(cachedFcm);
        }
        SyncEngine.setRoomCode(cleanCode);
        SyncEngine.setIdentity(actualName);
        setupSheetFilterControls();

        // Notify peers to pull the updated atomic roster from Firestore
        SyncEngine.broadcast({
          type: 'room_roster_changed',
          roomCode: cleanCode,
          reason: 'member_joined',
          memberId: finalMember.id,
          memberName: actualName
        });

        this.hideGateModal();
        this.updateHeaderRoomUI();
        this.renderSettingsMembersTab();
        populateHeaderIdentityDropdown();
        updateIdentityUI(actualName);
        renderAll();

        showToast(`Connected to "${targetRoom.name}" (Room #${cleanCode})`, 'success');
        setTimeout(() => showStartupWelcomePrompt(), 500);
        return true;
      } finally {
        if (submitBtn) submitBtn.disabled = false;
        if (submitText) submitText.textContent = cleanPin ? 'Admin Login' : 'Join Flat';
      }
    },

    showWaitingApprovalView(roomCode, candidate, requestId, roomData) {
      const createForm = document.getElementById('createRoomForm');
      const joinForm = document.getElementById('joinRoomForm');
      const tabSwitcher = document.getElementById('gateTabSwitcher');
      const waitingView = document.getElementById('gateWaitingApproval');

      if (!waitingView) return;

      if (createForm) createForm.style.display = 'none';
      if (joinForm) joinForm.style.display = 'none';
      if (tabSwitcher) tabSwitcher.style.display = 'none';
      waitingView.style.display = 'block';

      const groupName = roomData?.name || 'the flat';
      const nameElem = document.getElementById('waitingApplicantName');
      const phoneElem = document.getElementById('waitingApplicantPhone');
      const roomElem = document.getElementById('waitingRoomCode');
      const groupElem = document.getElementById('waitingGroupName');
      const avatarElem = document.getElementById('waitingAvatar');
      const statusText = document.getElementById('waitingStatusText');
      const iconEmoji = document.getElementById('waitingIconEmoji');

      if (nameElem) nameElem.textContent = candidate.name;
      if (phoneElem) phoneElem.textContent = candidate.phone ? candidate.phone : 'No mobile number';
      if (roomElem) roomElem.textContent = `#${roomCode}`;
      if (groupElem) groupElem.textContent = groupName;
      if (avatarElem) avatarElem.textContent = candidate.name ? candidate.name[0].toUpperCase() : '👤';
      if (statusText) statusText.textContent = 'Waiting for Admin to approve...';
      if (iconEmoji) iconEmoji.textContent = '⏳';

      const applicantData = {
        roomCode: roomCode,
        requestId: requestId,
        name: candidate.name,
        phone: candidate.phone || '',
        groupName: groupName,
        requestedAt: Date.now()
      };
      localStorage.setItem('tiffin_applicant', JSON.stringify(applicantData));
      localStorage.setItem('tiffin_pending_join_req', JSON.stringify(applicantData));

      SyncEngine.setRoomCode(roomCode);
      if (typeof FirebaseSync !== 'undefined' && FirebaseSync.isAvailable) {
        FirebaseSync.subscribeRoom(roomCode);
      }
    },

    handleJoinApproved(roomCode, member, roomData, serverState) {
      localStorage.removeItem('tiffin_applicant');
      localStorage.removeItem('tiffin_pending_join_req');

      const statusText = document.getElementById('waitingStatusText');
      const iconEmoji = document.getElementById('waitingIconEmoji');
      if (statusText) statusText.innerHTML = '<span style="color:var(--emerald); font-weight:700;">🎉 Approved by Admin! Entering flat...</span>';
      if (iconEmoji) iconEmoji.textContent = '✅';

      setTimeout(() => {
        this.session = {
          memberId: member.id,
          name: member.name,
          phone: member.phone || '',
          role: member.role || 'member',
          groupName: roomData?.name || 'My Flat',
          roomCode: roomCode,
          status: 'approved'
        };
        localStorage.setItem('tiffin_session', JSON.stringify(this.session));
        localStorage.setItem('tiffin_user_session', JSON.stringify(this.session));
        localStorage.setItem('tiffin_sync_room', roomCode);
        localStorage.setItem('tiffin_my_identity', member.name);

        this.activeRoom = roomData || { code: roomCode, name: 'My Flat', members: [member] };
        this.saveActiveRoom();
        ROOMMATES = this.activeRoom.members || [member];

        if (serverState && serverState.days) {
          saveStateForMonth(currentYear, currentMonth, serverState);
          appState = serverState;
        } else {
          appState = loadStateForMonth(currentYear, currentMonth);
        }

        // Initialize meal slots
        if (appState && appState.days) {
          for (let d = 1; d <= (CONFIG.daysInMonth || 31); d++) {
            if (appState.days[d]) {
              if (!appState.days[d].meals) appState.days[d].meals = {};
              ROOMMATES.forEach(r => {
                if (!appState.days[d].meals[r.id]) {
                  appState.days[d].meals[r.id] = { lunch: '', dinner: '' };
                }
              });
            }
          }
          saveStateToStorage(appState);
        }

        if (typeof FirebaseSync !== 'undefined' && FirebaseSync.isAvailable) {
          const cachedFcm = localStorage.getItem('tiffin_fcm_token');
          if (cachedFcm) FirebaseSync.registerFcmToken(cachedFcm);
        }

        this.hideGateModal();
        this.updateHeaderRoomUI();
        this.updatePendingBadges();
        this.renderSettingsMembersTab();
        updateIdentityUI(member.name);
        renderAll();

        playJoinAlertChime();
        showToast(`🎉 Approved! Welcome to ${roomData?.name || 'the flat'}!`, 'success', 4000);
      }, 700);
    },

    handleJoinDeclined() {
      localStorage.removeItem('tiffin_applicant');
      localStorage.removeItem('tiffin_pending_join_req');
      const statusText = document.getElementById('waitingStatusText');
      const iconEmoji = document.getElementById('waitingIconEmoji');
      if (statusText) statusText.innerHTML = '<span style="color:var(--rose); font-weight:700;">❌ Request was declined by Admin.</span>';
      if (iconEmoji) iconEmoji.textContent = '🚫';

      setTimeout(() => {
        alert('Your join request was declined by the flat Admin.');
        this.showGateModal('join');
      }, 1000);
    },

    async cancelJoinRequest(roomCode, requestId) {
      localStorage.removeItem('tiffin_applicant');
      localStorage.removeItem('tiffin_pending_join_req');
      if (typeof FirebaseSync !== 'undefined' && FirebaseSync.isAvailable && FirebaseSync.cancelJoinRequest) {
        await FirebaseSync.cancelJoinRequest(roomCode, requestId);
      }
      SyncEngine.broadcast({
        type: 'join_request_cancelled',
        roomCode: roomCode,
        requestId: requestId
      });
      this.showGateModal('join');
      showToast('Join request cancelled.');
    },

    async leaveRoom() {
      const roomCode = this.activeRoom?.code || this.session?.roomCode;
      const memberId = this.session?.memberId;
      const memberName = this.session?.name;
      const memberPhone = this.session?.phone;

      if (roomCode && (memberId || memberName || memberPhone)) {
        if (typeof FirebaseSync === 'undefined' || typeof FirebaseSync.leaveRoom !== 'function') {
          alert('Cloud sync unavailable. Please check your internet connection and try again.');
          return false;
        }

        showToast('Leaving flat...', 'info');
        const res = await FirebaseSync.leaveRoom(roomCode, {
          id: memberId || '',
          name: memberName || '',
          phone: memberPhone || ''
        });

        if (!res || !res.success) {
          alert(`Could not leave flat #${roomCode}: ${res?.error || 'Network error'}. Please check your internet connection and try again.`);
          return false;
        }

        // Notify peers AFTER server commit so they fetch the updated atomic roster
        SyncEngine.broadcast({
          type: 'room_roster_changed',
          roomCode: roomCode,
          reason: res.dissolved ? 'room_dissolved' : 'member_left',
          memberId: memberId || '',
          memberName: memberName || ''
        });
      }

      const settingsModal = document.getElementById('settingsModal');
      if (settingsModal) settingsModal.classList.remove('active');

      this.hardResetLocalSession();
      setupSheetFilterControls();
      this.showGateModal('join');
      this.updateHeaderRoomUI();
      this.renderSettingsMembersTab();
      renderAll();
      showToast('You have permanently left the flat.');
      return true;
    },

    logoutDeviceOnly() {
      const settingsModal = document.getElementById('settingsModal');
      if (settingsModal) settingsModal.classList.remove('active');

      this.hardResetLocalSession();
      setupSheetFilterControls();
      this.showGateModal('join');
      this.updateHeaderRoomUI();
      this.renderSettingsMembersTab();
      renderAll();
      showToast('Logged out on this device. Your profile remains in the flat.');
    },

    showNewAdminPinModal(flatName) {
      const modal = document.getElementById('newAdminPinModal');
      const flatNameSpan = document.getElementById('newAdminFlatName');
      const input = document.getElementById('newAdminPinInput');
      const errorMsg = document.getElementById('newAdminPinError');

      if (!modal) return;
      if (flatNameSpan) flatNameSpan.textContent = flatName || this.activeRoom?.name || 'the flat';
      if (input) input.value = '';
      if (errorMsg) errorMsg.style.display = 'none';

      modal.classList.add('active');
      triggerHaptic();
      playJoinAlertChime();
      setTimeout(() => input?.focus(), 300);
    },

    async saveNewAdminPin() {
      const input = document.getElementById('newAdminPinInput');
      const errorMsg = document.getElementById('newAdminPinError');
      const modal = document.getElementById('newAdminPinModal');
      const pin = (input?.value || '').trim();

      if (!pin || pin.length < 4) {
        if (errorMsg) {
          errorMsg.textContent = 'Please enter a PIN with at least 4 digits.';
          errorMsg.style.display = 'block';
        }
        return false;
      }

      CONFIG.adminPassword = pin;
      if (this.activeRoom) {
        this.activeRoom.adminPin = pin;
        this.activeRoom.adminPinNeedsReset = false;
        this.saveActiveRoom();
      }

      if (typeof FirebaseSync !== 'undefined' && FirebaseSync.isAvailable && FirebaseSync.updateAdminPin) {
        await FirebaseSync.updateAdminPin(this.activeRoom?.code || this.session?.roomCode, pin);
      }

      if (modal) modal.classList.remove('active');
      this.pinPromptDismissed = true;
      triggerHaptic();
      showToast('👑 Admin Security PIN set! You have full Admin authority.', 'success', 4000);
      this.renderSettingsMembersTab();
      return true;
    },

    async transferAdmin(targetMemberId) {
      if (!this.activeRoom || !this.isAdmin()) return;
      const target = (this.activeRoom.members || []).find(m => m.id === targetMemberId);
      if (!target) return;

      if (!confirm(`Transfer Flat Admin rights to ${target.name}? You will step down to regular member status.`)) {
        return;
      }

      if (typeof FirebaseSync === 'undefined' || typeof FirebaseSync.transferAdminRole !== 'function') {
        showToast('Cloud sync unavailable.', 'warning');
        return;
      }

      const res = await FirebaseSync.transferAdminRole(this.activeRoom.code, targetMemberId);
      if (!res || !res.success) {
        showToast(res?.error || 'Failed to transfer admin role.', 'warning');
        return;
      }

      if (this.session) {
        this.session.role = 'member';
        localStorage.setItem('tiffin_session', JSON.stringify(this.session));
        localStorage.setItem('tiffin_user_session', JSON.stringify(this.session));
      }

      if (res.roomData) {
        this.activeRoom = res.roomData;
      } else if (this.activeRoom) {
        (this.activeRoom.members || []).forEach(m => {
          if (m.id === targetMemberId) m.role = 'admin';
          else if (m.role === 'admin') m.role = 'member';
        });
        this.activeRoom.adminId = targetMemberId;
        this.activeRoom.adminName = target.name;
      }
      this.saveActiveRoom();
      ROOMMATES = this.activeRoom.members || [];

      SyncEngine.broadcast({
        type: 'room_roster_changed',
        roomCode: this.activeRoom.code,
        reason: 'admin_promoted',
        newAdminId: targetMemberId
      });

      this.renderSettingsMembersTab();
      populateHeaderIdentityDropdown();
      setupSheetFilterControls();
      updateIdentityUI(RoomManager.session?.name);
      renderAll();
      showToast(`👑 ${target.name} is now the Flat Admin.`, 'success');
    },

    async approveRequest(reqId) {
      if (!this.activeRoom || !this.isAdmin()) {
        showToast('Only Admin can approve join requests.');
        return;
      }

      let res = null;
      if (typeof FirebaseSync !== 'undefined' && FirebaseSync.isAvailable && FirebaseSync.approvePendingRequest) {
        res = await FirebaseSync.approvePendingRequest(this.activeRoom.code, reqId);
      }

      if (res && !res.success) {
        showToast(res.error || 'Failed to approve request.', 'warning');
        return;
      }

      if (res && res.roomData) {
        this.activeRoom = res.roomData;
        this.saveActiveRoom();
        ROOMMATES = this.activeRoom.members || [];
      } else {
        const reqIndex = (this.activeRoom.pendingRequests || []).findIndex(p => p.id === reqId);
        if (reqIndex === -1) return;
        const req = this.activeRoom.pendingRequests.splice(reqIndex, 1)[0];
        const avatarColors = ['#00d4ff', '#a78bfa', '#ff3b5c', '#ffb800', '#10b981', '#38bdf8', '#f43f5e', '#ec4899'];
        const newMember = {
          id: 'm_' + this.sanitizeId(req.name) + '_' + Date.now().toString().slice(-4),
          name: req.name,
          phone: req.phone || '',
          role: 'member',
          avatarColor: avatarColors[this.activeRoom.members.length % avatarColors.length],
          joinedAt: new Date().toISOString()
        };
        this.activeRoom.members.push(newMember);
        this.cleanupAdminDuplicates(this.activeRoom);
        this.saveActiveRoom();
        ROOMMATES = this.activeRoom.members;
        res = { member: newMember };
      }

      // Initialize meal slots in appState
      if (appState && appState.days && res.member) {
        for (let d = 1; d <= (CONFIG.daysInMonth || 31); d++) {
          if (appState.days[d]) {
            if (!appState.days[d].meals) appState.days[d].meals = {};
            if (!appState.days[d].meals[res.member.id]) {
              appState.days[d].meals[res.member.id] = { lunch: '', dinner: '' };
            }
          }
        }
        saveStateToStorage(appState);
      }

      SyncEngine.broadcast({
        type: 'member_approved',
        roomCode: this.activeRoom.code,
        member: res.member,
        requestId: reqId,
        roomData: this.activeRoom,
        state: getCompactSyncState(appState)
      });

      this.updatePendingBadges();
      this.renderSettingsMembersTab();
      populateHeaderIdentityDropdown();
      renderAll();
      showToast(`Approved ${res.member?.name || 'member'}! Added to flat.`, 'success');

      const banner = document.getElementById('joinRequestBanner');
      if (banner) banner.classList.remove('active');
    },

    async declineRequest(reqId) {
      if (!this.activeRoom || !this.isAdmin()) {
        showToast('Only Admin can decline requests.');
        return;
      }

      let res = null;
      if (typeof FirebaseSync !== 'undefined' && FirebaseSync.isAvailable && FirebaseSync.declinePendingRequest) {
        res = await FirebaseSync.declinePendingRequest(this.activeRoom.code, reqId);
      }

      if (res && res.roomData) {
        this.activeRoom = res.roomData;
      } else {
        this.activeRoom.pendingRequests = (this.activeRoom.pendingRequests || []).filter(p => p.id !== reqId);
      }
      this.saveActiveRoom();

      SyncEngine.broadcast({
        type: 'request_declined',
        roomCode: this.activeRoom.code,
        requestId: reqId
      });

      this.updatePendingBadges();
      this.renderSettingsMembersTab();
      showToast('Join request declined.');

      const banner = document.getElementById('joinRequestBanner');
      if (banner) banner.classList.remove('active');
    },

    async addMemberDirectly(name, phone) {
      if (!this.isAdmin()) {
        showToast('Only Flat Admin has authority to add members.', 'warning');
        return;
      }
      if (!this.activeRoom) return;
      const cleanName = (name || '').trim();
      const cleanPhone = (phone || '').trim();
      if (!cleanName) return;

      const avatarColors = ['#00d4ff', '#a78bfa', '#ff3b5c', '#ffb800', '#10b981', '#38bdf8', '#f43f5e', '#ec4899'];
      const avatarColor = avatarColors[(this.activeRoom.members || []).length % avatarColors.length];
      const memberId = 'm_' + this.sanitizeId(cleanName) + '_' + Date.now().toString().slice(-4);

      const newMember = {
        id: memberId,
        name: cleanName,
        phone: cleanPhone,
        role: 'member',
        avatarColor: avatarColor,
        joinedAt: new Date().toISOString()
      };

      if (typeof FirebaseSync === 'undefined' || typeof FirebaseSync.addMemberToRoom !== 'function') {
        showToast('Cloud sync unavailable.', 'warning');
        return;
      }

      const res = await FirebaseSync.addMemberToRoom(this.activeRoom.code, newMember);
      if (!res || !res.success) {
        showToast(res?.error || 'Failed to add member.', 'warning');
        return;
      }

      const added = res.member || newMember;
      if (res.roomData) {
        this.activeRoom = res.roomData;
      } else {
        this.activeRoom.members.push(added);
      }
      this.cleanupAdminDuplicates(this.activeRoom);
      this.saveActiveRoom();
      ROOMMATES = this.activeRoom.members;

      if (appState && appState.days) {
        for (let d = 1; d <= (CONFIG.daysInMonth || 31); d++) {
          if (appState.days[d]) {
            if (!appState.days[d].meals) appState.days[d].meals = {};
            if (!appState.days[d].meals[added.id]) {
              appState.days[d].meals[added.id] = { lunch: '', dinner: '' };
            }
          }
        }
        saveStateToStorage(appState);
      }

      SyncEngine.broadcast({
        type: 'room_roster_changed',
        roomCode: this.activeRoom.code,
        reason: 'member_added',
        memberId: added.id,
        memberName: added.name
      });

      this.renderSettingsMembersTab();
      populateHeaderIdentityDropdown();
      setupSheetFilterControls();
      updateIdentityUI(RoomManager.session?.name);
      renderAll();
      showToast(`Added ${getFirstName(added.name)} to flat!`, 'success');
    },

    async removeMember(memberId) {
      const isAdmin = this.isAdmin();
      if (!this.activeRoom || !isAdmin) {
        showToast('Only Flat Admin has authority to kick members.', 'warning');
        return;
      }
      const target = (this.activeRoom.members || []).find(m => m.id === memberId);
      if (!target) return;
      if (target.role === 'admin' || (this.activeRoom.adminId && target.id === this.activeRoom.adminId)) {
        alert('Cannot kick the room Admin.');
        return;
      }

      if (!confirm(`Are you sure you want to kick ${getFirstName(target.name)} from this flat? They will be removed immediately and blocked from rejoining.`)) return;

      if (typeof FirebaseSync === 'undefined' || typeof FirebaseSync.removeMemberFromRoom !== 'function') {
        showToast('Cloud sync unavailable.', 'warning');
        return;
      }

      const res = await FirebaseSync.removeMemberFromRoom(this.activeRoom.code, target);
      if (!res || !res.success) {
        showToast(res?.error || 'Failed to remove member from cloud.', 'warning');
        return;
      }

      if (res.roomData) {
        this.activeRoom = res.roomData;
      } else {
        this.activeRoom.members = (this.activeRoom.members || []).filter(m => !this.findMatchingMember([m], target));
      }
      this.saveActiveRoom();
      ROOMMATES = this.activeRoom.members || [];

      if (appState && Array.isArray(appState.amulMembers)) {
        appState.amulMembers = appState.amulMembers.filter(id => id !== target.id);
        saveStateToStorage(appState);
      }
      if (activeSheetFilter === target.id) activeSheetFilter = 'all';

      SyncEngine.broadcast({
        type: 'room_roster_changed',
        roomCode: this.activeRoom.code,
        reason: 'member_kicked',
        memberId: target.id,
        memberName: target.name
      });

      this.renderSettingsMembersTab();
      populateHeaderIdentityDropdown();
      setupSheetFilterControls();
      updateIdentityUI(RoomManager.session?.name);
      renderAll();
      showToast(`Kicked ${getFirstName(target.name)} from flat.`);
    },

    updateHeaderRoomUI() {
      const codePill = document.getElementById('headerRoomCodeText');
      const pill = document.getElementById('headerRoomPill');
      const settingsRoomName = document.getElementById('settingsRoomNameDisplay');
      const settingsRoomCode = document.getElementById('settingsRoomCodeTag');

      const roomCode = this.activeRoom?.code || this.session?.roomCode || 'ROOM';
      const roomName = this.activeRoom?.name || this.session?.groupName || 'My Flat';

      if (codePill) codePill.textContent = `#${roomCode}`;
      if (pill) {
        pill.setAttribute('title', `Active Group: ${roomName} (#${roomCode}) - Tap to share flat invite`);
        if (!pill.dataset.shareBound) {
          pill.dataset.shareBound = 'true';
          pill.style.cursor = 'pointer';
          pill.addEventListener('click', () => {
            shareFlatInvite();
          });
        }
      }
      if (settingsRoomName) settingsRoomName.textContent = roomName;
      if (settingsRoomCode) settingsRoomCode.textContent = `#${roomCode}`;
    },

    updatePendingBadges() {
      const pendingCount = (this.activeRoom?.pendingRequests || []).length;
      const isAdmin = this.isAdmin();

      const headerPendingBtn = document.getElementById('headerPendingBtn');
      const headerPendingText = document.getElementById('headerPendingCountText');
      const sidebarBadge = document.getElementById('sidebarPendingBadge');
      const sectionCount = document.getElementById('pendingSectionCount');
      const sectionContainer = document.getElementById('pendingRequestsContainer');

      if (headerPendingBtn) {
        if (isAdmin && pendingCount > 0) {
          headerPendingBtn.style.display = 'inline-flex';
          if (headerPendingText) headerPendingText.textContent = `${pendingCount} Request${pendingCount === 1 ? '' : 's'}`;
        } else {
          headerPendingBtn.style.display = 'none';
        }
      }

      if (sidebarBadge) {
        if (isAdmin && pendingCount > 0) {
          sidebarBadge.style.display = 'inline-block';
          sidebarBadge.textContent = pendingCount;
        } else {
          sidebarBadge.style.display = 'none';
        }
      }

      if (sectionCount) sectionCount.textContent = pendingCount;
      if (sectionContainer) {
        sectionContainer.style.display = (isAdmin && pendingCount > 0) ? 'block' : 'none';
      }
    },

    renderSettingsMembersTab() {
      const listContainer = document.getElementById('settingsMembersList');
      const countDisplay = document.getElementById('roommatesCountDisplay');
      const addRoommateBtn = document.getElementById('addRoommateBtn');
      const adminPinRow = document.querySelector('.admin-pin-row');
      const dangerTab = document.querySelector('.sub-tab[data-subtab="danger"]');

      // Auto-refresh fresh member state from cloud in background if not refreshed in last 8s
      const nowTs = Date.now();
      if (!this._lastCloudMembersFetch || (nowTs - this._lastCloudMembersFetch) > 8000) {
        this._lastCloudMembersFetch = nowTs;
        const code = this.session?.roomCode || this.activeRoom?.code;
        if (code && typeof FirebaseSync !== 'undefined' && FirebaseSync.fetchRoomFromServer) {
          FirebaseSync.fetchRoomFromServer(code).then(snap => {
            if (snap) handleCloudSyncUpdate(snap);
          }).catch(e => {});
        }
      }

      const isAdmin = this.isAdmin();

      // Flat Admin authorities only
      if (addRoommateBtn) {
        addRoommateBtn.style.display = isAdmin ? 'inline-flex' : 'none';
      }
      if (adminPinRow) {
        adminPinRow.style.display = isAdmin ? 'block' : 'none';
      }
      if (dangerTab) {
        dangerTab.style.display = isAdmin ? 'flex' : 'none';
      }

      const pendingContainer = document.getElementById('pendingRequestsContainer');
      if (pendingContainer) pendingContainer.style.display = 'none';
      const approvalRow = document.getElementById('adminApprovalSettingsRow');
      if (approvalRow) approvalRow.style.display = 'none';

      if (countDisplay) countDisplay.textContent = ROOMMATES.length;

      // 2. Active Roommates
      if (listContainer) {
        listContainer.innerHTML = '';
        if (ROOMMATES.length === 0) {
          listContainer.innerHTML = `<div style="font-size:0.82rem; color:var(--text-muted); padding:8px 0;">No roommates added yet.</div>`;
          return;
        }

        ROOMMATES.forEach(r => {
          const card = document.createElement('div');
          card.className = 'member-mgmt-card';
          const isUserAdmin = r.role === 'admin';
          const canDelete = (isAdmin && !isUserAdmin);
          const fName = getFirstName(r.name);

          card.innerHTML = `
            <div class="member-mgmt-info">
              <div class="member-mini-avatar">
                ${getCartoonAvatarSvg(r.id || r.name, 38)}
              </div>
              <div>
                <strong style="font-size:0.88rem; color:var(--text-primary);">${escapeHtml(fName)}</strong>
                ${isUserAdmin ? '<span class="badge-admin-tag">👑 ADMIN</span>' : ''}
                ${r.phone ? `<span style="display:block; font-size:0.75rem; color:var(--text-muted);">${escapeHtml(r.phone)}</span>` : ''}
              </div>
            </div>
            ${canDelete ? `
              <div style="display:flex; gap:6px; align-items:center;">
                <button class="pill-btn-ghost btn-xs make-admin-btn" data-id="${r.id}" title="Make Flat Admin" style="font-size:0.75rem; padding:4px 8px; color:var(--amber); border-color:rgba(245,158,11,0.35);">👑 Make Admin</button>
                <button class="kick-member-btn remove-member-btn" data-id="${r.id}" title="Kick member from flat">Kick</button>
              </div>
            ` : ''}
          `;
          listContainer.appendChild(card);
        });

        listContainer.querySelectorAll('.make-admin-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            triggerHaptic();
            this.transferAdmin(btn.getAttribute('data-id'));
          });
        });

        listContainer.querySelectorAll('.remove-member-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            triggerHaptic();
            this.removeMember(btn.getAttribute('data-id'));
          });
        });
      }
    },

    showGateModal(defaultTab = 'join') {
      const modal = document.getElementById('roomAccessModal');
      const createTabBtn = document.getElementById('tabCreateRoomBtn');
      const joinTabBtn = document.getElementById('tabJoinRoomBtn');
      const createForm = document.getElementById('createRoomForm');
      const joinForm = document.getElementById('joinRoomForm');
      const tabSwitcher = document.getElementById('gateTabSwitcher');
      const waitingView = document.getElementById('gateWaitingApproval');

      if (!modal) return;
      document.body.classList.add('gate-active');
      modal.classList.add('active');

      if (waitingView) waitingView.style.display = 'none';
      if (tabSwitcher) tabSwitcher.style.display = 'flex';

      if (defaultTab === 'create') {
        createTabBtn?.classList.add('active');
        joinTabBtn?.classList.remove('active');
        if (createForm) createForm.style.display = 'block';
        if (joinForm) joinForm.style.display = 'none';
      } else {
        joinTabBtn?.classList.add('active');
        createTabBtn?.classList.remove('active');
        if (joinForm) joinForm.style.display = 'block';
        if (createForm) createForm.style.display = 'none';
      }

      checkAndAutoFillRoomCode();
    },

    hideGateModal() {
      const modal = document.getElementById('roomAccessModal');
      if (modal) modal.classList.remove('active');
      document.body.classList.remove('gate-active');
    },

    sanitizeId(name) {
      return (name || '').toLowerCase().replace(/[^a-z0-9]/g, '') || `user_${Date.now()}`;
    }
  };

  // --- Printable Invoice Generator ---
  function openInvoiceModal() {
    triggerHaptic();
    const modal = document.getElementById('invoiceModal');
    const container = document.getElementById('invoicePrintableArea');
    if (!modal || !container) return;

    const rates = getRates();
    const provider = appState.provider || CONFIG.defaultProvider;
    const totals = getFlatTotals();
    const room = RoomManager.activeRoom || { name: 'My Flat', code: SyncEngine.roomCode || 'ROOM' };
    const monthName = MONTH_NAMES[currentMonth - 1];
    const invoiceNum = `INV-${currentYear}${String(currentMonth).padStart(2, '0')}-${room.code}`;
    const invoiceDate = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

    let memberRows = '';
    ROOMMATES.forEach((r, idx) => {
      const stats = getRoommateMonthlyStats(r.id);
      const combinedMemberDue = stats.tiffinTotal + stats.milkTotal;
      const fName = getFirstName(r.name);
      memberRows += `
        <tr>
          <td style="text-align:center; font-weight:600;">${idx + 1}</td>
          <td>
            <strong>${escapeHtml(fName)}</strong>${r.role === 'admin' ? ' <span style="font-size:0.75rem; color:#d97706; font-weight:700;">👑 ADMIN</span>' : ''}
            ${r.phone ? `<div style="font-size:0.75rem; color:#64748b;">${escapeHtml(r.phone)}</div>` : ''}
          </td>
          <td>${stats.halfCount} Half, ${stats.fullCount} Full${stats.specialCount ? `, ${stats.specialCount} Sp` : ''}</td>
          <td style="text-align:center; font-weight:700;">${stats.totalMeals}</td>
          <td style="text-align:right; font-family:monospace; font-weight:700;">₹${stats.tiffinTotal}</td>
          <td style="text-align:right; font-family:monospace;">${stats.milkPackets > 0 ? `${stats.milkPackets} pkt (₹${stats.milkTotal})` : '—'}</td>
          <td style="text-align:right; font-family:monospace; font-weight:800; color:#166534;">₹${combinedMemberDue}</td>
        </tr>
      `;
    });

    if (ROOMMATES.length === 0) {
      memberRows = `<tr><td colspan="7" style="text-align:center; padding:18px; color:#64748b;">No flatmates added in this room yet.</td></tr>`;
    }

    container.innerHTML = `
      <div class="inv-header">
        <div>
          <h2 class="inv-brand-title">🍛 TIFFIN EXPENSE STATEMENT</h2>
          <div style="font-size:0.95rem; font-weight:700; color:#334155; margin-top:2px;">
            ${escapeHtml(room.name)} <span style="font-family:monospace; background:#f1f5f9; padding:2px 6px; border-radius:4px;">#${escapeHtml(room.code)}</span>
          </div>
          <div style="font-size:0.8rem; color:#64748b; margin-top:4px;">Shared Mess &amp; Tiffin Ledger</div>
        </div>
        <div style="text-align:right;">
          <div style="font-size:1.1rem; font-weight:900; color:#0f172a; text-transform:uppercase;">${monthName} ${currentYear}</div>
          <div class="inv-meta-table" style="margin-top:4px;">
            <div><strong>Invoice:</strong> ${invoiceNum}</div>
            <div><strong>Date:</strong> ${invoiceDate}</div>
            <div style="margin-top:4px;"><span style="background:#fef3c7; color:#92400e; font-weight:700; font-size:0.75rem; padding:2px 8px; border-radius:999px;">PAYABLE STATEMENT</span></div>
          </div>
        </div>
      </div>

      <div class="inv-party-grid">
        <div class="inv-party-box">
          <strong>Billed To (Flat Group)</strong>
          <div style="font-size:1rem; font-weight:700; color:#0f172a;">${escapeHtml(room.name)}</div>
          <div style="font-size:0.85rem; color:#475569; margin-top:2px;">Admin: ${escapeHtml(getFirstName(room.adminName || 'Admin'))} ${room.adminPhone ? `(${escapeHtml(room.adminPhone)})` : ''}</div>
          <div style="font-size:0.82rem; color:#64748b; margin-top:4px;">Total Flatmates: ${ROOMMATES.length}</div>
        </div>
        <div class="inv-party-box">
          <strong>Payable To (Tiffin Provider)</strong>
          <div style="font-size:1rem; font-weight:700; color:#0f172a;">${escapeHtml(provider.name || 'Tiffin Provider')}</div>
          <div style="font-size:0.85rem; color:#475569; margin-top:2px;">Mobile: ${escapeHtml(provider.phone || 'Not configured')}</div>
          <div style="font-size:0.85rem; color:#0f172a; margin-top:4px; font-weight:600;">UPI ID: <span style="font-family:monospace; color:#2563eb;">${escapeHtml(provider.upi || 'Not configured')}</span></div>
        </div>
      </div>

      <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:10px 14px; margin-bottom:16px; font-size:0.82rem; display:flex; flex-wrap:wrap; gap:16px; justify-content:space-between;">
        <span><strong>Rate Breakdown:</strong></span>
        <span>Half Meal: <strong>₹${rates.half}</strong></span>
        <span>Full Meal: <strong>₹${rates.full}</strong></span>
        <span>Special Meal: <strong>₹${rates.special}</strong></span>
        <span>Amul Milk: <strong>₹${rates.amulPacket || 35}/pkt</strong></span>
      </div>

      <table class="inv-table">
        <thead>
          <tr>
            <th style="width:36px; text-align:center;">#</th>
            <th>Member Name</th>
            <th>Meal Breakdown</th>
            <th style="text-align:center;">Total Meals</th>
            <th style="text-align:right;">Tiffin (₹)</th>
            <th style="text-align:right;">Milk (₹)</th>
            <th style="text-align:right;">Total Due (₹)</th>
          </tr>
        </thead>
        <tbody>
          ${memberRows}
        </tbody>
        <tfoot>
          <tr style="background:#f1f5f9; font-weight:800; font-size:0.92rem;">
            <td colspan="3" style="text-align:right;">Grand Totals:</td>
            <td style="text-align:center;">${totals.totalMeals}</td>
            <td style="text-align:right; font-family:monospace;">₹${totals.tiffinTotal}</td>
            <td style="text-align:right; font-family:monospace;">₹${totals.milkTotal}</td>
            <td style="text-align:right; font-family:monospace; color:#166534; font-size:1.05rem;">₹${totals.combinedTotal}</td>
          </tr>
        </tfoot>
      </table>

      <div class="inv-summary-box">
        <div>
          <div style="font-size:0.85rem; color:#15803d; font-weight:700; text-transform:uppercase;">Direct Settlement Instructions</div>
          <div style="font-size:0.88rem; color:#334155; margin-top:4px;">
            Flatmates can pay directly via UPI to <strong>${escapeHtml(provider.upi || 'provider')}</strong> with their name in the payment remark.
          </div>
        </div>
        <div style="text-align:right;">
          <span style="font-size:0.8rem; color:#64748b; font-weight:700; text-transform:uppercase;">Total Flat Due</span>
          <div class="inv-grand-total">₹${totals.combinedTotal}</div>
        </div>
      </div>

      <div style="margin-top:20px; text-align:center; font-size:0.75rem; color:#94a3b8; border-top:1px dashed #cbd5e1; padding-top:12px;">
        Generated via Tiffin Tracker • Open Source Mess Ledger
      </div>
    `;

    modal.classList.add('active');
  }

  // --- Flat Invite Sharing & Auto-Fill Helpers ---
  async function shareFlatInvite() {
    triggerHaptic();
    const roomCode = RoomManager.activeRoom?.code || RoomManager.session?.roomCode || SyncEngine.roomCode || 'ROOM';
    const roomName = RoomManager.activeRoom?.name || RoomManager.session?.groupName || 'our flat';
    const repoUrl = 'https://github.com/anjanpatel2010/Tiffin-Tracker';

    const message = `🏠 Join "${roomName}" on Tiffin Tracker!\n` +
      `🔑 Flat Room Code: ${roomCode}\n\n` +
      `📱 Get the Android App (GitHub Repository):\n${repoUrl}\n\n` +
      `👉 Quick Setup:\n` +
      `1. Download & install the Android APK from the GitHub repository\n` +
      `2. Open the app and enter Room Code: ${roomCode}\n` +
      `3. Enter your Name and tap 'Join Flat'!`;

    if (navigator.share) {
      try {
        await navigator.share({
          title: `Join ${roomName} - Tiffin Tracker`,
          text: message,
        });
        showToast('Invite shared!');
        return;
      } catch (err) {
        if (err.name === 'AbortError') return;
        console.warn('Native share failed, using fallback', err);
      }
    }

    copyToClipboard(message);
    showToast(`Room #${roomCode} invite copied to clipboard!`);
    const waUrl = `whatsapp://send?text=${encodeURIComponent(message)}`;
    const waWebUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(message)}`;
    try {
      window.location.href = waUrl;
    } catch (e) {
      window.open(waWebUrl, '_blank');
    }
  }

  function checkAndAutoFillRoomCode() {
    const codeInput = document.getElementById('gateRoomCode');
    const banner = document.getElementById('gateCodeAutofilledBanner');
    const bannerText = document.getElementById('gateCodeAutofilledText');
    if (!codeInput) return;

    function applyDetectedCode(code, source = 'link') {
      if (!code) return;
      const clean = code.trim().toUpperCase();
      if (!clean) return;
      codeInput.value = clean;
      if (banner) {
        if (bannerText) {
          bannerText.textContent = `Room Code #${clean} detected from ${source} & applied!`;
        }
        banner.style.display = 'flex';
      }
    }

    // 1. Query parameters (?room=4821 or ?code=4821)
    const urlParams = new URLSearchParams(window.location.search);
    const candidateQuery = urlParams.get('room') || urlParams.get('code');
    if (candidateQuery) {
      applyDetectedCode(candidateQuery, 'link');
      return;
    }

    // 2. URL hash (#room=4821 or #4821)
    if (window.location.hash) {
      const hashMatch = window.location.hash.match(/(?:room|code|flat)[=\/:]([0-9A-Za-z]+)/i) ||
                        window.location.hash.match(/#([0-9]{4,6})\b/);
      if (hashMatch && hashMatch[1]) {
        applyDetectedCode(hashMatch[1], 'link');
        return;
      }
    }

    // 3. System clipboard (safe asynchronous check)
    if (!codeInput.value && navigator.clipboard && navigator.clipboard.readText) {
      navigator.clipboard.readText().then(text => {
        if (!text || (codeInput.value && codeInput.value.trim().length > 0)) return;
        const match = text.match(/(?:room|flat|code)?[\s:#*-]*([0-9]{4,6})\b/i) || text.match(/\b([0-9]{4,6})\b/);
        if (match && match[1]) {
          applyDetectedCode(match[1], 'clipboard');
        }
      }).catch(() => {
        // Safe to ignore if permissions require direct user click
      });
    }
  }

  function setupRoomCodeAutoFillHandlers() {
    const pasteBtn = document.getElementById('gatePasteCodeBtn');
    const codeInput = document.getElementById('gateRoomCode');
    const banner = document.getElementById('gateCodeAutofilledBanner');
    const bannerText = document.getElementById('gateCodeAutofilledText');

    if (pasteBtn && codeInput) {
      pasteBtn.addEventListener('click', async () => {
        triggerHaptic();
        try {
          let text = '';
          if (navigator.clipboard && navigator.clipboard.readText) {
            text = await navigator.clipboard.readText();
          }
          if (!text) {
            showToast('Clipboard is empty. Copy the Room Code first.');
            return;
          }
          const match = text.match(/(?:room|flat|code)?[\s:#*-]*([0-9]{4,6})\b/i) || text.match(/\b([0-9]{4,6})\b/);
          const code = match ? match[1] : text.trim().slice(0, 8);
          codeInput.value = code;
          showToast(`Room Code ${code} pasted!`);
          if (banner) {
            if (bannerText) bannerText.textContent = `Room Code #${code} pasted!`;
            banner.style.display = 'flex';
          }
          setTimeout(() => {
            document.getElementById('gateUserName')?.focus();
          }, 100);
        } catch (err) {
          codeInput.focus();
          showToast('Please paste the room code into the box');
        }
      });
    }

    if (codeInput) {
      codeInput.addEventListener('paste', (e) => {
        const pasted = (e.clipboardData || window.clipboardData)?.getData('text') || '';
        const match = pasted.match(/(?:room|flat|code)?[\s:#*-]*([0-9]{4,6})\b/i) || pasted.match(/\b([0-9]{4,6})\b/);
        if (match && match[1]) {
          e.preventDefault();
          codeInput.value = match[1];
          showToast(`Room Code ${match[1]} applied!`);
          if (banner) {
            if (bannerText) bannerText.textContent = `Room Code #${match[1]} extracted!`;
            banner.style.display = 'flex';
          }
          setTimeout(() => {
            document.getElementById('gateUserName')?.focus();
          }, 50);
        }
      });
    }
  }

  // --- Room Access & Gate Event Controls ---
  function setupRoomAccessControls() {
    setupRoomCodeAutoFillHandlers();

    const tabCreateBtn = document.getElementById('tabCreateRoomBtn');
    const tabJoinBtn = document.getElementById('tabJoinRoomBtn');
    const createForm = document.getElementById('createRoomForm');
    const joinForm = document.getElementById('joinRoomForm');
    const headerPendingBtn = document.getElementById('headerPendingBtn');
    const addRoommateBtn = document.getElementById('addRoommateBtn');
    const changeAdminPinBtn = document.getElementById('changeAdminPinBtn');

    if (tabCreateBtn) {
      tabCreateBtn.addEventListener('click', () => {
        triggerHaptic();
        tabCreateBtn.classList.add('active');
        tabJoinBtn?.classList.remove('active');
        if (createForm) createForm.style.display = 'block';
        if (joinForm) joinForm.style.display = 'none';
      });
    }

    if (tabJoinBtn) {
      tabJoinBtn.addEventListener('click', () => {
        triggerHaptic();
        tabJoinBtn.classList.add('active');
        tabCreateBtn?.classList.remove('active');
        if (joinForm) joinForm.style.display = 'block';
        if (createForm) createForm.style.display = 'none';
      });
    }

    if (createForm) {
      createForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        triggerHaptic();
        const name = document.getElementById('gateAdminName')?.value || '';
        const phone = document.getElementById('gateAdminPhone')?.value || '';
        const group = document.getElementById('gateGroupName')?.value || 'My Flat';
        const pin = (document.getElementById('gateAdminPin')?.value || '').trim();

        if (!name.trim()) {
          alert('Please enter your name.');
          return;
        }
        if (!pin) {
          alert('Please enter an Admin Security PIN.');
          return;
        }
        await RoomManager.createRoom(name, phone, group, pin);
      });
    }

    if (joinForm) {
      joinForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        triggerHaptic();
        const code = document.getElementById('gateRoomCode')?.value || '';
        const phone = document.getElementById('gateUserPhone')?.value || '';
        const pin = document.getElementById('gateLoginPin')?.value || '';
        const name = document.getElementById('gateUserName')?.value || '';

        if (!code.trim()) {
          alert('Please enter the 4-digit Room Code.');
          return;
        }
        await RoomManager.enterRoom(code, phone, pin, name);
      });

      const loginPinInput = document.getElementById('gateLoginPin');
      const joinSubmitText = document.getElementById('gateJoinSubmitText');
      if (loginPinInput && joinSubmitText) {
        loginPinInput.addEventListener('input', () => {
          if (loginPinInput.value.trim().length > 0) {
            joinSubmitText.textContent = 'Admin Login';
          } else {
            joinSubmitText.textContent = 'Join Flat';
          }
        });
      }
    }

    const toggleAdminPinBtn = document.getElementById('toggleAdminPinBtn');
    const adminPinCollapse = document.getElementById('gateAdminPinCollapse');
    if (toggleAdminPinBtn && adminPinCollapse) {
      toggleAdminPinBtn.addEventListener('click', () => {
        triggerHaptic();
        const isHidden = adminPinCollapse.style.display === 'none' || !adminPinCollapse.style.display;
        adminPinCollapse.style.display = isHidden ? 'block' : 'none';
        if (isHidden) {
          document.getElementById('gateLoginPin')?.focus();
        }
      });
    }

    const shareWhatsAppBtn = document.getElementById('shareWhatsAppBtn');
    if (shareWhatsAppBtn) {
      shareWhatsAppBtn.addEventListener('click', () => {
        shareFlatInvite();
      });
    }

    const logoutDeviceBtn = document.getElementById('logoutDeviceBtn');
    if (logoutDeviceBtn) {
      logoutDeviceBtn.addEventListener('click', () => {
        triggerHaptic();
        const code = RoomManager.activeRoom?.code || RoomManager.session?.roomCode || '';
        if (confirm(`Log out on this device only? Your flat profile stays active in #${code} and you can log back in anytime.`)) {
          RoomManager.logoutDeviceOnly();
        }
      });
    }

    const switchRoomBtn = document.getElementById('switchRoomBtn');
    if (switchRoomBtn) {
      switchRoomBtn.addEventListener('click', async () => {
        triggerHaptic();
        const isAdmin = RoomManager.isAdmin();
        const otherMembers = (RoomManager.activeRoom?.members || []).filter(m =>
          !RoomManager.findMatchingMember([m], {
            id: RoomManager.session?.memberId,
            name: RoomManager.session?.name,
            phone: RoomManager.session?.phone
          })
        );

        let msg = 'Leave this flat permanently? You will be removed from the member list for all flatmates.';
        if (isAdmin && otherMembers.length > 0) {
          msg = `You are the Flat Admin. Leaving permanently will remove you for all flatmates and automatically transfer Admin rights to ${otherMembers[0].name}. Continue?`;
        } else if (otherMembers.length === 0) {
          msg = 'You are the last member in this flat. Leaving will delete this flat permanently. Continue?';
        }

        if (confirm(msg)) {
          switchRoomBtn.disabled = true;
          try {
            await RoomManager.leaveRoom();
          } finally {
            switchRoomBtn.disabled = false;
          }
        }
      });
    }

    const saveNewAdminPinBtn = document.getElementById('saveNewAdminPinBtn');
    if (saveNewAdminPinBtn) {
      saveNewAdminPinBtn.addEventListener('click', async () => {
        triggerHaptic();
        await RoomManager.saveNewAdminPin();
      });
    }

    const newAdminPinInput = document.getElementById('newAdminPinInput');
    if (newAdminPinInput) {
      newAdminPinInput.addEventListener('keydown', async (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          triggerHaptic();
          await RoomManager.saveNewAdminPin();
        }
      });
    }

    if (headerPendingBtn) {
      headerPendingBtn.addEventListener('click', () => {
        triggerHaptic();
        const settingsModal = document.getElementById('settingsModal');
        if (settingsModal) {
          settingsModal.classList.add('active');
          document.querySelectorAll('.sub-tab').forEach(t => {
            t.classList.toggle('active', t.getAttribute('data-subtab') === 'members');
          });
          document.querySelectorAll('.subtab-content').forEach(c => {
            c.classList.toggle('active', c.id === 'subtab-members');
          });
          RoomManager.renderSettingsMembersTab();
        }
      });
    }

    if (addRoommateBtn) {
      addRoommateBtn.addEventListener('click', () => {
        triggerHaptic();
        const name = prompt('Enter flatmate name:');
        if (name && name.trim()) {
          const phone = prompt('Enter flatmate mobile number (optional):') || '';
          RoomManager.addMemberDirectly(name.trim(), phone.trim());
        }
      });
    }

    if (changeAdminPinBtn) {
      changeAdminPinBtn.addEventListener('click', () => {
        triggerHaptic();
        requireAdminPassword(async () => {
          const newPin = prompt('Enter new Admin Security PIN:');
          if (newPin && newPin.trim()) {
            const cleanNewPin = newPin.trim();
            const roomCode = RoomManager.activeRoom?.code || RoomManager.session?.roomCode;
            if (roomCode && typeof FirebaseSync !== 'undefined' && typeof FirebaseSync.updateAdminPin === 'function') {
              const res = await FirebaseSync.updateAdminPin(roomCode, cleanNewPin);
              if (!res || !res.success) {
                showToast('Failed to update PIN in cloud. Try again.', 'warning');
                return;
              }
            }
            CONFIG.adminPassword = cleanNewPin;
            if (RoomManager.activeRoom) {
              RoomManager.activeRoom.adminPin = cleanNewPin;
              RoomManager.saveActiveRoom();
            }
            showToast('Admin security PIN updated across all devices!', 'success');
          }
        });
      });
    }

    const cancelRequestBtn = document.getElementById('gateCancelRequestBtn');
    if (cancelRequestBtn) {
      cancelRequestBtn.addEventListener('click', async () => {
        triggerHaptic();
        const pendingRaw = localStorage.getItem('tiffin_pending_join_req');
        if (pendingRaw) {
          try {
            const p = JSON.parse(pendingRaw);
            await RoomManager.cancelJoinRequest(p.roomCode, p.requestId);
          } catch (e) {
            RoomManager.showGateModal('join');
          }
        } else {
          RoomManager.showGateModal('join');
        }
      });
    }

    const approvalToggle = document.getElementById('requireApprovalToggle');
    if (approvalToggle) {
      approvalToggle.addEventListener('change', async () => {
        triggerHaptic();
        if (!RoomManager.isAdmin()) {
          showToast('Only Flat Admin can change approval settings.', 'warning');
          approvalToggle.checked = RoomManager.activeRoom?.requireApproval !== false;
          return;
        }
        if (!RoomManager.activeRoom) return;
        const enabled = approvalToggle.checked;
        RoomManager.activeRoom.requireApproval = enabled;
        RoomManager.saveActiveRoom();
        if (typeof FirebaseSync !== 'undefined' && FirebaseSync.updateRoomMetadata) {
          await FirebaseSync.updateRoomMetadata(RoomManager.activeRoom.code, { requireApproval: enabled });
        }
        SyncEngine.broadcast({
          type: 'room_roster_changed',
          roomCode: RoomManager.activeRoom.code,
          reason: 'metadata_updated'
        });
        showToast(enabled ? 'Admin approval enabled for new members' : 'Admin approval disabled (anyone with code can join)');
      });
    }

    const adminJoinViewBtn = document.getElementById('adminJoinViewMembersBtn');
    const adminJoinDismissBtn = document.getElementById('adminJoinDismissBtn');
    const adminJoinBanner = document.getElementById('adminJoinNoticeBanner');

    if (adminJoinViewBtn) {
      adminJoinViewBtn.addEventListener('click', () => {
        triggerHaptic();
        if (adminJoinBanner) adminJoinBanner.style.display = 'none';
        const settingsBtn = document.getElementById('headerSettingsBtn');
        if (settingsBtn) settingsBtn.click();
        const tab = document.querySelector('.sub-tab[data-subtab="members"]');
        if (tab) tab.click();
      });
    }

    if (adminJoinDismissBtn) {
      adminJoinDismissBtn.addEventListener('click', () => {
        triggerHaptic();
        if (adminJoinBanner) adminJoinBanner.style.display = 'none';
      });
    }
  }

  // --- Invoice Modal Controls ---
  function setupInvoiceModalControls() {
    const modal = document.getElementById('invoiceModal');
    const closeBtn = document.getElementById('closeInvoiceModalBtn');
    const printBtn = document.getElementById('invoicePrintActionBtn');

    if (closeBtn && modal) {
      closeBtn.addEventListener('click', () => {
        modal.classList.remove('active');
      });
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.remove('active');
      });
    }

    if (printBtn) {
      printBtn.addEventListener('click', () => {
        triggerHaptic();
        window.print();
      });
    }
  }

  // --- Startup Notification Permission & Welcome Dialog ---
  function showStartupWelcomePrompt() {
    if (localStorage.getItem('tiffin_welcome_greeted')) return;
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      localStorage.setItem('tiffin_welcome_greeted', 'true');
      return;
    }

    const modal = document.getElementById('notificationPromptModal');
    const title = document.getElementById('welcomeModalTitle');
    const sub = document.getElementById('welcomeModalSub');

    const groupName = RoomManager.activeRoom?.name || RoomManager.session?.groupName || 'Tiffin Tracker';
    if (title) title.textContent = `Welcome to ${groupName}`;
    if (sub) sub.textContent = `Turn on notifications so you get alerted when flatmates update dinner menus or expenses.`;

    if (modal) {
      modal.classList.add('active');
    }
  }

  function setupNotificationStartupPrompt() {
    const modal = document.getElementById('notificationPromptModal');
    const allowBtn = document.getElementById('allowStartNotificationBtn');
    const dismissBtn = document.getElementById('dismissStartNotificationBtn');

    if (allowBtn) {
      allowBtn.addEventListener('click', async () => {
        triggerHaptic();
        localStorage.setItem('tiffin_welcome_greeted', 'true');
        modal?.classList.remove('active');
        try {
          const granted = await NotificationManager.requestPermission(true);
          if (granted) {
            showToast('🔔 Phone alerts enabled! You will be notified of mess updates.');
          } else {
            showToast('Notification permission dismissed.');
          }
        } catch (e) {}
      });
    }

    if (dismissBtn) {
      dismissBtn.addEventListener('click', () => {
        triggerHaptic();
        localStorage.setItem('tiffin_welcome_greeted', 'true');
        modal?.classList.remove('active');
      });
    }
  }

  // --- Cloud Sync & Room Controls ---
  function setupCloudSyncControls() {
    const statusBtn = document.getElementById('liveSyncStatusBtn');
    const modal = document.getElementById('cloudSyncModal');
    const closeBtn = document.getElementById('closeCloudSyncBtn');
    const roomInput = document.getElementById('roomCodeInput');
    const saveRoomBtn = document.getElementById('saveRoomCodeBtn');
    const forceSyncBtn = document.getElementById('forceSyncCloudBtn');
    const copyRoomLinkBtn = document.getElementById('copyRoomShareLinkBtn');

    if (statusBtn && modal) {
      statusBtn.addEventListener('click', () => {
        triggerHaptic();
        const code = RoomManager.session?.roomCode || RoomManager.activeRoom?.code || SyncEngine.roomCode;
        if (code && typeof FirebaseSync !== 'undefined' && FirebaseSync.fetchRoomFromServer) {
          FirebaseSync.fetchRoomFromServer(code).then(snap => {
            if (snap) handleCloudSyncUpdate(snap);
          }).catch(e => {});
        }
        SyncEngine.updateStatusUI(SyncEngine.status);
        modal.classList.add('active');
      });
    }

    if (closeBtn && modal) {
      closeBtn.addEventListener('click', () => {
        modal.classList.remove('active');
      });
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.remove('active');
      });
    }

    if (saveRoomBtn && roomInput) {
      saveRoomBtn.addEventListener('click', () => {
        triggerHaptic();
        if (roomInput.value.trim()) {
          SyncEngine.setRoomCode(roomInput.value);
        }
      });
    }

    if (forceSyncBtn) {
      forceSyncBtn.addEventListener('click', () => {
        triggerHaptic();
        const code = RoomManager.session?.roomCode || RoomManager.activeRoom?.code || SyncEngine.roomCode;
        if (code && typeof FirebaseSync !== 'undefined' && FirebaseSync.fetchRoomFromServer) {
          FirebaseSync.fetchRoomFromServer(code).then(snap => {
            if (snap) {
              handleCloudSyncUpdate(snap);
              showToast('Synced latest flat data from cloud! ☁️', 'success');
            }
          }).catch(e => {});
        }
        SyncEngine.broadcastFullState('Manual broadcast');
      });
    }

    if (copyRoomLinkBtn) {
      copyRoomLinkBtn.addEventListener('click', () => {
        triggerHaptic();
        const baseUrl = window.location.href.split('#')[0];
        const link = `${baseUrl}#room=${SyncEngine.roomCode}`;
        copyToClipboard(link);
        showToast(`Copied room link (#${SyncEngine.roomCode})!`);
      });
    }
  }

  // --- Export & Sharing ---
  function setupExportAndSharing() {
    const headerShareBtn = document.getElementById('headerShareBtn');
    const copyShareUrlBtn = document.getElementById('copyShareUrlBtn');
    const copyWaSummaryBtn = document.getElementById('copyWaSummaryBtn');
    const sendDirectWaBtn = document.getElementById('sendDirectWaBtn');
    const exportCsvBtn = document.getElementById('exportCsvBtn');
    const printInvoiceBtn = document.getElementById('printInvoiceBtn');
    const backupJsonBtn = document.getElementById('backupJsonBtn');
    const importInput = document.getElementById('importJsonInput');
    const resetBtn = document.getElementById('resetToDefaultBtn');

    const copyShare = () => {
      triggerHaptic();
      shareFlatInvite();
    };

    if (headerShareBtn) headerShareBtn.addEventListener('click', copyShare);
    if (copyShareUrlBtn) copyShareUrlBtn.addEventListener('click', copyShare);

    if (exportCsvBtn) {
      exportCsvBtn.addEventListener('click', () => {
        downloadCsvExport();
      });
    }

    if (copyWaSummaryBtn) {
      copyWaSummaryBtn.addEventListener('click', () => {
        triggerHaptic();
        copyToClipboard(generateWhatsAppSummaryText());
        showToast('WhatsApp summary copied to clipboard');
      });
    }

    if (sendDirectWaBtn) {
      sendDirectWaBtn.addEventListener('click', () => {
        triggerHaptic();
        const text = encodeURIComponent(generateWhatsAppSummaryText());
        window.open(`https://api.whatsapp.com/send?text=${text}`, '_blank');
      });
    }

    // Settings Modal Share & Export Buttons
    const settingsShareLink = document.getElementById('settingsShareLinkBtn');
    if (settingsShareLink) settingsShareLink.addEventListener('click', copyShare);

    const settingsShareWA = document.getElementById('settingsShareWhatsAppBtn');
    if (settingsShareWA) {
      settingsShareWA.addEventListener('click', () => {
        triggerHaptic();
        const text = encodeURIComponent(generateWhatsAppSummaryText());
        window.open(`https://api.whatsapp.com/send?text=${text}`, '_blank');
      });
    }

    const settingsPrintInv = document.getElementById('settingsPrintInvoiceBtn');
    if (settingsPrintInv) {
      settingsPrintInv.addEventListener('click', () => {
        openInvoiceModal();
      });
    }

    const settingsExportCsv = document.getElementById('settingsExportCsvBtn');
    if (settingsExportCsv) {
      settingsExportCsv.addEventListener('click', () => {
        downloadCsvExport();
      });
    }

    if (printInvoiceBtn) {
      printInvoiceBtn.addEventListener('click', () => {
        openInvoiceModal();
      });
    }

    if (backupJsonBtn) {
      backupJsonBtn.addEventListener('click', () => {
        const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(appState, null, 2));
        const a = document.createElement('a');
        a.setAttribute('href', dataStr);
        a.setAttribute('download', `Tiffin_Ledger_Backup_${new Date().toISOString().slice(0, 10)}.json`);
        document.body.appendChild(a);
        a.click();
        a.remove();
        showToast('Backup JSON downloaded');
      });
    }

    if (importInput) {
      importInput.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (event) => {
          try {
            const imported = JSON.parse(event.target.result);
            if (imported && imported.days) {
              appState = imported;
              logActivity(SyncEngine.identity, 'Restored Backup', 'Loaded JSON backup');
              persistAndBroadcast({
                type: 'full_sync',
                state: appState,
                reason: 'Imported backup JSON'
              });
              showToast('Ledger successfully restored from JSON!');
            }
          } catch (err) {
            alert('Invalid backup JSON file.');
          }
        };
        reader.readAsText(file);
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        requireAdminPassword(() => {
          appState = getDefaultDataForMonth(currentYear, currentMonth);
          selectedDay = CONFIG.todayDay;
          logActivity(SyncEngine.identity, 'Admin Action', 'Reset ledger to default starting data');
          persistAndBroadcast({
            type: 'full_sync',
            state: appState,
            reason: 'Reset to default data'
          });
          renderAll();
          showToast('Ledger reset to default');
        });
      });
    }
  }

  function downloadCsvExport() {
    triggerHaptic();
    const rates = getRates();
    const provider = appState.provider || CONFIG.defaultProvider;
    const totals = getFlatTotals();
    const room = RoomManager.activeRoom || { name: 'My Flat', code: SyncEngine.roomCode || 'ROOM' };
    const monthName = MONTH_NAMES[currentMonth - 1];

    let csv = "\uFEFF"; // UTF-8 BOM for Excel
    csv += "TIFFIN TRACKER - MONTHLY EXPENSE REPORT\n";
    csv += `Month,${monthName} ${currentYear}\n`;
    csv += `Group / Room,"${room.name.replace(/"/g, '""')} (#${room.code})"\n`;
    csv += `Tiffin Provider,"${(provider.name || 'Not configured').replace(/"/g, '""')} (UPI: ${(provider.upi || 'Not configured').replace(/"/g, '""')})"\n`;
    csv += `Rates Snapshot,"Half: Rs.${rates.half}, Full: Rs.${rates.full}, Special: Rs.${rates.special}, Milk: Rs.${rates.amulPacket || 35}"\n\n`;

    // Section 1: Roommate Summary Table
    csv += "MEMBER MONTHLY SUMMARY\n";
    csv += "#,Name,Phone,Half Meals,Full Meals,Special Meals,Total Meals,Tiffin Cost (Rs),Milk Packets,Milk Cost (Rs),Total Payable (Rs)\n";

    ROOMMATES.forEach((r, idx) => {
      const stats = getRoommateMonthlyStats(r.id);
      const combinedDue = stats.tiffinTotal + stats.milkTotal;
      csv += `${idx + 1},"${r.name.replace(/"/g, '""')}","${r.phone || ''}",${stats.halfCount},${stats.fullCount},${stats.specialCount},${stats.totalMeals},${stats.tiffinTotal},${stats.milkPackets},${stats.milkTotal},${combinedDue}\n`;
    });

    csv += `TOTALS,,,,,,${totals.totalMeals},${totals.tiffinTotal},,${totals.milkTotal},${totals.combinedTotal}\n\n`;

    // Section 2: Daily Attendance Matrix
    csv += "DAILY ATTENDANCE & MEAL MATRIX\n";
    let headerRow = "Date,Day,Dish / Sabzi";
    ROOMMATES.forEach(r => {
      headerRow += `,"${r.name.replace(/"/g, '""')} Lunch","${r.name.replace(/"/g, '""')} Dinner"`;
    });
    headerRow += ",Day Total (Rs)\n";
    csv += headerRow;

    for (let d = 1; d <= CONFIG.daysInMonth; d++) {
      const day = appState.days[d];
      if (!day) continue;
      const dayCost = getDayTotalCost(d);
      let row = `"${day.dateFormatted}","${day.dayOfWeek}","${(day.sabzi || '').replace(/"/g, '""')}"`;

      ROOMMATES.forEach(r => {
        const m = day.meals?.[r.id] || { lunch: '', dinner: '' };
        row += `,"${m.lunch || ''}","${m.dinner || ''}"`;
      });

      row += `,${dayCost}\n`;
      csv += row;
    }

    // Daily Matrix Footer
    let footerRow = "TOTAL,,,";
    ROOMMATES.forEach(r => {
      const stats = getRoommateMonthlyStats(r.id);
      footerRow += `,"Rs.${stats.tiffinTotal}",`;
    });
    footerRow += `,"Rs.${totals.tiffinTotal}"\n`;
    csv += footerRow;

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `Tiffin_Expense_${room.code}_${MONTH_SHORTS[currentMonth - 1]}_${currentYear}.csv`);
    document.body.appendChild(link);
    link.click();
    link.remove();
    showToast('Downloaded detailed Tiffin Expense CSV!');
  }

  function setupTheme() {
    document.documentElement.setAttribute('data-theme', 'dark');
    localStorage.setItem('tiffin_theme', 'dark');
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', 'dark');
    localStorage.setItem('tiffin_theme', 'dark');
  }

  // --- Luxury Floating Dynamic Island Status Notifications ---
  let activeToastTimer = null;
  function showToast(message, type = 'info', duration = 2800) {
    const container = document.getElementById('toastContainer');
    if (!container || !message) return;

    // Remove any previous toast cleanly to prevent stacking/flicker
    const oldToasts = container.querySelectorAll('.toast');
    oldToasts.forEach(t => t.remove());

    const icons = {
      success: `<svg viewBox="0 0 24 24" fill="none" stroke="#00d26a" stroke-width="2.5" width="16" height="16"><polyline points="20 6 9 17 4 12"/></svg>`,
      warning: `<svg viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2.5" width="16" height="16"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
      error: `<svg viewBox="0 0 24 24" fill="none" stroke="#ff3b5c" stroke-width="2.5" width="16" height="16"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>`,
      info: `<svg viewBox="0 0 24 24" fill="none" stroke="#00d4ff" stroke-width="2.5" width="16" height="16"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`
    };

    const iconHtml = icons[type] || icons.info;
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.innerHTML = `
      <div class="toast-icon-wrap">${iconHtml}</div>
      <span class="toast-msg">${escapeHtml(message)}</span>
    `;
    container.appendChild(toast);

    if (activeToastTimer) clearTimeout(activeToastTimer);
    activeToastTimer = setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(-14px) scale(0.95)';
      toast.style.transition = 'all 0.28s cubic-bezier(0.16, 1, 0.3, 1)';
      setTimeout(() => toast.remove(), 280);
    }, duration);
  }

  function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text);
    } else {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }
  }

  function triggerHaptic() {
    // Haptics disabled per user request
  }

  function capitalize(str) {
    if (!str) return '';
    return str.charAt(0).toUpperCase() + str.slice(1);
  }

  function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function purgeServiceWorkers() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then(registrations => {
        for (const reg of registrations) {
          reg.unregister();
        }
      }).catch(() => {});
    }
  }

  function dismissSplash() {
    const splash = document.getElementById('appSplashOverlay');
    if (splash && !splash.dataset.dismissed) {
      splash.dataset.dismissed = 'true';
      splash.classList.add('splash-fade-out');
      setTimeout(() => {
        splash.remove();
      }, 360);
    }
  }

  // =========================================================================
  // TIFFIN MENU POLLS UI & REAL-TIME VOTING
  // =========================================================================
  let highlightedPollId = null;
  let localPollReminderTimer = null;

  function getPollIdentity() {
    const roomCode = (RoomManager.session?.roomCode || RoomManager.activeRoom?.code || SyncEngine.roomCode || '').trim().toUpperCase();
    const memberId = RoomManager.session?.memberId || RoomManager.session?.id || (SyncEngine.identity ? SyncEngine.identity.toLowerCase().replace(/[^a-z0-9_-]/g, '_') : 'member');
    const memberName = RoomManager.session?.name || SyncEngine.identity || 'Flatmate';
    const isAdmin = typeof RoomManager.isAdmin === 'function' ? RoomManager.isAdmin() : (RoomManager.session?.role === 'admin');
    return { roomCode, memberId, memberName, isAdmin };
  }

  function openPollsModal(pollId = null) {
    highlightedPollId = pollId || null;
    const modal = document.getElementById('pollsModal');
    const createForm = document.getElementById('createPollForm');
    const qInput = document.getElementById('pollQuestionInput');
    if (modal) {
      modal.classList.add('active');
      const { roomCode } = getPollIdentity();
      const polls = (window.FirebaseSync && Array.isArray(window.FirebaseSync.latestPolls))
        ? window.FirebaseSync.latestPolls
        : [];
      const activeCount = polls.filter((p) => p.status === 'active').length;
      if (createForm && activeCount === 0) {
        createForm.style.display = 'flex';
        if (qInput && !qInput.value.trim()) {
          qInput.value = "What should be today's tiffin menu?";
        }
      }
      renderPolls(polls);
      if (roomCode && window.FirebaseSync && typeof window.FirebaseSync.fetchPollsFromServer === 'function') {
        window.FirebaseSync.fetchPollsFromServer(roomCode);
      }
    }
  }

  function syncLocalPollReminder(unvotedPoll) {
    if (localPollReminderTimer) {
      clearInterval(localPollReminderTimer);
      localPollReminderTimer = null;
    }
    if (!unvotedPoll) return;

    try {
      const seenRaw = localStorage.getItem('tiffin_notified_polls') || '[]';
      const seen = JSON.parse(seenRaw);
      const { memberId } = getPollIdentity();
      if (!seen.includes(unvotedPoll.id) && unvotedPoll.createdBy !== memberId) {
        seen.push(unvotedPoll.id);
        localStorage.setItem('tiffin_notified_polls', JSON.stringify(seen.slice(-30)));
        if (typeof window.playJoinAlertChime === 'function') window.playJoinAlertChime();
        showToast(`📊 New Poll: ${unvotedPoll.question}`, 'info', 4000);
        if (window.NativeBridge && typeof window.NativeBridge.sendNotification === 'function') {
          window.NativeBridge.sendNotification(
            `📊 New Tiffin Poll from ${unvotedPoll.createdByName || 'Flatmate'}`,
            unvotedPoll.question,
            `poll-${unvotedPoll.id}`
          );
        }
      }
    } catch (e) {}

    // 5-minute recurring local reminder while poll remains unvoted
    localPollReminderTimer = setInterval(() => {
      const { memberId } = getPollIdentity();
      const latest = (window.FirebaseSync && Array.isArray(window.FirebaseSync.latestPolls))
        ? window.FirebaseSync.latestPolls
        : [];
      const stillPending = latest.find((p) => p.status === 'active' && !(p.votes && p.votes[memberId]));
      if (!stillPending) {
        clearInterval(localPollReminderTimer);
        localPollReminderTimer = null;
        return;
      }
      if (window.NativeBridge && typeof window.NativeBridge.sendNotification === 'function') {
        window.NativeBridge.sendNotification(
          '⏰ Vote Reminder: Tiffin Poll',
          stillPending.question,
          `poll-${stillPending.id}`
        );
      }
      showToast(`⏰ Reminder: Vote on "${stillPending.question}"`, 'warning', 3500);
    }, 5 * 60 * 1000);
  }

  function renderPolls(polls = []) {
    const listEl = document.getElementById('pollsListContainer');
    const badgeEl = document.getElementById('activePollBadge');
    const heroBtn = document.getElementById('openPollsModalBtn');
    const heroTitle = document.getElementById('pollHeroTitle');
    const heroSub = document.getElementById('pollHeroSub');
    const bannerEl = document.getElementById('pendingPollBanner');
    const bannerTitleEl = document.getElementById('pendingPollBannerTitle');
    const bannerDescEl = document.getElementById('pendingPollBannerDesc');

    const { roomCode, memberId, memberName, isAdmin } = getPollIdentity();
    const activePolls = polls.filter((p) => p.status === 'active');

    if (badgeEl) {
      if (activePolls.length > 0) {
        badgeEl.textContent = String(activePolls.length);
        badgeEl.style.display = 'inline-flex';
      } else {
        badgeEl.style.display = 'none';
      }
    }

    const unvotedPoll = activePolls.find((p) => !(p.votes && p.votes[memberId]));
    syncLocalPollReminder(unvotedPoll);

    if (heroBtn) {
      heroBtn.classList.toggle('has-pending', Boolean(unvotedPoll));
      if (heroTitle && heroSub) {
        if (unvotedPoll) {
          heroTitle.textContent = `Vote: ${unvotedPoll.question}`;
          heroSub.textContent = `Asked by ${unvotedPoll.createdByName || 'Flatmate'} • Tap to vote now`;
        } else if (activePolls.length > 0) {
          heroTitle.textContent = `${activePolls.length} Active Menu Poll${activePolls.length > 1 ? 's' : ''}`;
          heroSub.textContent = 'You voted • Tap to see live results';
        } else {
          heroTitle.textContent = 'Tiffin Menu Poll';
          heroSub.textContent = 'Ask flatmates what to cook today';
        }
      }
    }

    if (bannerEl) {
      if (unvotedPoll) {
        if (bannerTitleEl) bannerTitleEl.textContent = `📊 Menu Poll: ${unvotedPoll.question}`;
        if (bannerDescEl) bannerDescEl.textContent = `Asked by ${unvotedPoll.createdByName || 'Flatmate'} • Tap Vote Now`;
        bannerEl.style.display = 'flex';
        bannerEl.dataset.pollId = unvotedPoll.id;
      } else {
        bannerEl.style.display = 'none';
      }
    }

    if (!listEl) return;
    if (!polls || polls.length === 0) {
      listEl.innerHTML = '<div class="polls-empty-state">No polls yet. Tap "+ New Poll" to ask your flatmates!</div>';
      return;
    }

    listEl.innerHTML = '';
    polls.forEach((poll) => {
      const card = document.createElement('div');
      card.className = 'poll-card' + (highlightedPollId && poll.id === highlightedPollId ? ' is-highlighted' : '');

      const votesMap = poll.votes || {};
      const myVote = votesMap[memberId] ? votesMap[memberId].optionId : null;
      const options = Array.isArray(poll.options) ? poll.options : [];
      const totalVotes = options.reduce((sum, o) => sum + Number(o.votes || 0), 0);
      const isClosed = poll.status !== 'active';

      const header = document.createElement('div');
      header.className = 'poll-card-header';
      const qEl = document.createElement('h4');
      qEl.className = 'poll-card-question';
      qEl.textContent = poll.question || 'Tiffin Menu Poll';
      const statusPill = document.createElement('span');
      statusPill.className = `poll-status-pill ${isClosed ? 'closed' : 'active'}`;
      statusPill.textContent = isClosed ? 'Closed' : 'Active';
      header.appendChild(qEl);
      header.appendChild(statusPill);
      card.appendChild(header);

      const meta = document.createElement('div');
      meta.className = 'poll-card-meta';
      const remCount = Number(poll.reminderCount || 0);
      meta.textContent = `By ${poll.createdByName || 'Flatmate'} • ${totalVotes} vote${totalVotes === 1 ? '' : 's'}${remCount > 0 ? ` • ${remCount} reminder${remCount === 1 ? '' : 's'} sent` : ''}`;
      card.appendChild(meta);

      const optsList = document.createElement('div');
      optsList.className = 'poll-options-list';

      options.forEach((opt) => {
        const optVotes = Number(opt.votes || 0);
        const pct = totalVotes > 0 ? Math.round((optVotes / totalVotes) * 100) : 0;
        const isSelected = myVote === opt.id;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'poll-option-btn' + (isSelected ? ' selected' : '');
        btn.disabled = isClosed;

        const bar = document.createElement('div');
        bar.className = 'poll-option-bar';
        bar.style.width = `${pct}%`;
        btn.appendChild(bar);

        const content = document.createElement('div');
        content.className = 'poll-option-content';
        const lbl = document.createElement('span');
        lbl.className = 'poll-option-label';
        lbl.textContent = `${isSelected ? '✓ ' : ''}${opt.label}`;
        const stats = document.createElement('span');
        stats.className = 'poll-option-stats';
        stats.textContent = `${optVotes} (${pct}%)`;
        content.appendChild(lbl);
        content.appendChild(stats);
        btn.appendChild(content);

        const voterNames = Object.values(votesMap)
          .filter((v) => v && v.optionId === opt.id && v.memberName)
          .map((v) => v.memberName);
        if (voterNames.length > 0) {
          const votersEl = document.createElement('div');
          votersEl.className = 'poll-option-voters';
          votersEl.textContent = voterNames.join(', ');
          btn.appendChild(votersEl);
        }

        if (!isClosed) {
          btn.addEventListener('click', async () => {
            if (!roomCode || !window.FirebaseSync) return;
            triggerHaptic();
            btn.disabled = true;
            const res = await window.FirebaseSync.castVote(roomCode, poll.id, opt.id, memberId, memberName);
            if (res && res.success) {
              showToast(`Voted for "${opt.label}"`, 'success', 1800);
            } else {
              showToast(res?.error || 'Could not record vote', 'error');
              btn.disabled = false;
            }
          });
        }

        optsList.appendChild(btn);
      });

      card.appendChild(optsList);

      const canClose = !isClosed && (isAdmin || poll.createdBy === memberId);
      if (!isClosed) {
        const footer = document.createElement('div');
        footer.className = 'poll-card-footer';
        const hint = document.createElement('span');
        hint.className = 'poll-card-meta';
        hint.textContent = myVote ? 'Tap another option to change vote' : 'Tap an option to vote';
        footer.appendChild(hint);

        const actionsWrap = document.createElement('div');
        actionsWrap.style.display = 'flex';
        actionsWrap.style.gap = '6px';

        const remindBtn = document.createElement('button');
        remindBtn.type = 'button';
        remindBtn.className = 'pill-btn-ghost btn-xs';
        remindBtn.textContent = '🔔 Remind';
        remindBtn.addEventListener('click', async () => {
          if (!roomCode || !window.FirebaseSync) return;
          remindBtn.disabled = true;
          await window.FirebaseSync.sendRoomNotification({
            roomCode,
            title: '⏰ Vote Reminder: Tiffin Poll',
            body: poll.question,
            tag: `poll-${poll.id}`,
            data: { roomCode, pollId: poll.id, type: 'poll_reminder' }
          });
          showToast('Reminder sent to flatmates 🔔', 'info');
          setTimeout(() => { remindBtn.disabled = false; }, 4000);
        });
        actionsWrap.appendChild(remindBtn);

        if (canClose) {
          const closeBtn = document.createElement('button');
          closeBtn.type = 'button';
          closeBtn.className = 'pill-btn-ghost btn-xs';
          closeBtn.textContent = 'Close Poll';
          closeBtn.addEventListener('click', async () => {
            if (!roomCode || !window.FirebaseSync) return;
            const res = await window.FirebaseSync.closePoll(roomCode, poll.id);
            if (res && res.success) showToast('Poll closed', 'info');
          });
          actionsWrap.appendChild(closeBtn);
        }

        footer.appendChild(actionsWrap);
        card.appendChild(footer);
      }

      listEl.appendChild(card);
    });
  }

  function setupPollControls() {
    const modal = document.getElementById('pollsModal');
    const openBtn = document.getElementById('openPollsModalBtn');
    const closeBtn = document.getElementById('closePollsModalBtn');
    const voteNowBtn = document.getElementById('pendingPollVoteNowBtn');
    const toggleCreateBtn = document.getElementById('toggleCreatePollBtn');
    const cancelCreateBtn = document.getElementById('cancelCreatePollBtn');
    const createForm = document.getElementById('createPollForm');
    const addOptBtn = document.getElementById('addPollOptionBtn');
    const optsContainer = document.getElementById('pollOptionsInputs');

    if (openBtn) openBtn.addEventListener('click', () => { triggerHaptic(); openPollsModal(); });
    if (voteNowBtn) {
      voteNowBtn.addEventListener('click', () => {
        triggerHaptic();
        const bannerEl = document.getElementById('pendingPollBanner');
        openPollsModal(bannerEl?.dataset?.pollId || null);
      });
    }
    if (closeBtn && modal) {
      closeBtn.addEventListener('click', () => modal.classList.remove('active'));
    }
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.remove('active');
      });
    }

    if (toggleCreateBtn && createForm) {
      toggleCreateBtn.addEventListener('click', () => {
        const isHidden = createForm.style.display === 'none';
        createForm.style.display = isHidden ? 'flex' : 'none';
        const qInput = document.getElementById('pollQuestionInput');
        if (isHidden && qInput && !qInput.value.trim()) {
          qInput.value = "What should be today's tiffin menu?";
        }
      });
    }
    const quickChips = document.getElementById('pollQuickChips');
    if (quickChips && optsContainer) {
      quickChips.addEventListener('click', (e) => {
        const chip = e.target.closest('.poll-quick-chip');
        if (!chip) return;
        const dish = chip.dataset.dish;
        if (!dish) return;
        const inputs = Array.from(optsContainer.querySelectorAll('.poll-opt-input'));
        if (inputs.some((i) => i.value.trim().toLowerCase() === dish.toLowerCase())) {
          showToast(`"${dish}" is already added`, 'info', 1400);
          return;
        }
        const emptyInput = inputs.find((i) => !i.value.trim());
        if (emptyInput) {
          emptyInput.value = dish;
        } else if (inputs.length < 6 && addOptBtn) {
          addOptBtn.click();
          const updated = Array.from(optsContainer.querySelectorAll('.poll-opt-input'));
          const last = updated[updated.length - 1];
          if (last) last.value = dish;
        } else {
          showToast('Maximum 6 options allowed', 'warning');
        }
      });
    }
    if (cancelCreateBtn && createForm) {
      cancelCreateBtn.addEventListener('click', () => {
        createForm.style.display = 'none';
      });
    }

    if (addOptBtn && optsContainer) {
      addOptBtn.addEventListener('click', () => {
        const count = optsContainer.querySelectorAll('.poll-opt-input-row').length;
        if (count >= 6) {
          showToast('Maximum 6 options allowed', 'warning');
          return;
        }
        const row = document.createElement('div');
        row.className = 'poll-opt-input-row';
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'poll-input poll-opt-input';
        inp.placeholder = `Option ${count + 1}`;
        inp.maxLength = 60;
        inp.required = true;
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'poll-opt-remove-btn';
        rm.textContent = '✕';
        rm.addEventListener('click', () => row.remove());
        row.appendChild(inp);
        row.appendChild(rm);
        optsContainer.appendChild(row);
      });
    }

    if (createForm) {
      createForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const { roomCode, memberId, memberName } = getPollIdentity();
        if (!roomCode) {
          showToast('Join or create a flat first!', 'warning');
          return;
        }

        const qInput = document.getElementById('pollQuestionInput');
        const deadlineSelect = document.getElementById('pollDeadlineSelect');
        const submitBtn = document.getElementById('launchPollSubmitBtn');

        const question = qInput ? qInput.value.trim() : '';
        const options = Array.from(createForm.querySelectorAll('.poll-opt-input'))
          .map((i) => i.value.trim())
          .filter(Boolean);
        const deadlineMinutes = deadlineSelect ? Number(deadlineSelect.value || 0) : 0;

        if (!question || options.length < 2) {
          showToast('Enter a question and at least 2 options.', 'warning');
          return;
        }

        if (submitBtn) submitBtn.disabled = true;
        const res = await window.FirebaseSync.createPoll(roomCode, {
          question,
          options,
          deadlineMinutes,
          createdBy: memberId,
          createdByName: memberName
        });
        if (submitBtn) submitBtn.disabled = false;

        if (res && res.success) {
          showToast('Poll launched! Flatmates notified 📊', 'success');
          createForm.reset();
          createForm.style.display = 'none';
          if (optsContainer) {
            const rows = optsContainer.querySelectorAll('.poll-opt-input-row');
            rows.forEach((r, idx) => { if (idx >= 2) r.remove(); });
          }
        } else {
          showToast(res?.error || 'Failed to launch poll', 'error');
        }
      });
    }

    if (window.FirebaseSync && typeof window.FirebaseSync.onPollsChange === 'function') {
      window.FirebaseSync.onPollsChange((polls) => renderPolls(polls));
    }
  }

  // Absolute safety timeout: never trap user on splash screen under any circumstances
  setTimeout(dismissSplash, 2000);
  window.addEventListener('load', () => setTimeout(dismissSplash, 800));

  // Initialize App on DOM Ready
  document.addEventListener('DOMContentLoaded', () => {
    try {
      setupTheme();
      setupNavigation();
      setupMonthControls();
      setupSheetFilterControls();
      setupDateControls();
      setupSabziControls();
      setupFastActions();
      setupUpiControls();
      setupAmulControls();
      setupSettingsControls();
      setupHeaderIdentityControls();
      setupPasswordPromptControls();
      setupCloudSyncControls();
      setupExportAndSharing();
      setupRoomAccessControls();
      setupInvoiceModalControls();
      setupPollControls();
      purgeServiceWorkers();

      // Initialize Room & Multi-Tenant Access Gate
      RoomManager.init();

      updateMonthUI();
      populateDateSelectors();

      // Initialize notification status and startup permission prompt
      NotificationManager.updateUI();
      setupNotificationStartupPrompt();

      // Start Real-Time Cloud Sync Engine
      SyncEngine.init();

      // Catch up sync when user returns to app (Throttled to avoid render storms)
      let lastVisibilityCatchup = 0;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          const now = Date.now();
          if (now - lastVisibilityCatchup > 30000) {
            lastVisibilityCatchup = now;
            SyncEngine.catchUp();
          }
        }
      });

      // Initial Full Render
      renderAll();
    } catch (err) {
      console.error('Fatal initialization error:', err);
    } finally {
      // Dismiss startup brand reveal splash smoothly
      setTimeout(dismissSplash, 400);
    }
  });

})();
