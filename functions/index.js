const functions = require('firebase-functions');
const admin = require('firebase-admin');

admin.initializeApp();

/**
 * Extracts recipient FCM device tokens from room document data.
 * Supports both nested fcmTokens map and top-level fcmTokens.<member> dotted keys.
 * @param {object} roomData - Firestore room document data
 * @param {string|string[]} excludeIds - Optional member ID(s) to exclude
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
      if (key && excludedSet.has(key.toLowerCase())) continue;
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
      if (memberKey && excludedSet.has(memberKey.toLowerCase())) continue;
      const t = typeof val === 'string' ? val : val?.token;
      if (t && typeof t === 'string' && t.trim().length > 10) {
        if (!result.some((r) => r.token === t.trim())) {
          result.push({ token: t.trim(), key, memberId: memberKey });
        }
      }
    }
  }

  return result;
}

/**
 * Helper to send a data-only FCM multicast message and clean up stale tokens.
 */
async function sendDataOnlyMulticast(roomCode, tokenEntries, dataPayload) {
  if (!tokenEntries || tokenEntries.length === 0) {
    return { successCount: 0, failureCount: 0 };
  }

  const targetTokens = tokenEntries.map((e) => e.token);
  const message = {
    tokens: targetTokens,
    data: Object.fromEntries(
      Object.entries(dataPayload || {}).map(([k, v]) => [k, String(v ?? '')])
    ),
    android: {
      priority: 'high'
    }
  };

  const response = await admin.messaging().sendEachForMulticast(message);
  console.log(`[FCM] Delivered ${response.successCount}/${targetTokens.length} messages for room #${roomCode}.`);

  const tokensToRemove = {};
  response.responses.forEach((result, idx) => {
    if (!result.success) {
      const errCode = result.error ? result.error.code : '';
      console.warn(`[FCM] Delivery failed for ${tokenEntries[idx].key}:`, errCode);
      if (
        errCode === 'messaging/invalid-registration-token' ||
        errCode === 'messaging/registration-token-not-registered'
      ) {
        tokensToRemove[tokenEntries[idx].key] = admin.firestore.FieldValue.delete();
      }
    }
  });

  if (Object.keys(tokensToRemove).length > 0) {
    await admin.firestore().collection('rooms').doc(roomCode).update(tokensToRemove);
    console.log(`[FCM] Cleaned up ${Object.keys(tokensToRemove).length} invalid tokens.`);
  }

  return response;
}

/**
 * Cloud Function: sendPushNotificationOnEvent
 * 
 * Triggers automatically whenever a client app creates a notification doc:
 * rooms/{roomCode}/notifications/{notifId}
 * 
 * 1. Reads the room's registered FCM tokens
 * 2. Filters out the sender (so you don't receive alerts for your own action)
 * 3. Dispatches high-priority push notifications to all flatmates
 * 4. Cleans up invalid/expired device tokens from Firestore
 */
