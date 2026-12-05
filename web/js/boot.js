// Prima di tutto il resto: tema giorno/notte dall'ora di Milano, così Safari colora le sue barre
// con la stessa superficie dell'interfaccia fin dal primo istante (poi world.js lo tiene aggiornato).
(function () {
  try {
    var h = Number(new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: 'numeric', hour12: false }).format(new Date()));
    var night = h < 7 || h >= 19;
    document.documentElement.dataset.sky = night ? 'night' : 'day';
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', night ? '#151922' : '#fbfaf8');
  } catch (e) { /* resta il tema chiaro */ }
})();
