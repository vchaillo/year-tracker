import { existsSync, readFileSync } from 'node:fs';
import { createApi, createOccurrenceStore, OccurrenceError } from './app.mjs';

function required(name, pattern) {
  const value = process.env[name];
  if (!value || !pattern.test(value)) throw new Error('Invalid or missing ' + name);
  return value;
}

async function start() {
  const tokenDigest = Buffer.from(required('TRACKER_TOKEN_SHA256', /^[0-9a-f]{64}$/i), 'hex');
  const uid = required('TRACKER_UID', /^[A-Za-z0-9_-]{1,128}$/);
  const activityId = required('TRACKER_ACTIVITY_ID', /^[A-Za-z0-9_-]{1,128}$/);
  const projectId = required('FIREBASE_PROJECT_ID', /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/);
  const port = Number(process.env.PORT ?? 5012);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid PORT');

  const dayFormat = new Intl.DateTimeFormat('sv-SE', {
    timeZone: process.env.TRACKER_TIME_ZONE || 'Europe/Paris',
    year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const revisionFile = new URL('./REVISION', import.meta.url);
  const revision = existsSync(revisionFile) ? readFileSync(revisionFile, 'utf8').trim() : 'development';
  const { applicationDefault, initializeApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const db = getFirestore(initializeApp({ credential: applicationDefault(), projectId }));
  const store = createOccurrenceStore({ db, uid, activityId });
  await store.checkCatalog();

  const server = createApi({ tokenDigest, addOccurrence: store.addOccurrence, dateKey: () => dayFormat.format(new Date()), revision });
  server.listen(port, '127.0.0.1', () => console.log('Year Tracker API ready on port', port));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => server.close());
  }
}

start().catch(error => {
  console.error('Year Tracker API startup failed:', error instanceof OccurrenceError ? error.message : error.code ?? error.message);
  process.exitCode = 1;
});
