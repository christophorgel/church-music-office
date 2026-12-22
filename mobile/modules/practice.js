/**
 * /mobile/modules/practice.js — Reiter „Practice" (05.11.2026)
 *
 * Zeigt die Übungsseite (/practice/) direkt im Reiter: api/practice-open.php stellt für die angemeldete
 * Person einen kurz gültigen Link aus (Mitglied: alle eigenen Chöre; nur Chorleiter: der geleitete Chor)
 * und leitet dorthin weiter. Die Seite läuft in einem iframe derselben Domain (practice/index.php erlaubt
 * frame-ancestors 'self'). Der Reiter erscheint nur mit profile.PracticeChoirs (api/me.php).
 */
export async function render(container) {
  container.innerHTML = '';
  const frame = document.createElement('iframe');
  frame.src = '/api/practice-open.php?ts=' + Date.now();   // jedes Öffnen frisch (kein alter Link aus dem Cache)
  frame.title = 'Choir practice';
  frame.setAttribute('allow', 'autoplay; fullscreen');
  // Ganze Fläche zwischen Kopfzeile und Reiterleiste; die Seite scrollt im iframe selbst
  const fit = () => {
    const top = container.getBoundingClientRect().top;
    const bar = document.getElementById('m-tabbar');
    const bottom = bar ? bar.getBoundingClientRect().height : 0;
    frame.style.height = Math.max(300, window.innerHeight - top - bottom) + 'px';
  };
  frame.style.cssText = 'display:block;width:100%;border:0;background:transparent;';
  container.style.padding = '0';
  container.appendChild(frame);
  fit();
  window.addEventListener('resize', fit);
  // Beim Verlassen des Reiters (navigate leert den Container) Padding und Listener zurücksetzen
  const obs = new MutationObserver(() => {
    if (!container.contains(frame)) { container.style.padding = ''; window.removeEventListener('resize', fit); obs.disconnect(); }
  });
  obs.observe(container, { childList: true });
}