exports.sendPushNotificationOnEvent = functions.firestore
  .document('rooms/{roomCode}/notifications/{notifId}')
  .onCreate(async (snap, context) => {
    const { roomCode, notifId } = context.params;
    const notifData = snap.data();

    if (!notifData) return null;

    const title = notifData.title || 'Tiffin Tracker';
    const body = notifData.body || 'New update in your flat mess';
    const senderId = notifData.senderId || '';
    const customData = notifData.data || {};

    try {
      // 1. Fetch room document to get registered flatmate device tokens
      const roomDoc = await admin.firestore().collection('rooms').doc(roomCode).get();
      if (!roomDoc.exists) {
        console.warn(`[FCM] Room #${roomCode} does not exist.`);
        return null;
      }

      const roomData = roomDoc.data() || {};
      const tokenEntries = extractTokens(roomData, senderId);

      if (tokenEntries.length === 0) {
        console.log(`[FCM] No recipient tokens found in room #${roomCode} (excluding sender: "${senderId || 'none'}").`);
        return null;
      }

      const targetTokens = tokenEntries.map(e => e.token);
      console.log(`[FCM] Sending push notification to ${targetTokens.length} flatmates in room #${roomCode}...`);

      // 2. Construct the FCM Multicast Message (DATA-ONLY — no "notification" key!)
      //
      // CRITICAL: We use data-only messages so that onMessageReceived() in
      // TiffinMessagingService.java is ALWAYS called, even when the app is
      // backgrounded or killed. If a "notification" key is present, Android's
      // system tray auto-handles display and onMessageReceived() is NEVER
      // called when the app is not in the foreground.
      const message = {
        tokens: targetTokens,
        data: {
          title: title,
          body: body,
          roomCode: String(roomCode),
          senderId: senderId,
          timestamp: String(Date.now()),
          ...Object.fromEntries(
            Object.entries(customData).map(([k, v]) => [k, String(v)])
          )
        },
        android: {
          priority: 'high'
        }
      };

      // 3. Send using modern Firebase Admin SDK Multicast API
      const response = await admin.messaging().sendEachForMulticast(message);
      console.log(`[FCM] Successfully delivered ${response.successCount}/${targetTokens.length} messages.`);

      // 4. Clean up expired / invalid tokens from Firestore automatically
      const tokensToRemove = {};
      response.responses.forEach((result, idx) => {
        if (!result.success) {
          const errCode = result.error ? result.error.code : '';
          console.warn(`[FCM] Delivery failed for ${tokenEntries[idx].key}:`, errCode);
          if (
            errCode === 'messaging/invalid-registration-token' ||
            errCode === 'messaging/registration-token-not-registered'
          ) {
            tokensToRemove[tokenEntries[idx].key] = admin.firestore.FieldValue.delete();
          }
        }
      });

      if (Object.keys(tokensToRemove).length > 0) {
        await admin.firestore().collection('rooms').doc(roomCode).update(tokensToRemove);
        console.log(`[FCM] Cleaned up ${Object.keys(tokensToRemove).length} invalid tokens.`);
      }

      // 5. Mark notification as dispatched
      await snap.ref.update({
        dispatched: true,
        dispatchedAt: admin.firestore.FieldValue.serverTimestamp(),
        successCount: response.successCount,
        failureCount: response.failureCount
      });

      return null;
    } catch (err) {
      console.error(`[FCM] Error processing notification ${notifId} in room #${roomCode}:`, err);
      return null;
    }
  });

/**
 * Cloud Function: onPollCreated
 *
 * Triggers when a new poll is created at rooms/{roomCode}/polls/{pollId}.
 * Sends a data-only high-priority FCM push notification to all room members
 * (excluding the poll creator, who is already viewing the poll UI).
 */
exports.onPollCreated = functions.firestore
  .document('rooms/{roomCode}/polls/{pollId}')
  .onCreate(async (snap, context) => {
    const { roomCode, pollId } = context.params;
    const pollData = snap.data();
    if (!pollData) return null;

    const question = pollData.question || 'Vote on today\'s tiffin menu!';
    const creatorName = pollData.createdByName || 'Flatmate';
    const createdBy = pollData.createdBy || '';

    try {
      const roomDoc = await admin.firestore().collection('rooms').doc(roomCode).get();
      if (!roomDoc.exists) return null;

      const roomData = roomDoc.data() || {};
      const tokenEntries = extractTokens(roomData, createdBy);

      if (tokenEntries.length === 0) {
        console.log(`[Poll FCM] No recipient tokens in room #${roomCode} for poll ${pollId}.`);
        return null;
      }

      await sendDataOnlyMulticast(roomCode, tokenEntries, {
        title: `📊 New Tiffin Poll from ${creatorName}`,
        body: question,
        roomCode: String(roomCode),
        pollId: String(pollId),
        type: 'poll_created',
        tag: `poll-${pollId}`,
        senderId: createdBy,
        timestamp: String(Date.now())
      });

      return null;
    } catch (err) {
      console.error(`[Poll FCM] Error sending onPollCreated for ${pollId}:`, err);
      return null;
    }
  });

