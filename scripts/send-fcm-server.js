/**
 * Tiffin Tracker - Standalone FCM Push Notification Dispatcher & Server
 * Implements Google FCM HTTP v1 API with Firebase Admin SDK and Service Account authentication.
 * 
 * Features:
 * 1. Live Firestore Queue Listener: Listens for notifications enqueued by mobile clients and dispatches instantly.
 * 2. HTTP REST API Server (matching FCM v1 backend architecture):
 *    - POST /send: Sends 1-to-1 or room-targeted push notifications
 *    - POST /broadcast: Sends topic or broadcast notifications
 *    - GET /health: Health check and connectivity diagnostics
 * 3. Automatic Token Cleanup: Invalid/unregistered tokens are purged from Firestore automatically.
 * 4. CLI Runner: --test, --room <code>, --serve
 * 
 * Usage:
 *   node scripts/send-fcm-server.js            (Starts Queue Listener + HTTP Server on port 8080)
 *   node scripts/send-fcm-server.js --test     (Runs end-to-end FCM delivery test)
 *   node scripts/send-fcm-server.js --room 4188 --title "Dinner" --body "Roti ready"
 */

const http = require('http');
const path = require('path');
const fs = require('fs');

const serviceAccountPath = path.resolve(__dirname, '../service-account.json');

if (!fs.existsSync(serviceAccountPath)) {
  console.error('[Error] service-account.json not found in root directory.');
  console.error('Please ensure service-account.json is present in the project root.');
  process.exit(1);
}

const serviceAccount = require(serviceAccountPath);

const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');

const app = initializeApp({
  credential: cert(serviceAccount)
});

const db = getFirestore(app);
const messaging = getMessaging(app);

console.log(`[FCM Server] Initialized with Google Cloud project: ${serviceAccount.project_id}`);

/**
 * Extracts recipient FCM device tokens from room document data.
 * Supports both nested fcmTokens map and top-level fcmTokens.<member> dotted keys.
 * @param {object} roomData
 * @param {string|string[]} excludeIds
 */
function extractTokens(roomData, excludeIds = '') {
  const result = [];
  const excludedSet = new Set(
    (Array.isArray(excludeIds) ? excludeIds : [excludeIds])
      .filter((id) => id && id !== 'member')
      .map((id) => String(id).trim().toLowerCase())
  );

  // 1. Nested map: roomData.fcmTokens
  if (roomData.fcmTokens && typeof roomData.fcmTokens === 'object') {
    for (const [key, val] of Object.entries(roomData.fcmTokens)) {
      if (key && excludedSet.has(key.toLowerCase())) {
        continue;
      }
      const t = typeof val === 'string' ? val : val?.token;
      if (t && typeof t === 'string' && t.trim().length > 10) {
        result.push({ token: t.trim(), key: `fcmTokens.${key}`, memberId: key });
      }
    }
  }

  // 2. Dotted top-level keys: roomData['fcmTokens.member']
  for (const [key, val] of Object.entries(roomData)) {
    if (key.startsWith('fcmTokens.')) {
      const memberKey = key.slice('fcmTokens.'.length);
      if (memberKey && excludedSet.has(memberKey.toLowerCase())) {
        continue;
      }
      const t = typeof val === 'string' ? val : val?.token;
      if (t && typeof t === 'string' && t.trim().length > 10) {
        if (!result.some(r => r.token === t.trim())) {
          result.push({ token: t.trim(), key, memberId: memberKey });
        }
      }
    }
  }

  return result;
}

/**
 * Dispatches high-priority FCM notification to an array of tokens using Firebase Admin HTTP v1.
 * Uses DATA-ONLY payloads so TiffinMessagingService.onMessageReceived() is always called.
 */
async function sendToTokens(tokens, title, body, senderId = '', roomCode = '', customData = {}) {
  if (!tokens || tokens.length === 0) {
    return { successCount: 0, failureCount: 0, responses: [] };
  }

  const message = {
    tokens: tokens,
    data: {
      title: title || 'Tiffin Tracker 🍲',
      body: body || 'New update in your flat',
      roomCode: String(roomCode || ''),
      senderId: String(senderId || ''),
      timestamp: String(Date.now()),
      actionUrl: '#view-logger',
      ...Object.fromEntries(
        Object.entries(customData || {}).map(([k, v]) => [k, String(v)])
      )
    },
    android: {
      priority: 'high'
    }
  };

  const response = await messaging.sendEachForMulticast(message);
  return response;
}

