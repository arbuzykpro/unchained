// The broken ring: Unchained's live signal. Idle it drifts, thinking it breaks apart, writing it spins up.
"use strict";
function makeRing(canvas) {
  const c = canvas.getContext("2d"), still = matchMedia("(prefers-reduced-motion: reduce)");
  const N = 5, seg = Array.from({ length: N }, (_, i) => ({ a: (i / N) * 6.283, o: 0, s: i % 2 ? 1 : -1 }));
  let state = "idle", spin = 0, spread = 0, heat = 0, last = 0, raf = 0;
  const target = { idle: [0.16, 0.05, 0], think: [0.7, 1, 0.45], write: [2.6, 0.35, 1], wait: [0.1, 0.8, 1], off: [0.05, 0.6, 0] };
  let speed = 0.16;
  function draw(t) {
    raf = 0;
    if (!canvas.isConnected) return;
    const dt = Math.min(0.05, (t - last) / 1000 || 0); last = t;
    const [ts, tp, th] = target[state], k = still.matches ? 1 : 1 - Math.exp(-dt * 4);
    speed += (ts - speed) * k; spread += (tp - spread) * k; heat += (th - heat) * k;
    if (!still.matches) spin += speed * dt;
    const d = Math.min(2, devicePixelRatio || 1), w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== w * d || canvas.height !== h * d) { canvas.width = w * d; canvas.height = h * d; }
    c.setTransform(d, 0, 0, d, 0, 0); c.clearRect(0, 0, w, h);
    const R = Math.min(w, h) * 0.34, line = R * 0.3, big = w > 60;
    c.lineCap = "butt";
    seg.forEach((g, i) => {
      const wob = still.matches ? 0 : Math.sin(t / 900 + i * 1.9), arc = 6.283 / N - 0.1 - spread * 0.22, a = g.a + spin * (1 + spread * 0.25 * g.s) + 0.5;
      const r = R + spread * R * 0.16 * (0.5 + 0.5 * wob) * g.s, off = i === 0 ? R * 0.1 * (1 + spread) : 0, mid = a + arc / 2;
      const mix = Math.max(0, Math.min(1, heat * (0.55 + 0.45 * Math.sin(spin * 2 + i * 1.3)) + (i === 0 ? 0.75 : 0)));
      const col = `rgb(${40 + 215 * mix | 0},${224 - 92 * mix | 0},${168 - 100 * mix | 0})`;
      c.strokeStyle = col; c.lineWidth = line * (big ? 1 : 1.15);
      if (big) { c.shadowColor = col; c.shadowBlur = R * (0.25 + heat * 0.3); }
      c.beginPath(); c.arc(w / 2 + Math.cos(mid) * off, h / 2 + Math.sin(mid) * off, Math.max(1, r), a, a + arc); c.stroke();
    });
    c.shadowBlur = 0;
    if (!still.matches && !document.hidden) raf = requestAnimationFrame(draw);
  }
  const kick = () => { if (!raf) raf = requestAnimationFrame(draw); };
  document.addEventListener("visibilitychange", kick); kick();
  return { set(s) { if (s in target && s !== state) { state = s; kick(); } } };
}
