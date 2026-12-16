// Hidden Sync now button (5 taps on the logo). Only the four manager logins may run it.
import { runCheck } from '../lib/km.mjs';
const ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJrcmdlZmRkeWN1bGloZmRoandiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODAzNzM0ODEsImV4cCI6MjA5NTk0OTQ4MX0.YhIsgS3IkRyTSeVG011EPqhZvX0UbR-tXcCLGoOSMEI';
const SB = 'https://bkrgefddyculihfdhjwb.supabase.co';
export default async (req) => {
  const tok = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!tok) return Response.json({ error: 'sign in' }, { status: 401 });
  const u = await fetch(SB + '/auth/v1/user', { headers: { apikey: ANON, Authorization: 'Bearer ' + tok } });
  const user = u.ok ? await u.json() : null;
  if (!user || !/@zazzos\.local$/i.test(user.email || '')) return Response.json({ error: 'not allowed' }, { status: 403 });
  const out = await runCheck(user.email.split('@')[0]);
  return Response.json(out);
};