/**
 * Sends a high-priority push notification to all flatmates in a room.
 */
async function sendToRoom(roomCode, title, body, senderId = '', customData = {}) {
  const cleanCode = String(roomCode).trim();
  const roomDoc = await db.collection('rooms').doc(cleanCode).get();
  if (!roomDoc.exists) {
    console.warn(`[FCM Server] Room #${cleanCode} not found in Firestore.`);
    return { successCount: 0, failureCount: 0 };
  }

  const roomData = roomDoc.data() || {};
  const tokenEntries = extractTokens(roomData, senderId);

  if (tokenEntries.length === 0) {
    console.log(`[FCM Server] No recipient tokens in room #${cleanCode} (excluding sender: "${senderId || 'none'}").`);
    return { successCount: 0, failureCount: 0 };
  }

  const tokens = tokenEntries.map(e => e.token);
  console.log(`[FCM Server] Dispatching push to ${tokens.length} flatmates in room #${cleanCode}...`);

  const response = await sendToTokens(tokens, title, body, senderId, cleanCode, customData);
  console.log(`[FCM Server] Result for room #${cleanCode}: ${response.successCount} sent, ${response.failureCount} failed.`);

  // Cleanup invalid or unregistered tokens automatically
  const keysToDelete = {};
  response.responses.forEach((result, idx) => {
    if (!result.success) {
      const errCode = result.error ? result.error.code : '';
      console.warn(`[FCM Server] Token ${tokenEntries[idx].key} failed:`, errCode);
      if (
        errCode === 'messaging/invalid-registration-token' ||
        errCode === 'messaging/registration-token-not-registered'
      ) {
        keysToDelete[tokenEntries[idx].key] = FieldValue.delete();
      }
    }
  });

  if (Object.keys(keysToDelete).length > 0) {
    await db.collection('rooms').doc(cleanCode).update(keysToDelete);
    console.log(`[FCM Server] Cleaned up ${Object.keys(keysToDelete).length} stale tokens from room #${cleanCode}.`);
  }

  return response;
}

/**
 * Real-time Firestore Notification Queue Listener (Background Dispatcher)
 */
function startQueueListener() {
  console.log('[FCM Queue] Listening for queued notifications across all rooms in Firestore...');

  db.collectionGroup('notifications')
    .where('dispatched', '==', false)
    .onSnapshot(snapshot => {
      snapshot.docChanges().forEach(async change => {
        if (change.type === 'added') {
          const doc = change.doc;
          const data = doc.data();
          const roomRef = doc.ref.parent.parent;
          const roomCode = roomRef ? roomRef.id : data.roomCode;

          if (roomCode) {
            console.log(`[FCM Queue] Processing notification "${data.title}" for room #${roomCode}...`);
            try {
              const res = await sendToRoom(
                roomCode,
                data.title || 'Tiffin Tracker',
                data.body || 'New update',
                data.senderId || '',
                data.data || {}
              );

              await doc.ref.update({
                dispatched: true,
                dispatchedAt: FieldValue.serverTimestamp(),
                successCount: res?.successCount || 0,
                failureCount: res?.failureCount || 0
              });
              console.log(`[FCM Queue] Marked notification ${doc.id} as dispatched.`);
            } catch (err) {
              console.error(`[FCM Queue] Failed to process notification ${doc.id}:`, err);
            }
          }
        }
      });
    }, error => {
      console.error('[FCM Queue] Snapshot listener error:', error);
    });
}

/**
 * Real-time Poll Listener: Dispatches initial FCM alert when a new poll is created.
 */
function startPollListener() {
  console.log('[Poll Listener] Watching for newly launched polls across all rooms...');

  db.collectionGroup('polls')
    .where('status', '==', 'active')
    .onSnapshot(snapshot => {
      snapshot.docChanges().forEach(async change => {
        if (change.type === 'added') {
          const doc = change.doc;
          const pollData = doc.data() || {};
          if (pollData.initialPushSent === true) return;

          const roomRef = doc.ref.parent.parent;
          const roomCode = roomRef ? roomRef.id : pollData.roomCode;
          if (!roomCode) return;

          const question = pollData.question || 'Vote on today\'s tiffin menu!';
          const creatorName = pollData.createdByName || 'Flatmate';
          const createdBy = pollData.createdBy || '';

          try {
            await sendToRoom(
              roomCode,
              `📊 New Tiffin Poll from ${creatorName}`,
              question,
              createdBy,
              {
                pollId: doc.id,
                type: 'poll_created',
                tag: `poll-${doc.id}`
              }
            );
            await doc.ref.update({ initialPushSent: true });
            console.log(`[Poll Listener] Sent initial push for poll ${doc.id} in #${roomCode}.`);
          } catch (err) {
            console.error(`[Poll Listener] Error dispatching poll ${doc.id}:`, err);
          }
        }
      });
    }, error => {
      console.error('[Poll Listener] Snapshot error:', error);
    });
}

