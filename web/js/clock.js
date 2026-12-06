// Ora e sole di Milano: giorno, notte, alba e tramonto alle ore vere.
// ?ora=HH:MM nell'indirizzo sposta l'orologio (serve per provare la notte di giorno e viceversa).
const LAT = 45.4642, LON = 9.19;
const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

let offsetMs = 0;
try {
  const m = /^(\d{1,2})[:.](\d{2})$/.exec(new URLSearchParams(location.search).get('ora') || '');
  if (m) {
    const diff = (+m[1] * 60 + +m[2]) - milanHour(new Date()) * 60;
    offsetMs = Math.round(diff) * 60000;
  }
} catch { /* orologio vero */ }

export function now() { return new Date(Date.now() + offsetMs); }
export const clockShifted = () => offsetMs !== 0;

// ore decimali a Milano (ora legale compresa)
export function milanHour(d = now()) {
  const p = fmt.formatToParts(d);
  return Number(p.find((x) => x.type === 'hour').value) + Number(p.find((x) => x.type === 'minute').value) / 60;
}

// altezza del sole sull'orizzonte a Milano, in gradi (formule NOAA semplificate, errore sotto il mezzo grado)
export function sunElevation(d = now()) {
  const rad = Math.PI / 180;
  const n = d.getTime() / 86400000 - 10957.5;   // giorni dal 1° gennaio 2000, mezzogiorno UTC
  const g = (357.529 + 0.98560028 * n) * rad;
  const q = 280.459 + 0.98564736 * n;
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad;
  const e = (23.439 - 0.00000036 * n) * rad;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = ((18.697374558 + 24.06570982441908 * n) % 24 + 24) % 24;
  const h = (gmst * 15 + LON) * rad - ra;
  const lat = LAT * rad;
  return Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(h)) / rad;
}
