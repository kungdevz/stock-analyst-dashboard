// Verify the "check real data" pages exist (HTTP status per URL).
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36', Accept: 'text/html' };
const urls = process.argv.slice(2);
await Promise.all(urls.map(async (u) => {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(u, { headers: UA, redirect: 'follow', signal: ctl.signal });
    console.log(r.status, r.url === u ? '' : `-> ${r.url}`, u);
  } catch (e) { console.log('ERR', e.name, u); }
  finally { clearTimeout(timer); }
}));