/**
 * Poll Reminder Loop: Checks every 1 minute and sends 5-minute reminders to non-voters.
 */
async function runPollReminderCheck() {
  const nowMs = Date.now();
  const FIVE_MINUTES_BUFFER_MS = 4.5 * 60 * 1000;

  try {
    const activePollsSnap = await db.collectionGroup('polls')
      .where('status', '==', 'active')
      .get();

    if (activePollsSnap.empty) return;

    for (const pollDoc of activePollsSnap.docs) {
      const pollData = pollDoc.data() || {};
      const pollId = pollDoc.id;
      const roomRef = pollDoc.ref.parent.parent;
      const roomCode = roomRef ? roomRef.id : pollData.roomCode;
      if (!roomCode) continue;

      // 1. Auto-close expired polls
      if (pollData.deadline && typeof pollData.deadline.toMillis === 'function') {
        if (nowMs >= pollData.deadline.toMillis()) {
          await pollDoc.ref.update({
            status: 'closed',
            closedAt: FieldValue.serverTimestamp()
          });
          console.log(`[Poll Reminder] Auto-closed expired poll ${pollId} in #${roomCode}.`);
          continue;
        }
      }

      // 2. Respect maxReminders cap
      const maxReminders = Number(pollData.maxReminders || 12);
      const reminderCount = Number(pollData.reminderCount || 0);
      if (reminderCount >= maxReminders) continue;

      // 3. Check 5-minute interval
      const lastRefTs = pollData.lastReminderAt || pollData.createdAt;
      const lastMs = (lastRefTs && typeof lastRefTs.toMillis === 'function')
        ? lastRefTs.toMillis()
        : Number(lastRefTs || 0);
      if (lastMs > 0 && (nowMs - lastMs) < FIVE_MINUTES_BUFFER_MS) continue;

      // 4. Filter room tokens to non-voters only
      const roomDoc = await db.collection('rooms').doc(roomCode).get();
      if (!roomDoc.exists) continue;

      const roomData = roomDoc.data() || {};
      const votedIds = Object.keys(pollData.votes || {});
      const nonVoterTokens = extractTokens(roomData, votedIds);
      if (nonVoterTokens.length === 0) continue;

      const tokens = nonVoterTokens.map(e => e.token);
      const question = pollData.question || 'Tiffin menu poll is waiting for your vote!';
      await sendToTokens(tokens, '⏰ Vote Reminder: Tiffin Poll', question, '', roomCode, {
        pollId: pollId,
        type: 'poll_reminder',
        tag: `poll-${pollId}`
      });

      await pollDoc.ref.update({
        lastReminderAt: FieldValue.serverTimestamp(),
        reminderCount: FieldValue.increment(1)
      });
      console.log(`[Poll Reminder] Sent reminder #${reminderCount + 1} for ${pollId} in #${roomCode} to ${tokens.length} non-voters.`);
    }
  } catch (err) {
    console.error('[Poll Reminder] Check error:', err);
  }
}

function startPollReminderLoop() {
  console.log('[Poll Reminder] 5-minute non-voter reminder scheduler: ACTIVE (checking every 60s)');
  runPollReminderCheck();
  setInterval(runPollReminderCheck, 60 * 1000);
}

/**
 * Lightweight HTTP REST API Server
 */
