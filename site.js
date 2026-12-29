{
const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
const wait = ms => new Promise(r => setTimeout(r, calm ? 0 : ms));
const clamp = (n, a = 0, b = 1) => Math.min(b, Math.max(a, n));
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/`([^`]+)`/g, '<code>$1</code>');
const list = a => a.map(x => `<li>${esc(x)}</li>`).join('');
/* Run fn once, the first time el is really on screen */
const onSeen = (el, fn) => { const o = new IntersectionObserver(e => { if (e.some(x => x.isIntersecting)) { o.disconnect(); fn(); } }, { threshold: .35 }); o.observe(el); };
/* Segmented switches */
const seg = (el, fn) => $$('.seg button', el).forEach((b, _, all) => b.onclick = () => { all.forEach(x => x.setAttribute('aria-pressed', x === b)); fn(b.dataset); });

/* ---------- The glass ----------
   The whole crash is a pure function of time: render(fault, u) draws any moment,
   so playing, dragging and rewinding are all the same thing. u = 0 is healthy,
   BREAK is the moment the glass goes, 1 is the frozen frame after it. */
const BREAK = .72, stage = $('#stage'), face = $('#face'), shards = $('#shards'), scrub = $('#scrub'), tell = $('#tell');

$$('.w').forEach(el => { let i = 0; el.innerHTML = el.textContent.split(' ').map(w => `<i style="--i:${(i++ * 7) % 33}">${w}</i>`).join(' '); });

/* Cut the pane into shards around the point of impact (a Voronoi diagram by clipping) */
function cut(px, py) {
  const W = stage.clientWidth, H = stage.clientHeight, X = px * W, Y = py * H, seeds = [[X, Y]];
  let n = 1; const rnd = () => { n = (n * 16807) % 2147483647; return n / 2147483647; };
  const reach = Math.hypot(Math.max(X, W - X), Math.max(Y, H - Y)), phone = W < 600;
  (phone ? [5, 6, 7, 6] : [6, 8, 9, 9, 8]).forEach((count, ring, all) => { for (let k = 0; k < count; k++) {
    const r = reach * ((ring + .55 + rnd() * .7) / all.length) ** 1.35, a = (k + rnd() * .7) / count * 6.283;
    const x = X + Math.cos(a) * r, y = Y + Math.sin(a) * r;
    if (x > -W * .08 && x < W * 1.08 && y > -H * .15 && y < H * 1.15) seeds.push([x, y]);
  } });
  return seeds.map(([ax, ay], i) => {
    let poly = [[0, 0], [W, 0], [W, H], [0, H]];
    seeds.forEach(([bx, by], j) => {
      if (i === j) return;
      const side = ([x, y]) => (x - ax) ** 2 + (y - ay) ** 2 - (x - bx) ** 2 - (y - by) ** 2, out = [];
      poly.forEach((p, k) => { const q = poly[(k + 1) % poly.length], s = side(p), t = side(q);
        if (s <= 0) out.push(p);
        if (s * t < 0) { const f = s / (s - t); out.push([p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]); } });
      poly = out;
    });
    if (poly.length < 3) return null;
    const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length, cy = poly.reduce((s, p) => s + p[1], 0) / poly.length;
    return { pts: poly.map(([x, y]) => [x / W * 100, y / H * 100]), cx: cx / W, cy: cy / H, dx: (cx - X) / reach, dy: (cy - Y) / reach, far: Math.hypot(cx - X, cy - Y) / reach, a: rnd() - .5, b: rnd() - .5, c: rnd() };
  }).filter(Boolean);
}
let pieces = [];
function prepare([px, py]) {
  const html = face.innerHTML.replace(/ id="[^"]*"/g, '').replace(/href="[^"]*"/g, '').replace(/<a /g, '<span ').replace(/<\/a>/g, '</span>');
  pieces = cut(px, py); shards.innerHTML = '';
  for (const s of pieces) {
    const el = s.el = document.createElement('div'), pts = s.pts.map(p => p.map(n => n.toFixed(2)).join(' ')); el.className = 'piece';
    el.style.transformOrigin = `${s.cx * 100}% ${s.cy * 100}%`;
    el.innerHTML = `<div class="face shard" style="clip-path:polygon(${pts.map(p => p.replace(' ', '% ') + '%').join(',')})">${html}</div><svg viewBox="0 0 100 100" preserveAspectRatio="none"><polygon points="${pts.join(' ')}"/><polygon points="${pts.join(' ')}"/></svg>`;
    shards.append(el);
  }
}

/* ---------- Three faults ----------
   Events and seconds follow docker-detective/demo/docker-compose.yml. Titles, evidence and
   advice are the output of docker-detective/detective/rules.py for those containers. */
const FAULTS = {
  leak: { secs: 45, play: 5200, hit: [.5, .96], name: 'memory-leak',
    clues: [[0, 'An export starts. Memory climbs 2 MB every second.', 1], [24, '48 MB. Half the limit, and still climbing.'], [44, '88 MB. The last reading before it died.'], [45, 'Docker kills it at the 96 MB limit.']],
    title: 'It ran out of memory and was killed', because: ['Docker set the out-of-memory flag for this container.', 'It is limited to 96 MB of memory.', 'The last reading before it died was 88 MB.'],
    tries: ['Look at the memory line. A steady climb suggests a leak; a sudden jump suggests one large task.', 'If the app really needs more, raise `mem_limit`.'], log: '84 MB of rows in memory\n86 MB of rows in memory\n88 MB of rows in memory', lesson: 'The crash was at 45 seconds, but the leak was there from the first one.' },
  data: { secs: 6, play: 4600, hit: [.86, .62], name: 'orders-api',
    clues: [[0, 'Both containers start normally.'], [4, 'The database stops. Its data was written by a newer version.', 1], [6, 'orders-api looks for the database, cannot find it, and exits.']],
    title: 'It cannot find another service by name', because: ['It exited with code 1.', 'The container `database` is not running (state: exited).'],
    tries: ['Start `database` first. This failure is probably a side effect.', 'Put both containers on the same Docker network.', 'Use the service name from your compose file as the host name.'], log: 'FATAL: could not connect to database:5432: [Errno -2] Name or service not known', lesson: 'orders-api got the blame, but the database had failed two seconds earlier.' },
  typo: { secs: 2, play: 3800, hit: [.2, .24], name: 'typo',
    clues: [[0, 'A new version is sent out.'], [1, 'Its start command says `pyhton`, not `python`.', 1], [2, 'Docker cannot find `pyhton`. The new version never starts.']],
    title: '`pyhton` does not exist in the image', because: ['Docker’s own error: … exec: "pyhton": executable file not found in $PATH'],
    tries: ['Check the spelling of `CMD`, `ENTRYPOINT` or `command:`.', 'Check the program is installed in the final stage of the Dockerfile.'], log: 'command: pyhton app.py', lesson: 'Two swapped letters took the whole page down.' }
};
const shock = { p: 0, crack: 0, at: null, redraw() {} };   /* read by the field behind the page */
let fault = null, u = 0, raf = 0, busy = false, solved = false, hit = null;
const uOf = s => s / fault.secs * BREAK, box = $('#case');

function render() {
  const f = fault, kind = f && Object.keys(FAULTS).find(k => FAULTS[k] === f), t = f ? Math.min(1, u / BREAK) : 0, secs = f ? t * f.secs : 0;
  const p = clamp((u - BREAK) / (1 - BREAK)), crack = f ? clamp((u - BREAK * .8) / (BREAK * .2)) : 0;
  const mb = kind === 'leak' ? Math.round(Math.max(12, Math.min(88, secs * 2)) / 2) * 2 : 12;
  shock.p = p; shock.crack = crack; shock.at = f && hit; shock.redraw();
  stage.style.setProperty('--mb', mb); stage.style.setProperty('--edge', crack);
  stage.style.setProperty('--gone', kind === 'data' ? clamp((secs - 4) / 1.8) : 0);
  const on = (c, v) => stage.classList.toggle(c, !!v);
  on('hot', mb >= 80); on('no-db', kind === 'data' && secs >= 4); on('no-api', kind === 'data' && secs >= 5.99); on('no-web', p > 0); on('bare', kind === 'typo' && secs >= 1); on('broken', crack > 0);
  if (crack > 0) {
    const W = stage.clientWidth, H = stage.clientHeight;
    for (const s of pieces) {
      const q = 1 - (1 - clamp(p * 1.5 - s.far * .5)) ** 3, near = 1.25 - s.far;
      s.el.style.transform = q ? `translate3d(${s.dx * W * .19 * q}px,${(s.dy * H * .27 + (s.c - .4) * H * .1) * q}px,${(near * 130 + s.c * 90) * q}px) rotate3d(${s.a},${s.b},${s.a * .6},${(20 + s.c * 40) * q}deg)` : '';
    }
  }
  if (!f) { scrub.value = 0; scrub.disabled = true; scrub.style.setProperty('--p', '0%'); return; }
  scrub.value = u * 1000; scrub.style.setProperty('--p', u * 100 + '%');
  $('#clock').textContent = u >= BREAK ? 'Time stopped' : `${(f.secs - secs).toFixed(f.secs > 10 ? 0 : 1)} seconds before`;
  scrub.setAttribute('aria-valuetext', $('#clock').textContent);
}
function animate(to, ms, done) {
  cancelAnimationFrame(raf); if (calm || !ms) { u = to; render(); reveal(); done?.(); return; }
  const from = u; let t0 = 0;
  const step = t => { t0 ||= t; const k = Math.min(1, (t - t0) / ms); u = from + (to - from) * k; render(); reveal(); k < 1 ? raf = requestAnimationFrame(step) : done?.(); };
  raf = requestAnimationFrame(step);
}
function drawClues() {
  $('#marks').innerHTML = fault.clues.map(([s, , root], i) => `<i style="--u:${uOf(s)}" class="${fault.got[i] ? root ? 'bad' : 'got' : ''}"></i>`).join('');
  $('#clues').innerHTML = fault.clues.map(([s, text, root], i) => `<li class="${root && fault.got[i] ? 'root' : ''}"><button data-i="${i}">${fault.got[i] ? `<b>${root ? 'It started here' : s + (s === 1 ? ' second in' : ' seconds in')}</b>${esc(text)}` : '<b class="dim">Clue</b><span class="dim">Rewind to find it</span>'}</button></li>`).join('');
}
/* While rewinding, each clue appears as the bar passes it */
function reveal() {
  if (busy || !fault) return; let fresh = false;
  fault.clues.forEach(([s, , root], i) => { if (!fault.got[i] && u <= uOf(s) + .012) { fault.got[i] = fresh = true; if (root && !solved) { solved = true; tell.textContent = 'There it is. ' + fault.lesson; const f = fault; setTimeout(() => { if (fault === f && solved && !busy) openCase(); }, calm ? 0 : 900); } } });
  if (fresh) drawClues();
}
function breakIt(kind, at) {
  if (busy) return; box.hidden = true;
  if (!fault) stage.style.height = stage.offsetHeight + 'px';   /* hold the page still while the glass changes */
  document.documentElement.classList.add('on');
  fault = FAULTS[kind]; fault.got = []; solved = false; busy = true; u = 0; hit = at || fault.hit;
  stage.classList.remove('mended'); stage.style.setProperty('--rx', '0deg'); stage.style.setProperty('--ry', '0deg');
  prepare(hit); drawClues(); render(); scrub.disabled = $('#rewind').disabled = $('#mend').disabled = true; $$('.faults button').forEach(b => b.disabled = true);
  tell.textContent = { leak: 'Something is filling up…', data: 'The words are disappearing…', typo: 'A new version is going out…' }[kind];
  if (innerWidth < 901) scrollTo({ top: 0, behavior: 'instant' });
  animate(1, fault.play, () => { busy = false; scrub.disabled = $('#rewind').disabled = $('#mend').disabled = false; $$('.faults button').forEach(b => b.disabled = false);
    tell.textContent = 'It broke, and time has stopped. Drag the bar back to find out why.';
    if (innerWidth < 901) $('.dock').scrollIntoView({ block: 'end' }); });
}
function mend() {
  if (!fault || busy) return; const kind = Object.keys(FAULTS).find(k => FAULTS[k] === fault); busy = true; box.hidden = true; scrub.disabled = $('#rewind').disabled = $('#mend').disabled = true; $$('.faults button').forEach(b => b.disabled = true);
  animate(0, 300 + 1100 * u, () => { fault = null; busy = false; u = 0; stage.style.height = ''; render(); shards.innerHTML = $('#marks').innerHTML = ''; document.documentElement.classList.remove('on'); stage.classList.add('mended'); $$('.faults button').forEach(b => b.disabled = false); if (document.activeElement === document.body) $(`[data-f=${kind}]`).focus({ preventScroll: true }); tell.innerHTML = 'Repaired. Break it another way, or <a href="#try">try your own error</a>.'; });
}
function openCase() {
  const c = fault;
  box.innerHTML = `<div class="by"><span>Docker Detective</span><button id="caseX">Close</button></div><h2 id="caseTitle">${esc(c.title)}</h2><p>${esc(c.lesson)}</p>
    <div class="acts"><button class="btn full" id="fixIt">Repair the page</button></div>
    <div><h3>Evidence</h3><ul>${list(c.because)}</ul></div><div><h3>What to try</h3><ol>${list(c.tries)}</ol></div><pre>${esc(c.log)}</pre>
    <p class="note">The page acts out the fault. The diagnosis is what Docker Detective’s own rules say about its demo container “${c.name}”.</p>`;
  box.hidden = false; box.scrollTop = 0; $('#caseX').onclick = () => { box.hidden = true; scrub.focus({ preventScroll: true }); }; $('#fixIt').onclick = mend;
}
$$('.faults button').forEach(b => b.onclick = () => breakIt(b.dataset.f));
scrub.oninput = () => { if (busy || !fault) return; cancelAnimationFrame(raf); u = scrub.value / 1000; render(); reveal(); };
$('#rewind').onclick = () => { if (!busy && fault) animate(uOf(fault.clues.find(c => c[2])[0]), 2600 * Math.max(.3, u)); };
$('#mend').onclick = mend;
$('#clues').onclick = e => { const b = e.target.closest('button'); if (b && fault && !busy) animate(uOf(fault.clues[b.dataset.i][0]), 700); };
/* Pressing the glass breaks it at that exact point */
let turn = 0;
face.onclick = e => { if (e.target.closest('a') || fault) return; const r = face.getBoundingClientRect(); breakIt(['leak', 'data', 'typo'][turn++ % 3], [clamp((e.clientX - r.left) / r.width, .04, .96), clamp((e.clientY - r.top) / r.height, .04, .96)]); };
$('.hero').addEventListener('pointermove', e => { if (calm || busy || e.pointerType === 'touch') return; stage.style.setProperty('--ry', (e.clientX / innerWidth - .5) * 7 + 'deg'); stage.style.setProperty('--rx', (.5 - e.clientY / innerHeight) * 5 + 'deg'); });
addEventListener('keydown', e => { if (e.key === 'Escape') box.hidden = true; });
/* The diagnosis belongs to the glass: put it away once the glass is off screen */
new IntersectionObserver(e => { if (!e[0].isIntersecting) box.hidden = true; }).observe($('.hero'));
let wide = innerWidth; addEventListener('resize', () => { if (fault && innerWidth !== wide) { stage.classList.remove('bare', 'broken'); stage.style.height = ''; stage.style.height = stage.offsetHeight + 'px'; prepare(hit); render(); } wide = innerWidth; });
render();

/* ---------- X-ray ---------- */
if (typeof XRAY === 'undefined') $('#xray').hidden = true;
else {
  const btn = $('#xray'), lens = $('#lens'), root = document.documentElement, touch = matchMedia('(hover:none)').matches;
  const zones = $$('[data-x]').map(sec => { const [name, code, keys] = XRAY[sec.dataset.x], el = document.createElement('div'), pre = document.createElement('pre');
    el.className = 'xr' + (sec.dataset.x === 'jarvis' ? ' big' : ''); el.setAttribute('aria-hidden', 'true');
    pre.innerHTML = (code + '\n\n').repeat(4).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(new RegExp(keys.join('|'), 'g'), '<mark>$&</mark>'); el.append(pre); sec.append(el); return { sec, el, name }; });
  let x = innerWidth / 2, y = innerHeight * .5, on = false, tick = 0, dragged = false, grab = null;
  const place = () => { tick = 0; if (!on) return; x = clamp(x, 0, innerWidth); y = clamp(y, 62, innerHeight);
    lens.classList.toggle('up', y + lens.offsetHeight / 2 + 70 > innerHeight);
    lens.style.transform = `translate(${x}px,${y}px)`; let name = '';
    for (const z of zones) { const r = z.sec.getBoundingClientRect(); z.el.style.setProperty('--lx', x - r.left + 'px'); z.el.style.setProperty('--ly', y - r.top + 'px'); if (y >= r.top && y < r.bottom) name = z.name; }
    if (touch && !dragged) name = 'Drag me around'; const tag = $('#lensName'); if (tag.textContent !== name) tag.textContent = name;
    const half = tag.offsetWidth / 2 + 10; tag.style.marginLeft = clamp(x, half, Math.max(half, innerWidth - half)) - x + 'px'; };
  const ask = () => { if (on && !tick) tick = requestAnimationFrame(place); };
  const set = v => { on = v; btn.setAttribute('aria-pressed', v); root.classList.toggle('xon', v); lens.hidden = !v; root.style.setProperty('--r', (innerWidth < 700 ? 130 : 195) + 'px'); if (v) place(); };
  /* On a phone the lens is dragged by finger; the rest of the page still scrolls. A tap goes through to what is under it. */
  if (touch) lens.classList.add('grab');
  lens.addEventListener('pointerdown', e => { grab = { dx: x - e.clientX, dy: y - e.clientY, sx: e.clientX, sy: e.clientY, moved: false }; try { lens.setPointerCapture(e.pointerId); } catch {} });
  lens.addEventListener('pointermove', e => { if (!grab) return; if (Math.hypot(e.clientX - grab.sx, e.clientY - grab.sy) > 6) grab.moved = dragged = true; if (grab.moved) { x = e.clientX + grab.dx; y = e.clientY + grab.dy; ask(); } });
  lens.addEventListener('pointercancel', () => { grab = null; });
  lens.addEventListener('pointerup', e => { const tap = grab && !grab.moved; grab = null; if (!tap) return; lens.style.pointerEvents = 'none'; const under = document.elementFromPoint(e.clientX, e.clientY)?.closest('a,button,input,textarea'); lens.style.pointerEvents = ''; if (under) { under.focus({ preventScroll: true }); under.click(); } });
  btn.onclick = e => { if (!on) { x = innerWidth * .5; y = innerHeight * (touch ? .46 : .5); } set(!on); };
  addEventListener('pointermove', e => { if (e.pointerType !== 'touch') { x = e.clientX; y = e.clientY; ask(); } }); addEventListener('scroll', ask, { passive: true }); addEventListener('resize', ask);
  addEventListener('keydown', e => { if (e.key === 'Escape' && on) set(false); });
}

/* ---------- Your own error ---------- */
{
  const log = $('#log'), out = $('#answer');
  const SAMPLES = { 'Wrong password': 'app-1  | Connecting to postgres:5432\napp-1  | FATAL: password authentication failed for user "app"\napp-1 exited with code 1', 'Port taken': 'Error response from daemon: driver failed programming external connectivity on endpoint web: Bind for 0.0.0.0:8080 failed: port is already allocated', 'Missing package': 'Traceback (most recent call last):\n  File "/app/main.py", line 1, in <module>\n    import flask\nModuleNotFoundError: No module named \'flask\'', 'Out of memory': '"State": {\n  "Status": "exited",\n  "OOMKilled": true,\n  "ExitCode": 137\n}' };
  const SURE = { certain: [3, 'Confirmed by what you pasted'], likely: [2, 'Likely, from the log'], unsure: [1, 'Not sure, but this is where I’d look'] };
  const show = (html, fresh) => { out.classList.remove('new'); void out.offsetWidth; out.innerHTML = html; if (fresh) out.classList.add('new'); };
  const empty = () => show('<h3>Your diagnosis appears here</h3><p>You get the likely cause, how sure it is, the line that gave it away and what to try first.</p><p>It knows the common ways containers fail: memory, ports, passwords, missing files, packages and settings, full disks, wrong processors, and services that cannot find each other.</p><p class="note">These are fixed rules, not AI. If it doesn’t recognise something, it says so.</p>');
  const run = move => {
    if (typeof Detective === 'undefined') { show('<h3>The diagnosis rules did not load</h3><p>Refresh the page and try again.</p>'); return; }
    const text = log.value.trim(); if (!text) { show('<h3>Paste something first</h3><p>The last 20 or so lines of the log are usually enough.</p>'); return; }
    const f = Detective.read(text), v = Detective.explain(f), known = f.logs.some(l => /error|exception|fatal|panic|traceback|failed|killed|denied|refused|cannot|can't|not found|missing/i.test(l));
    if (!v) show('<h3>This looks like a normal stop</h3><p>It exited with code 0, which means the program finished without reporting a problem.</p><p>If it should have kept running, check that its start command does not end by itself.</p>', true);
    else if (v.confidence === 'unsure' && f.exit == null && !known) show('<h3>I can’t find a failure in this</h3><p>Paste the last lines before it stopped, or the output of <code>docker inspect</code>, which includes the exit code.</p><p>Still stuck? <a href="#contact">Send it to me</a> and I’ll take a look. Remove any passwords first.</p>', true);
    else { const [n, label] = SURE[v.confidence]; show(`<h3>${esc(v.title)}</h3><p class="sure">${[1, 2, 3].map(i => `<i class="${i <= n ? 'on' : ''}"></i>`).join('')}<span>${label}</span></p><div><h4>Evidence</h4><ul>${list(v.because)}</ul></div><div><h4>What to try</h4><ol>${list(v.fix)}</ol></div><p>Still broken? <a href="#contact">Send it to me</a>. Remove any passwords first.</p>`, true); }
    if (move && innerWidth < 1001) out.scrollIntoView({ block: 'start' });
  };
  $('#diagnose').onclick = () => run(true); $('#clear').onclick = () => { log.value = ''; empty(); log.focus(); };
  $('#samples').innerHTML = Object.keys(SAMPLES).map(k => `<button>${k}</button>`).join(''); $('#samples').onclick = e => { const s = SAMPLES[e.target.textContent]; if (s) { log.value = s; run(true); } };
  log.placeholder = 'FATAL: could not connect to database:5432'; empty();
}

/* ---------- Index ---------- */
$('#index').innerHTML = [['docker', 'Docker Detective', 'A container dies'], ['jarvis', 'Jarvis', 'An assistant doesn’t know, or is told wrong'], ['shop', 'E-commerce platform', 'Two people buy the last item'], ['network', 'Codespaces incident', 'Names resolve, connections don’t'], ['school', 'SchoolTrack', 'Nobody recorded a child boarding'], ['linux', 'Linux Digital Detective', 'nginx goes down'], ['deepwork', 'Deep Work Tracker', 'One pause too many'], ['pashu', 'PashuAahar', 'No internet on the farm'], ['takween', 'Takween', 'A custom part, from idea to enquiry']]
  .map(([id, n, f]) => `<li><a href="#${id}"><b>${n}</b><span>${f}</span></a></li>`).join('');

/* ---------- Jarvis ---------- */
{
  const q = 'What coolant does the Zephyrine rig use?', chat = $('#chat'), go = $('#teach');
  const say = (t, c = '') => { const li = document.createElement('li'); li.className = c; li.textContent = t; chat.append(li); while (chat.children.length > 7) chat.firstChild.remove(); return li; };
  const type = async (t, c) => { const li = say('', c); if (calm) { li.textContent = t; return; } for (const w of t.split(' ')) { li.textContent += w + ' '; await wait(55); } };
  const steps = [
    ['Teach it the answer', async () => { say(q, 'me'); await type('I don’t have information on what coolant the Zephyrine rig uses.', 'miss'); }],
    ['Change the fact', async () => { say('It uses Quillon-7.', 'me'); await wait(500); say('Saved to memory', 'sys'); await wait(500); say(q, 'me'); await type('The Zephyrine rig uses Quillon-7.'); }],
    ['Start again', async () => { say('That changed. It is Quillon-9 now.', 'me'); await wait(500); say('Updated, then restarted', 'sys'); await wait(700); say(q, 'me'); await type('The Zephyrine rig uses Quillon-9.'); }]
  ];
  let i = 0;
  const next = async () => { go.disabled = true; if (!i) chat.innerHTML = ''; const [label, run] = steps[i]; await run(); go.textContent = label; i = (i + 1) % steps.length; go.disabled = false; };
  go.onclick = next; next();
  const row = (n, on, t) => `<div><span>${t}</span><i aria-hidden="true">${Array.from({ length: 12 }, (_, k) => `<u class="${k < on ? 'on' : ''}" style="--n:${k}"></u>`).join('')}</i><b>${on} of 12</b></div>`;
  const draw = () => $('#dots').innerHTML = row(0, 0, 'Before teaching') + row(1, 12, 'After a restart');
  draw(); onSeen($('#dots'), draw);
}

/* ---------- Two buyers, one item ---------- */
{
  const [a, b] = $$('#race ol'), left = $('#left'), out = $('#verdict'); let mode = 'naive', run = 0;
  const S = {
    naive: [[a, 'Reads stock: 1'], [b, 'Reads stock: 1'], [a, 'Writes stock: 0', 0], [b, 'Writes stock: 0', 0], [a, 'Confirmed', , 'end'], [b, 'Confirmed', , 'err'], 'Two confirmed orders, one item. Someone will not get theirs.'],
    mine: [[a, 'If at least 1 left, take 1', 0], [b, 'If at least 1 left, take 1'], [b, 'No match: 0 left'], [a, 'Confirmed', , 'end'], [b, 'Rejected', , 'no'], 'One confirmed, one told straight away. The count is right.']
  };
  const play = async () => {
    const me = ++run; a.innerHTML = b.innerHTML = ''; left.textContent = 1; left.className = ''; out.textContent = ''; out.className = '';
    const steps = S[mode];
    for (const s of steps) {
      await wait(430); if (me !== run) return;
      if (typeof s === 'string') { out.textContent = s; if (mode === 'naive') out.className = 'bad'; break; }
      const li = document.createElement('li'); li.textContent = s[1]; li.className = s[3] || ''; s[0].append(li);
      if (s[2] !== undefined) left.textContent = s[2];
    }
  };
  seg($('#race'), d => { mode = d.m; play(); }); $('#buy').onclick = play; onSeen($('#race'), play);
}

/* ---------- Packets ---------- */
{
  const net = $('#net'), map = $('#netmap'); let fixed = false, seen = false, raf = 0, W = 0, c = [];
  const build = () => {
    const w = net.clientWidth < 640 ? 400 : 1000; if (w === W) return; W = w;
    const s = w === 400, box = s ? 92 : 200, mid = s ? 206 : 500, t = s ? 16.5 : 17, lab = box + (s ? 10 : 100);
    map.setAttribute('viewBox', `0 0 ${W} 250`); map.setAttribute('width', W);
    map.innerHTML = `<defs><clipPath id="gate"><rect x="${mid - 30}" y="116" width="60" height="118"/></clipPath></defs>
      <g fill="none" stroke="#8b908c" stroke-width="2"><rect x="1" y="21" width="${box}" height="208" rx="8"/><rect x="${W - box - 1}" y="21" width="${box}" height="208" rx="8"/><path d="M${box + 1} 70H${W - box - 1}M${box + 1} 176H${W - box - 1}" stroke-dasharray="3 9"/></g>
      <g style="font-size:${t}px"><text x="${s ? 10 : 24}" y="${s ? 50 : 62}">${s ? 'order' : 'order-service'}</text><text x="${W - box + (s ? 10 : 24)}" y="${s ? 50 : 62}">kafka</text>
      <text x="${lab}" y="50">Name lookup</text><text x="${lab}" y="152">Connection</text><text class="cut" x="${mid + (s ? 20 : 32)}" y="222">${s ? 'dropped' : 'dropped here'}</text></g>
      <g clip-path="url(#gate)"><g class="wall"><rect x="${mid - (s ? 9 : 14)}" y="122" width="${s ? 18 : 28}" height="108" rx="3" fill="#f3f4f1"/></g></g>
      <g id="packets">${Array.from({ length: 8 }, (_, i) => `<circle r="${s ? 6 : 7}" ${i < 4 ? 'fill="#0f1313"' : 'class="drop"'}/>`).join('')}</g>`;
    c = [...$('#packets').children]; build.x0 = box + 14; build.len = W - 2 * box - 28; build.stop = mid - (s ? 17 : 22);
  };
  const draw = t => c.forEach((e, i) => { const x = build.x0 + (t / 2600 + (i % 4) / 4) % 1 * build.len, past = i > 3 && !fixed && x > build.stop, d = x - build.stop;
    e.setAttribute('cx', past ? build.stop : x); e.setAttribute('cy', i < 4 ? 70 : past ? 176 + Math.min(46, d * .9) : 176); e.setAttribute('opacity', past ? Math.max(0, 1 - d / 60) : 1); });
  build(); addEventListener('resize', () => { build(); draw(900); });
  const loop = t => { draw(t); raf = seen && !calm ? requestAnimationFrame(loop) : 0; };
  draw(900);
  const eye = new IntersectionObserver(e => { seen = e[0].isIntersecting; if (seen && !raf) loop(performance.now()); }); eye.observe(net);
  seg($('#network'), d => { fixed = d.n === '1'; net.classList.toggle('fixed', fixed); if (calm) draw(900); });
}

/* ---------- School morning ---------- */
{
  const show = m => {
    const lie = m === 'lie';
    $('#day').innerHTML = [['pre', 'Home', '7:20, confirmed by a parent'], [m, 'Bus', lie ? 'Boarded (assumed)' : 'No record'], ['', 'School gate', '8:12, card scanned'], ['', 'Classroom', '8:20, marked by the teacher']]
      .map(([c, t, d]) => `<li class="${lie && c === 'pre' ? '' : c}"><b>${t}</b>${d}</li>`).join('');
    $('#dayNote').textContent = lie ? 'It looks complete, but nobody saw this child board. If they came another way, the record is false.' : 'The gap stays open until someone who was there fills it.';
    $('#dayNote').classList.toggle('bad', lie);
  };
  seg($('#school'), d => show(d.s)); show('lie');
}

/* ---------- Small builds ---------- */
{
  const line = $('#line'), ev = $('#ev'), stop = $('#stop'); line.innerHTML = '<i></i>'.repeat(48);
  const push = dn => { const i = document.createElement('i'); if (dn) i.className = 'dn'; line.append(i); line.firstChild.remove(); };
  stop.onclick = async () => { stop.disabled = true; ev.textContent = 'SERVICE_DOWN: nginx. PORT_DOWN: 80.'; ev.classList.add('bad');
    for (let i = 0; i < 14; i++) { push(1); if (i === 5) ev.textContent = 'SERVICE_DOWN: nginx. PORT_DOWN: 80. Saved: processes, open ports, journal, service status, disk and memory.'; await wait(130); }
    ev.classList.remove('bad'); ev.textContent = 'nginx is back on port 80. The evidence is kept.'; for (let i = 0; i < 12; i++) { push(0); await wait(70); } stop.disabled = false; };

  let n = 0, st = 'Active'; const dw = $('#dw'), pb = $('#pause'), pips = $$('#pips i');
  pb.onclick = () => {
    if (st === 'Interrupted') { n = 0; st = 'Active'; } else if (st === 'Paused') st = 'Active'; else { n++; st = n > 3 ? 'Interrupted' : 'Paused'; }
    dw.textContent = st; dw.classList.toggle('bad', st === 'Interrupted'); pips.forEach((p, i) => p.className = i < n ? (i === 3 ? 'x' : 'on') : '');
    pb.textContent = { Active: 'Pause', Paused: 'Resume', Interrupted: 'New session' }[st];
  };

  const milk = $('#milk'), feed = () => { const v = +milk.value; $('#milkN').textContent = v; $('#feed').textContent = v <= 5 ? '2 kg grass and cottonseed' : v <= 10 ? '4 kg maize and mineral mix' : '6 kg protein feed and maize'; };
  milk.oninput = feed; feed();

  const svg = $('#print'), N = 34, w = k => 46 + 30 * Math.sin(k / N * 5.1 + .5) + 14 * (k / N);
  svg.innerHTML = '<path d="M130 200H390" stroke="#121413" stroke-width="6"/>' + Array.from({ length: N }, (_, k) => `<path d="M${260 - w(k)} ${194 - k * 4.9}H${260 + w(k)}" stroke="${k % 2 ? '#8b908c' : '#50564f'}" stroke-width="4.900" stroke-linecap="round"/>`).join('') + '<g id="noz"><path d="M-15-40H15V-20L5-4H-5L-15-20z" fill="#121413"/><path d="M0-40V-240" stroke="#8b908c" stroke-width="3"/></g>';
  const rows = $$('path', svg).slice(1, N + 1), noz = $('#noz'); let on = false, t0 = 0;
  const lay = p => { const k = Math.min(N - 1, Math.floor(p * N)), f = p * N - k; rows.forEach((r, i) => r.style.opacity = i <= k ? 1 : .09); const d = k % 2 ? 1 : -1; noz.setAttribute('transform', `translate(${260 + d * w(k) * (1 - 2 * Math.min(1, f))} ${191 - k * 4.9})`); };
  lay(.72);
  const step = t => { if (!on) return; t0 ||= t; const p = ((t - t0) / 11000) % 1.25; lay(Math.min(.999, p)); requestAnimationFrame(step); };
  const eye = new IntersectionObserver(e => { const was = on; on = e[0].isIntersecting && !calm; if (on && !was) requestAnimationFrame(step); }); eye.observe(svg);
}

/* ---------- Tools ---------- */
$('#toolList').innerHTML = [
  ['Docker and Compose', 'Docker Detective, E-commerce platform, SchoolTrack'],
  ['GitHub Actions', 'Docker Detective, Linux Digital Detective, E-commerce platform, SchoolTrack'],
  ['Linux, systemd and Bash', 'Linux Digital Detective, the Codespaces firewall repair'],
  ['Python and FastAPI', 'Docker Detective, Linux Digital Detective, Jarvis, Deep Work Tracker'],
  ['Kafka', 'E-commerce platform'],
  ['Node.js and Express', 'E-commerce platform, SchoolTrack'],
  ['MongoDB and Redis', 'E-commerce platform'],
  ['PostgreSQL and SQLite', 'SchoolTrack, Docker Detective, Jarvis, Deep Work Tracker'],
  ['TypeScript and React', 'Jarvis, SchoolTrack, Takween']
].map(([a, b]) => `<li><b>${a}</b><span>${b}</span></li>`).join('');

/* ---------- The field ----------
   Hundreds of needles behind the page, like iron filings around a magnet. Each section
   bends them into its own pattern. When the glass breaks, the shock runs through them,
   and because it depends only on the time bar, it rewinds too. */
{
  const cv = $('#field'), c = cv.getContext('2d'), zones = $$('main > section').map(sec => ({ sec, id: sec.id }));
  const mid = (sel, z) => { const e = $(sel); if (!e) return [innerWidth / 2, z.top + z.h / 2]; const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  const target = { try: '#answer', docker: '.shot', jarvis: '#chat', shop: '#left', network: '#netmap', school: '#day', more: '#print', fix: '.fixes', contact: '.mail' };
  let W, H, cell, cols, rows, dir, mx = -1e4, my = -1e4, moving = !calm, raf = 0, last = 0;
  const size = () => { const d = Math.min(devicePixelRatio || 1, 1.5); W = innerWidth; H = innerHeight; cell = W < 700 ? 36 : 42; cols = Math.ceil(W / cell) + 1; rows = Math.ceil(H / cell) + 2; dir = new Float32Array(cols * rows * 2); cv.width = W * d; cv.height = H * d; c.setTransform(d, 0, 0, d, 0, 0); };
  /* What each section does to a needle at x, y. Returns a direction and how lit it is. */
  const bend = (id, x, y, t, m) => {
    const dx = x - m[0], dy = y - m[1], d = Math.hypot(dx, dy) || 1;
    switch (id) {
      case 'docker': case 'more': { const k = Math.sin(d * .017 - t * 1.6); return [dx / d + dy / d * k * .7, dy / d - dx / d * k * .7, .5 + k * .5]; }        /* ripples from the case file */
      case 'jarvis': return [-dy / d + dx / d * .22, dx / d + dy / d * .22, .5 + .5 * Math.sin(Math.atan2(dy, dx) * 3 + d * .008 - t * 1.4)];                    /* circling back to what it learned */
      case 'shop': { const s = x < m[0] ? 1 : -1, ex = x - m[0] + s * 210, e = Math.hypot(ex, dy) || 1; return [-dy / e * s, ex / e * s, .5 + .5 * Math.sin(e * .022 - t * 2)]; } /* two buyers pulling at once */
      case 'network': { const wall = Math.exp(-((x - m[0]) ** 2) / 9000); return [1 - wall, wall * Math.sign(dy || 1), .5 + .5 * Math.sin(x * .014 - t * 2.6 + Math.floor(y / cell) * 1.7)]; }  /* traffic, and something in its way */
      case 'school': return [1, Math.cos(x * .008 - t * .7) * .9, .5 + .5 * Math.sin(x * .008 - t * .7)];
      case 'try': case 'contact': case 'fix': return [-dx / d, -dy / d, .5 + .5 * Math.sin(d * .015 + t * 2)];                                                   /* everything points at the answer */
      default: { const a = -1.19 + .42 * Math.sin(x * .0042 + t * .5) + .34 * Math.sin(y * .006 - t * .36); return [Math.cos(a), Math.sin(a), .5 + .5 * Math.sin(x * .007 + y * .01 - t * 1.1)]; }
    }
  };
  /* Needles part around words, so the text always sits on clear space */
  const words = $$('.band :is(h2,h3,h4,p,li,dt,dd,label,.links,.tries),.end .mail,.end footer,#tell').filter(e => !e.closest('.glass')); let quiet = [];
  const measure = () => { const r = document.createRange(); quiet = words.map(e => { r.selectNodeContents(e); const b = r.getBoundingClientRect(); return [b.left - 14, b.top + scrollY - 9, b.right + 14, b.bottom + scrollY + 9]; }); };
  const draw = now => {
    const t = moving ? now / 1000 : 4, sy = scrollY * .5, off = ((sy % cell) + cell) % cell, first = Math.floor(sy / cell);
    for (const z of zones) { const r = z.sec.getBoundingClientRect(); z.top = r.top; z.h = r.height; z.on = r.bottom > 0 && r.top < H; if (z.on) z.m = target[z.id] ? mid(target[z.id], z) : [W / 2, z.top + z.h / 2]; }
    const live = zones.filter(z => z.on), glass = shock.at && live[0]?.id === 'top' ? stage.getBoundingClientRect() : null;
    const ix = glass ? glass.left + shock.at[0] * glass.width : 0, iy = glass ? glass.top + shock.at[1] * glass.height : 0, reach = Math.hypot(W, H), ring = shock.p * reach * 1.05;
    const clear = quiet.filter(q => q[3] > scrollY && q[1] < scrollY + H && q[2] > q[0] + 30);
    const inks = [[], [], [], []], reds = [[], []];
    c.clearRect(0, 0, W, H);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const x = i * cell + 4, y = j * cell - off, z = live.find(z => y < z.top + z.h) || live[live.length - 1]; if (!z) continue;
      const Y = y + scrollY; if (clear.some(q => x > q[0] && x < q[2] && Y > q[1] && Y < q[3])) continue;
      let [vx, vy, lit] = bend(z.id, x, y, t, z.m), red = 0;
      const px = x - mx, py = y - my, near = Math.exp(-(px * px + py * py) / 26000);                                    /* the pointer stirs them */
      if (near > .02) { const n = Math.hypot(px, py) || 1; vx += (-py / n * 2.4 - vx) * near; vy += (px / n * 2.4 - vy) * near; lit = Math.max(lit, near); }
      if (glass) { const ax = x - ix, ay = y - iy, n = Math.hypot(ax, ay) || 1, pull = shock.crack * Math.exp(-n / 420) * (1 - shock.p), hit = shock.p ? Math.exp(-(((n - ring) / 170) ** 2)) : 0, w = Math.max(pull, hit), s = hit > pull ? 1 : -1;
        vx += (ax / n * s - vx) * w; vy += (ay / n * s - vy) * w; red = w; lit = Math.max(lit, w); }
      const k = ((((first + j) % rows) + rows) % rows * cols + i) * 2, ease = red > .1 || !moving ? 1 : .14, l = Math.hypot(vx, vy) || 1;
      dir[k] += (vx / l - dir[k]) * ease; dir[k + 1] += (vy / l - dir[k + 1]) * ease;
      const len = 5 + lit * 9 + red * 9, ux = dir[k] * len, uy = dir[k + 1] * len;
      (red > .25 ? reds[red > .6 ? 1 : 0] : inks[Math.min(3, lit * 4 | 0)]).push(x - ux, y - uy, x + ux, y + uy);
    }
    const stroke = (a, col, w) => { if (!a.length) return; c.strokeStyle = col; c.lineWidth = w; c.beginPath(); for (let i = 0; i < a.length; i += 4) { c.moveTo(a[i], a[i + 1]); c.lineTo(a[i + 2], a[i + 3]); } c.stroke(); };
    c.lineCap = 'round'; inks.forEach((a, i) => stroke(a, `rgba(15,19,19,${[.1, .14, .2, .28][i]})`, 1.2 + i * .25)); stroke(reds[0], 'rgba(213,24,14,.45)', 1.8); stroke(reds[1], 'rgba(213,24,14,.9)', 2.4);
  };
  /* A real reading, not decoration: how long this page took to draw each frame */
  const beat = $('#beat'), ms = $('#ms'), hist = Array(40).fill(16.7); let n = 0;
  const loop = now => { const dt = now - last; last = now; draw(now);
    if (dt > 0 && dt < 250) { hist.push(dt); hist.shift(); if (++n % 12 === 0) { const s = [...hist].sort((a, b) => a - b); ms.textContent = s[20].toFixed(1) + ' ms'; beat.setAttribute('points', hist.map((v, i) => `${i * 3},${(26 - Math.min(24, v / 50 * 24)).toFixed(1)}`).join(' ')); } }
    raf = moving && !document.hidden ? requestAnimationFrame(loop) : 0; };
  const wake = () => { if (moving && !raf) { last = performance.now(); raf = requestAnimationFrame(loop); } };
  shock.redraw = () => { if (!moving) draw(0); };
  size(); measure(); setInterval(measure, 700); document.fonts?.ready.then(measure); draw(0); wake();
  addEventListener('resize', () => { size(); measure(); draw(performance.now()); }); addEventListener('scroll', () => shock.redraw(), { passive: true }); document.addEventListener('visibilitychange', wake);
  addEventListener('pointermove', e => { if (e.pointerType !== 'touch') { mx = e.clientX; my = e.clientY; } }, { passive: true }); document.addEventListener('pointerleave', () => { mx = my = -1e4; });
  const stop = $('#motion'); stop.setAttribute('aria-pressed', !moving); stop.textContent = moving ? 'Pause background' : 'Play background';
  stop.onclick = () => { moving = !moving; stop.setAttribute('aria-pressed', !moving); stop.textContent = moving ? 'Pause background' : 'Play background'; wake(); };
}

/* ---------- Docker Detective assembles itself as you scroll ---------- */
if (!calm) {
  /* The desktop screen and the phone screen are cut into different layers: x, y, width, height, lift */
  const shot = $('.shot'), small = matchMedia('(max-width:700px)'); let parts = [];
  const cutScreen = () => {
    const [W, H, src, list] = small.matches
      ? [390, 692, 'docker-detective-phone', [[0, 0, 390, 105, 230], [0, 105, 390, 111, 170], [0, 216, 390, 156, 0], [0, 372, 390, 160, 70], [0, 532, 390, 160, 130]]]
      : [1360, 1092, 'docker-detective', [[0, 0, 1360, 60, 260], [0, 60, 352, 1032, 60], [352, 60, 1008, 155, 190], [352, 215, 1008, 620, 0], [352, 835, 1008, 257, 120]]];
    parts.forEach(p => p.d.remove());
    parts = list.map(([x, y, w, h, z], i) => { const d = document.createElement('div'); d.className = 'part';
      d.style.cssText = `left:${x / W * 100}%;top:${y / H * 100}%;width:${w / W * 100}%;height:${h / H * 100}%;background-image:url(img/${src}.webp);background-size:${W / w * 100}% ${H / h * 100}%;background-position:${w === W ? 0 : x / (W - w) * 100}% ${y / (H - h) * 100}%`; d.style.zIndex = z; d.style.transformOrigin = `${(W / 2 - x) / w * 100}% ${(H / 2 - y) / h * 100}%`; shot.append(d); return { d, z, i }; });
  };
  cutScreen();
  let was = -1;
  const place = () => { const r = shot.getBoundingClientRect(), k = clamp((innerHeight * 1.02 - r.top) / (innerHeight * .8)), e = 1 - (1 - k) ** 2, o = 1 - e; if (k === was) return; was = k;
    shot.classList.toggle('apart', k < 1); /* every layer carries the whole transform itself: WebKit misplaces layers nested in a 3D parent */
    const tilt = `perspective(1700px) rotateX(${46 * o}deg) rotateZ(${-24 * o}deg) scale(${1 - .16 * o})`;
    parts.forEach(({ d, z, i }) => { d.style.transform = `${tilt} translate3d(${(i - 2) * 9 * o}px,0,${(z + 40) * o * (innerWidth < 700 ? .5 : 1)}px)`; }); };
  addEventListener('scroll', place, { passive: true }); addEventListener('resize', () => { was = -1; place(); }); small.addEventListener('change', () => { cutScreen(); was = -1; place(); }); place();
}

/* ---------- Glass leans towards the pointer ---------- */
if (!calm && matchMedia('(hover:hover)').matches) $$('.toy,.race,.chat,.day,.answer,.net').forEach(el => {
  el.addEventListener('pointermove', e => { const r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5, big = r.width > 900 ? 2 : 4.5;
    el.style.rotate = `${-y} ${x} 0 ${Math.hypot(x, y) * big}deg`; el.style.setProperty('--gx', (x + .5) * 100 + '%'); el.style.setProperty('--gy', (y + .5) * 100 + '%'); });
  el.addEventListener('pointerleave', () => { el.style.rotate = ''; });
});

$('#copy').onclick = async e => { const b = e.currentTarget; try { await navigator.clipboard.writeText('abdzeez000@gmail.com'); b.textContent = 'Email copied'; } catch { b.textContent = 'Select the address above to copy it'; } setTimeout(() => b.textContent = 'Copy email', 2400); };
}
