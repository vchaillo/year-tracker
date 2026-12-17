import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createApi({ tokenDigest, addOccurrence, dateKey, revision }) {
  return createServer(async (request, response) => {
    function send(status, value, headers = {}) {
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...headers
      });
      response.end(JSON.stringify(value));
    }

    request.resume();
    if (request.url === '/health' && request.method === 'GET') {
      return send(200, { ok: true, revision });
    }
    if (request.url !== '/v1/occurrences') return send(404, { error: 'not_found' });
    if (request.method !== 'POST') return send(405, { error: 'method_not_allowed' }, { Allow: 'POST' });

    const match = /^Bearer ([0-9a-f]{64})$/i.exec(request.headers.authorization ?? '');
    if (!match || !timingSafeEqual(createHash('sha256').update(match[1]).digest(), tokenDigest)) {
      return send(401, { error: 'unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
    }
    const key = request.headers['idempotency-key'];
    if (!uuidPattern.test(key ?? '')) return send(400, { error: 'invalid_idempotency_key' });

    try {
      const result = await addOccurrence({ key: key.toLowerCase(), date: dateKey() });
      return send(result.replayed ? 200 : 201, result);
    } catch (error) {
      if (error instanceof OccurrenceError) return send(error.status, { error: error.message });
      console.error('Occurrence write failed', error.code ?? error.name);
      return send(503, { error: 'temporarily_unavailable' }, { 'Retry-After': '5' });
    }
  });
}

export class OccurrenceError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function lookupActivity(catalog, activityId) {
  const activity = catalog?.activities?.find(item => item.id === activityId);
  if (!activity) throw new OccurrenceError(404, 'activity_not_configured');
  const category = catalog.categories?.find(item => item.id === activity.categoryId);
  return { activity, category };
}

function inactiveOn(item, date) {
  return item?.inactivePeriods?.some(({ from, until }) => from <= date && (!until || date < until));
}

export function createOccurrenceStore({ db, uid, activityId }) {
  const user = db.collection('users').doc(uid);
  const catalogRef = user.collection('settings').doc('calendar');

  return {
    async checkCatalog() {
      lookupActivity((await catalogRef.get()).data(), activityId);
    },

    async addOccurrence({ key, date }) {
      // The separate collection is inaccessible from the web client's Firestore rules.
      const receiptRef = db.collection('shortcutReceipts').doc(uid).collection('requests').doc(key);
      const dayRef = user.collection('days').doc(date);
      return db.runTransaction(async transaction => {
        const receipt = await transaction.get(receiptRef);
        if (receipt.exists) {
          const saved = receipt.data();
          if (saved.activityId !== activityId) throw new OccurrenceError(409, 'idempotency_key_conflict');
          return { ...saved, replayed: true };
        }

        const catalog = (await transaction.get(catalogRef)).data();
        const { activity, category } = lookupActivity(catalog, activityId);
        if (inactiveOn(activity, date) || inactiveOn(category, date)) {
          throw new OccurrenceError(409, 'activity_inactive');
        }

        const day = (await transaction.get(dayRef)).data() ?? {};
        const activities = day.activities ?? [];
        const detail = Object.hasOwn(day.details ?? {}, activityId) ? day.details[activityId] : undefined;
        // A legacy membership without a count already represents one occurrence.
        const existingCount = Number.isSafeInteger(detail?.count) && detail.count > 0
          ? detail.count
          : Number(activities.includes(activityId));
        if (existingCount >= 1000) throw new OccurrenceError(409, 'daily_limit_reached');

        const count = existingCount + 1;
        const result = { activityId, date, count };
        transaction.set(dayRef, {
          activities: [...new Set([...activities, activityId])],
          details: { [activityId]: { ...detail, count } }
        }, { merge: true });
        transaction.create(receiptRef, result);
        return { ...result, replayed: false };
      });
    }
  };
}