function startHttpServer(port = 8080) {
  const server = http.createServer(async (req, res) => {
    // Enable CORS
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;

    // Health check endpoint
    if (req.method === 'GET' && (pathname === '/' || pathname === '/health')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'ok',
        service: 'tiffin-tracker-fcm-server',
        project: serviceAccount.project_id,
        timestamp: Date.now()
      }));
      return;
    }

    // Read JSON body for POST endpoints
    if (req.method === 'POST') {
      let bodyStr = '';
      req.on('data', chunk => { bodyStr += chunk; });
      req.on('end', async () => {
        let body = {};
        try {
          body = bodyStr ? JSON.parse(bodyStr) : {};
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid JSON payload' }));
          return;
        }

        try {
          // 1. Direct message endpoint (POST /send)
          if (pathname === '/send') {
            const { to, roomCode, title, body: msgBody, notification, senderId, data } = body;
            const notifTitle = title || notification?.title || 'Tiffin Tracker 🍲';
            const notifText = msgBody || notification?.body || 'New message';

            if (to && to.length > 20) {
              // Direct single token send (data-only)
              const singleMsg = {
                token: to,
                data: {
                  title: notifTitle,
                  body: notifText,
                  timestamp: String(Date.now()),
                  ...Object.fromEntries(Object.entries(data || {}).map(([k, v]) => [k, String(v)]))
                },
                android: {
                  priority: 'high'
                }
              };
              const msgId = await messaging.send(singleMsg);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: true, messageId: msgId }));
              return;
            } else if (roomCode) {
              // Send to all flatmates in room
              const result = await sendToRoom(roomCode, notifTitle, notifText, senderId, data);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: true, ...result }));
              return;
            } else {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Missing "to" (device token) or "roomCode"' }));
              return;
            }
          }

          // 2. Broadcast / Topic endpoint (POST /broadcast)
          if (pathname === '/broadcast') {
            const { topic = 'tiffin_broadcast', title, body: msgBody, notification, data } = body;
            const notifTitle = title || notification?.title || 'Tiffin Tracker 🍲';
            const notifText = msgBody || notification?.body || 'Announcement';

            const topicMsg = {
              topic: topic,
              data: {
                title: notifTitle,
                body: notifText,
                timestamp: String(Date.now()),
                ...Object.fromEntries(Object.entries(data || {}).map(([k, v]) => [k, String(v)]))
              },
              android: {
                priority: 'high'
              }
            };
            const msgId = await messaging.send(topicMsg);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, messageId: msgId }));
            return;
          }

          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Endpoint not found' }));
        } catch (postErr) {
          console.error('[HTTP API] Error processing request:', postErr);
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: postErr.message }));
        }
      });
      return;
    }

    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Method not allowed' }));
  });

  server.listen(port, () => {
    console.log(`[FCM Server] HTTP REST API listening on port ${port} (endpoints: POST /send, POST /broadcast, GET /health)`);
  });
}

// -----------------------------------------------------------------------------
// CLI Runner & Entry Point
// -----------------------------------------------------------------------------
const args = process.argv.slice(2);

if (args.includes('--test')) {
  console.log('[FCM Test] Running end-to-end test with first registered room...');
  db.collection('rooms').get().then(async snap => {
    let tested = false;
    for (const doc of snap.docs) {
      const roomData = doc.data();
      const tokens = extractTokens(roomData);
      if (tokens.length > 0) {
        console.log(`[FCM Test] Found room #${doc.id} with ${tokens.length} registered tokens.`);
        await sendToRoom(
          doc.id,
          'Tiffin Tracker Push Test 🍱',
          'Service account verified and FCM HTTP v1 push notifications working perfectly!'
        );
        tested = true;
        break;
      }
    }
    if (!tested) {
      console.log('[FCM Test] No rooms with registered tokens found.');
    }
    process.exit(0);
  }).catch(e => {
    console.error('[FCM Test] Error:', e);
    process.exit(1);
  });

} else if (args.includes('--room')) {
  const roomIdx = args.indexOf('--room') + 1;
  const roomCode = args[roomIdx];
  const titleIdx = args.indexOf('--title') + 1;
  const title = titleIdx > 0 ? args[titleIdx] : 'Tiffin Tracker 🍲';
  const bodyIdx = args.indexOf('--body') + 1;
  const body = bodyIdx > 0 ? args[bodyIdx] : 'New update in your flat mess';

  if (!roomCode) {
    console.error('[Error] Please specify a room code: --room <code>');
    process.exit(1);
  }

  sendToRoom(roomCode, title, body).then(() => {
    console.log('[FCM Server] Dispatched.');
    process.exit(0);
  }).catch(err => {
    console.error('[FCM Server] Error:', err);
    process.exit(1);
  });

} else {
  // Default mode: start both real-time queue listener and HTTP server
  const port = process.env.PORT || 8080;
  console.log('===============================================================');
  console.log('[FCM Dispatcher] Running in full-stack mode.');
  console.log(`1. Firestore Real-time Queue Listener: ACTIVE`);
  console.log(`2. Poll Creation & 5-Min Reminder Engine: ACTIVE`);
  console.log(`3. HTTP REST API Server: Port ${port}`);
  console.log('===============================================================');

  startQueueListener();
  startPollListener();
  startPollReminderLoop();
  startHttpServer(port);
}
