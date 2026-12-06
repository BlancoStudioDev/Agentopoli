// Prima di tutto il resto: tema giorno/notte dal sole vero di Milano (stessa regola del cielo in world.js),
// così le barre del browser hanno il colore giusto fin dal primo istante. Poi main.js le aggiorna col colore della scena.
(function () {
  var night = false;
  try {
    var t = Date.now();
    var m = /^(\d{1,2})[:.](\d{2})$/.exec(new URLSearchParams(location.search).get('ora') || '');
    if (m) {
      var p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
      var cur = +p.find(function (x) { return x.type === 'hour'; }).value * 60 + +p.find(function (x) { return x.type === 'minute'; }).value;
      t += ((+m[1] * 60 + +m[2]) - cur) * 60000;
    }
    var rad = Math.PI / 180, n = t / 86400000 - 10957.5;
    var g = (357.529 + 0.98560028 * n) * rad, q = 280.459 + 0.98564736 * n;
    var L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad, e = (23.439 - 0.00000036 * n) * rad;
    var ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
    var gmst = ((18.697374558 + 24.06570982441908 * n) % 24 + 24) % 24, h = (gmst * 15 + 9.19) * rad - ra, lat = 45.4642 * rad;
    var el = Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(h)) / rad;
    night = el < -4.4;   // da qui in giù il cielo di world.js ha le stelle accese
  } catch (err) { /* resta il giorno */ }
  document.documentElement.dataset.sky = night ? 'night' : 'day';
  var meta = document.createElement('meta');
  meta.name = 'theme-color';
  meta.content = night ? '#1e0a0b' : '#a55736';   // = --bar-top di style.css
  document.head.appendChild(meta);
})();
