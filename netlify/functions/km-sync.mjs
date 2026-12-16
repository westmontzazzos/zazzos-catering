// Timer: Kitchen Magic check every 5 minutes.
import { runCheck } from '../lib/km.mjs';
export default async () => { await runCheck('timer'); return new Response('ok'); };
export const config = { schedule: '*/5 * * * *' };
