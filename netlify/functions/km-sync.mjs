// Timer: Kitchen Magic check every 5 minutes.
// If Kitchen Magic last said "unauthorized", the timer waits (Kitchen Magic says never retry a 401);
// a manager's 5-tap Sync now tries again.
import { runCheck, envGet } from '../lib/km.mjs';
const SB = 'https://bkrgefddyculihfdhjwb.supabase.co';
export default async () => {
  try {
    const r = await fetch(SB + '/rest/v1/km_sync_log?select=detail&order=id.desc&limit=1', { headers: { apikey: envGet('SUPABASE_SERVICE_KEY') } });
    const last = r.ok ? (await r.json())[0] : null;
    if (last && last.detail && last.detail.stores_status === 401) return new Response('paused: unauthorized');
  } catch {}
  await runCheck('timer'); return new Response('ok');
};
export const config = { schedule: '*/5 * * * *' };
