// Avvia il server e apre un link pubblico temporaneo con Cloudflare Tunnel (gratis, senza account).
import { spawn } from 'node:child_process';
import { Resolver } from 'node:dns/promises';
import { server } from './server.js';

const bin = process.env.CLOUDFLARED ?? 'cloudflared', sleep = ms => new Promise(r => setTimeout(r, ms));
if (!server.listening) await new Promise((ok, ko) => server.once('listening', ok).once('error', ko));
const dns = new Resolver({ timeout: 2000, tries: 1 });
dns.setServers(['1.1.1.1', '8.8.8.8']);

function open() {
  const p = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${server.address().port}`], { stdio: ['ignore', 'ignore', 'pipe'] });
  return new Promise((ok, ko) => {
    let out = '';
    p.on('error', () => ko(new Error('Manca cloudflared. Su Mac: brew install cloudflared')));
    p.on('exit', c => ko(new Error(`Il tunnel si è chiuso (${c})\n${out.slice(-600)}`)));
    p.stderr.on('data', d => {
      out = (out + d).slice(-20000);
      const url = out.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0];
      if (url && out.includes('Registered tunnel')) ok({ p, url });
    });
  });
}
// Ogni tanto Cloudflare assegna un indirizzo che non viene mai pubblicato: in quel caso se ne chiede un altro.
async function published(url) {
  for (let i = 0; i < 12; i++) {
    if (await dns.resolve4(new URL(url).hostname).then(a => a.length, () => 0)) return true;
    await sleep(2000);
  }
  return false;
}

let tunnel;
const stop = () => { tunnel?.p.kill(); process.exit(); };
process.on('SIGINT', stop).on('SIGTERM', stop);
try {
  console.log('Apro il link pubblico…');
  for (let i = 0; i < 4; i++) {
    tunnel = await open();
    if (await published(tunnel.url)) break;
    tunnel.p.removeAllListeners('exit'); tunnel.p.kill(); tunnel = null;
  }
  if (!tunnel) throw new Error('Cloudflare non risponde: riprova tra poco');
  console.log(`\n  Aprite: ${tunnel.url}\n\n  Lascia aperta questa finestra finché giocate. Ctrl+C per chiudere: i tavoli restano salvati.\n`);
  tunnel.p.on('exit', () => { console.error('Il tunnel si è chiuso: rilancia npm run gioca'); process.exit(1); });
} catch (e) { console.error(e.message); process.exit(1); }