/**
 * Cloud Function: checkPollReminders (Scheduled every 1 minute)
 *
 * Checks all active polls across all rooms:
 * 1. Auto-closes polls whose deadline has passed.
 * 2. For active polls where >= 5 minutes have elapsed since lastReminderAt
 *    (or createdAt if no reminder sent yet), sends a data-only FCM reminder
 *    ONLY to room members who have NOT voted yet.
 * 3. Stops reminding once reminderCount >= maxReminders (default 12 = 1 hour).
 */
exports.checkPollReminders = functions.pubsub
  .schedule('every 1 minutes')
  .onRun(async () => {
    const db = admin.firestore();
    const nowMs = Date.now();
    const FIVE_MINUTES_BUFFER_MS = 4.5 * 60 * 1000; // 4.5 min buffer for 1-min cron jitter

    try {
      const activePollsSnap = await db.collectionGroup('polls')
        .where('status', '==', 'active')
        .get();

      if (activePollsSnap.empty) {
        return null;
      }

      for (const pollDoc of activePollsSnap.docs) {
        const pollData = pollDoc.data() || {};
        const pollId = pollDoc.id;
        const roomRef = pollDoc.ref.parent.parent;
        const roomCode = roomRef ? roomRef.id : pollData.roomCode;
        if (!roomCode) continue;

        // 1. Auto-close if deadline has passed
        if (pollData.deadline && typeof pollData.deadline.toMillis === 'function') {
          if (nowMs >= pollData.deadline.toMillis()) {
            await pollDoc.ref.update({
              status: 'closed',
              closedAt: admin.firestore.FieldValue.serverTimestamp()
            });
            console.log(`[Poll Reminder] Auto-closed expired poll ${pollId} in room #${roomCode}.`);
            continue;
          }
        }

        // 2. Respect maxReminders cap
        const maxReminders = Number(pollData.maxReminders || 12);
        const reminderCount = Number(pollData.reminderCount || 0);
        if (reminderCount >= maxReminders) {
          continue;
        }

        // 3. Check if 5 minutes have elapsed since lastReminderAt (or createdAt)
        const lastRefTs = pollData.lastReminderAt || pollData.createdAt;
        const lastMs = (lastRefTs && typeof lastRefTs.toMillis === 'function')
          ? lastRefTs.toMillis()
          : Number(lastRefTs || 0);

        if (lastMs > 0 && (nowMs - lastMs) < FIVE_MINUTES_BUFFER_MS) {
          continue;
        }

        // 4. Fetch room document and filter to non-voters only
        const roomDoc = await db.collection('rooms').doc(roomCode).get();
        if (!roomDoc.exists) continue;

        const roomData = roomDoc.data() || {};
        const votes = pollData.votes || {};
        const votedMemberIds = Object.keys(votes);

        const nonVoterTokens = extractTokens(roomData, votedMemberIds);
        if (nonVoterTokens.length === 0) {
          console.log(`[Poll Reminder] All token-registered members voted on ${pollId} in #${roomCode}.`);
          continue;
        }

        const question = pollData.question || 'Tiffin menu poll is waiting for your vote!';
        await sendDataOnlyMulticast(roomCode, nonVoterTokens, {
          title: '⏰ Vote Reminder: Tiffin Poll',
          body: question,
          roomCode: String(roomCode),
          pollId: String(pollId),
          type: 'poll_reminder',
          tag: `poll-${pollId}`,
          timestamp: String(nowMs)
        });

        await pollDoc.ref.update({
          lastReminderAt: admin.firestore.FieldValue.serverTimestamp(),
          reminderCount: admin.firestore.FieldValue.increment(1)
        });

        console.log(`[Poll Reminder] Sent reminder #${reminderCount + 1} for poll ${pollId} in #${roomCode} to ${nonVoterTokens.length} non-voters.`);
      }

      return null;
    } catch (err) {
      console.error('[Poll Reminder] Scheduled check error:', err);
      return null;
    }
  });
