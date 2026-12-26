const fs = require('fs');
const { handleApi, ensureDirs, DB_PATH } = require('../server.js');
const URL_ = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SECRET_KEY;
const headers = { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' };

async function pull() {
  const r = await fetch(URL_ + '/rest/v1/bar_state?id=eq.1&select=data', { headers });
  if (!r.ok) throw new Error('Supabase pull ' + r.status + ' ' + await r.text());
  const rows = await r.json();
  ensureDirs();
  fs.writeFileSync(DB_PATH, JSON.stringify(rows[0]?.data || {}, null, 2), 'utf8');
}
async function push() {
  if (!fs.existsSync(DB_PATH)) return;
  const data = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  const r = await fetch(URL_ + '/rest/v1/bar_state?id=eq.1', {
    method: 'PATCH', headers: { ...headers, Prefer: 'return=minimal' },
    body: JSON.stringify({ data, updated_at: new Date().toISOString() })
  });
  if (!r.ok) console.error('Supabase push', r.status, await r.text());
}
module.exports = async (req, res) => {
  try {
    await pull();
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const end = res.end.bind(res);
    let done = false;
    res.end = (...args) => {
      if (done) return end(...args);
      done = true;
      const finish = () => end(...args);
      if (['POST','PUT','PATCH','DELETE'].includes(req.method)) push().finally(finish);
      else finish();
    };
    await handleApi(req, res, pathname);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) { res.statusCode = 500; res.setHeader('Content-Type','application/json'); }
    res.end(JSON.stringify({ error: String(e.message || e) }));
  }
};
