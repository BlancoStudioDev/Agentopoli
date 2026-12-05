// Prima di tutto il resto: tema giorno/notte dall'ora di Milano, così le barre del browser hanno il colore giusto
// fin dal primo istante. Poi main.js le aggiorna con il colore vero della scena (vedi sampleEdge).
(function () {
  var night = false;
  try {
    var h = Number(new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: 'numeric', hour12: false }).format(new Date()));
    night = h < 7 || h >= 19;
  } catch (e) { /* resta il giorno */ }
  document.documentElement.dataset.sky = night ? 'night' : 'day';
  var m = document.createElement('meta');
  m.name = 'theme-color';
  m.content = night ? '#1e0a0b' : '#a55736';   // = --bar-top di style.css
  document.head.appendChild(m);
})();
