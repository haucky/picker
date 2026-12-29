// Schwarm: Sind alle VLs eines Fachs abgehakt (oder ausgeschaltet), brechen die goldenen ✦ aus ihren Einträgen aus und
// schwirren über den ganzen Bildschirm. Treffen sich zwei, verschmelzen sie kurz, leuchten in einer zufälligen Farbe auf
// und fliegen weiter. createSwarm(): Anzeige (Canvas, fängt keine Klicks ab); createFlock(): Bewegung ohne DOM.

const GOLD = '#e0a800';
const HIT = 14;            // so nah gilt als Zusammenstoß (px)
const MERGE = 0.9;         // so lange bleiben zwei verschmolzen (s)
const REST = 1.5;          // danach kurz kein neuer Zusammenstoß (s)
const SEEK = [5, 11];      // nach so vielen Sekunden ohne Treffen sucht ein ✦ sich eins (dann klappt es sicher in 20 s)
const SPEED = 110;         // px/s beim Schwirren
const rand = (a, b) => a + Math.random() * (b - a);

/** Teilchen ab den Startpunkten [{ x, y }]; step(dt, w, h) bewegt sie um dt Sekunden und gibt neue Treffen zurück. */
export function createFlock(points) {
  const list = points.map(({ x, y }) => ({ x, y, dir: rand(0, 2 * Math.PI), turn: 0, since: 0, seekAt: rand(2, SEEK[1]), mate: null, merged: 0, color: null, phase: rand(0, 9) }));
  const free = (p) => !p.merged && p.since > REST;

  function step(dt, w, h) {
    const hits = [];
    for (const p of [...list].sort((a, b) => b.since - a.since)) { // wer am längsten wartet, sucht zuerst
      p.since += dt;
      if (p.merged) {
        p.merged = Math.max(0, p.merged - dt);
        if (!p.merged) { p.color = null; p.since = 0; p.seekAt = rand(...SEEK); }
        continue;
      }
      if (p.mate && !free(p.mate)) p.mate = null; // inzwischen mit einem anderen verschmolzen
      if (!p.mate && p.since > p.seekAt) { // das freie, das am längsten niemanden getroffen hat
        const mate = list.filter((q) => q !== p && free(q) && (!q.mate || q.mate === p)).sort((a, b) => b.since - a.since)[0];
        if (mate) { p.mate = mate; mate.mate = p; }
      }
      let speed = SPEED;
      if (p.mate) {
        const want = Math.atan2(p.mate.y - p.y, p.mate.x - p.x);
        const diff = Math.atan2(Math.sin(want - p.dir), Math.cos(want - p.dir));
        const near = Math.hypot(p.mate.x - p.x, p.mate.y - p.y) < 90; // sonst kreisen sie umeinander
        p.dir += near ? diff : diff * Math.min(1, 6 * dt);
        speed = SPEED * 1.9;
      } else {
        p.turn = Math.max(-5, Math.min(5, p.turn + rand(-30, 30) * dt)); // aufgeregtes Umherirren
        p.dir += p.turn * dt;
      }
      p.x += Math.cos(p.dir) * speed * dt;
      p.y += Math.sin(p.dir) * speed * dt;
      if (p.x < 8 || p.x > w - 8) { p.dir = Math.PI - p.dir; p.x = Math.max(8, Math.min(w - 8, p.x)); }
      if (p.y < 8 || p.y > h - 8) { p.dir = -p.dir; p.y = Math.max(8, Math.min(h - 8, p.y)); }
    }
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        if (!free(a) || !free(b) || Math.hypot(a.x - b.x, a.y - b.y) > HIT) continue;
        const color = `hsl(${Math.floor(rand(0, 360))} 90% 58%)`;
        const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2, out = rand(0, 2 * Math.PI);
        [a, b].forEach((p, k) => {
          if (p.mate) p.mate.mate = null;
          Object.assign(p, { x, y, dir: out + k * Math.PI, turn: 0, mate: null, merged: MERGE, color });
        });
        hits.push({ a, b, x, y, color });
      }
    }
    return hits;
  }
  return { list, step };
}

/** Anzeige in `root` (ist es versteckt, ruht sie). start(points) lässt sie los bzw. läuft weiter, stop() räumt auf. */
export function createSwarm(root) {
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let canvas = null, flock = null, sparks = [], frame = 0, last = 0;

  function star(g, x, y, size, color, glow) {
    g.shadowColor = color;
    g.shadowBlur = glow;
    g.fillStyle = color;
    g.beginPath();
    for (let i = 0; i < 8; i++) {
      const r = i % 2 ? size * 0.32 : size;
      g.lineTo(x + Math.sin((i * Math.PI) / 4) * r, y - Math.cos((i * Math.PI) / 4) * r);
    }
    g.fill();
  }

  function draw(now) {
    frame = requestAnimationFrame(draw);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w) return; // Bereich gerade nicht zu sehen
    const scale = Math.min(2, devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) { canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale); }
    const g = canvas.getContext('2d');
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.clearRect(0, 0, w, h);
    for (const { x, y, color } of flock.step(dt, w, h)) {
      for (let i = 0; i < 14; i++) { const d = rand(0, 7), v = rand(20, 90); sparks.push({ x, y, vx: Math.cos(d) * v, vy: Math.sin(d) * v, life: 1, color }); }
    }
    for (const p of flock.list) if (!p.merged && Math.random() < dt * 5) sparks.push({ x: p.x, y: p.y, vx: rand(-10, 10), vy: rand(4, 18), life: 0.8, color: GOLD });
    sparks = sparks.filter((s) => (s.life -= dt * 1.2) > 0);
    g.shadowBlur = 0;
    for (const s of sparks) {
      s.x += s.vx * dt; s.y += s.vy * dt;
      g.globalAlpha = Math.min(1, s.life);
      g.fillStyle = s.color;
      g.fillRect(s.x - 1, s.y - 1, 2, 2);
    }
    g.globalAlpha = 1;
    for (const p of flock.list) {
      if (p.merged) { const k = Math.sin((Math.PI * p.merged) / MERGE); star(g, p.x, p.y, 7 + 9 * k, p.color, 12 + 24 * k); continue; }
      const t = now / 1000 + p.phase;
      star(g, p.x + Math.sin(t * 11) * 2, p.y + Math.cos(t * 13) * 2.5, 6 + Math.sin(t * 9), GOLD, 10);
    }
  }

  function stop() {
    if (!canvas) return;
    cancelAnimationFrame(frame);
    canvas.remove();
    canvas = flock = null;
    sparks = [];
  }

  return {
    get running() { return !!canvas; },
    start(points) {
      if (calm.matches || !points.length) { stop(); return; }
      if (canvas && flock.list.length === Math.max(2, points.length)) return; // läuft schon
      stop();
      flock = createFlock(points.length > 1 ? points : [points[0], points[0]]); // allein könnte es niemanden treffen
      canvas = document.createElement('canvas');
      canvas.className = 'swarm';
      canvas.setAttribute('aria-hidden', 'true');
      root.append(canvas);
      last = performance.now();
      frame = requestAnimationFrame(draw);
    },
    stop,
  };
}
