// Small touches of movement shared by every page. Styles are at the end of style.css.
// Everything here still works, without the movement, when the phone or computer asks for less motion.
const still = () => matchMedia('(prefers-reduced-motion:reduce)').matches;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- hold to confirm ----------
const HOLD_MS = 1000;
/** The button only acts after being held down. Letting go early cancels.
 *  hint: shown after a quick tap. Screen readers that can only "click" get a second-click confirmation instead. */
export function holdToConfirm(btn, action, hint = 'Keep holding…') {
  const label = btn.innerHTML;
  let timer = null, hintTimer = null, pressed = false, running = false;
  btn.classList.add('hold');
  btn.style.setProperty('--hold', HOLD_MS + 'ms');
  const say = (text) => {
    clearTimeout(hintTimer);
    btn.textContent = text;
    hintTimer = setTimeout(() => { btn.innerHTML = label; delete btn.dataset.armed; }, 2500);
  };
  const run = async () => {
    running = true;
    clearTimeout(hintTimer);
    btn.innerHTML = label;
    btn.classList.add('held');
    try { await action(); } finally { running = false; btn.classList.remove('held'); delete btn.dataset.armed; }
  };
  const release = () => {
    removeEventListener('pointerup', release);
    removeEventListener('pointercancel', release);
    btn.classList.remove('holding');
    if (timer === null) return;
    clearTimeout(timer); timer = null;
    if (btn.isConnected) say(hint);
  };
  const press = () => {
    if (running || timer !== null) return;
    btn.classList.add('holding');
    // On the window too, so letting go counts even if the page redrew under the finger.
    addEventListener('pointerup', release);
    addEventListener('pointercancel', release);
    timer = setTimeout(() => {
      timer = null; release();
      if (btn.isConnected) run();
    }, HOLD_MS);
  };
  btn.addEventListener('pointerdown', (e) => { if (e.button === 0) { pressed = true; press(); } });
  btn.addEventListener('pointerleave', release);
  btn.addEventListener('blur', release);
  btn.addEventListener('contextmenu', (e) => e.preventDefault()); // a long press on a phone
  btn.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    if (!e.repeat) press();
  });
  btn.addEventListener('keyup', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); release(); } });
  btn.addEventListener('click', () => {
    if (pressed) { pressed = false; return; } // the end of a normal press, handled above
    if (running) return;
    if (btn.dataset.armed) run();
    else { say('Press again to confirm'); btn.dataset.armed = '1'; }
  });
}

// ---------- magnetic buttons (mouse only) ----------
/** Buttons marked data-magnetic lean towards a nearby mouse and spring back. */
export function magneticButtons() {
  if (!matchMedia('(hover:hover) and (pointer:fine)').matches || still()) return;
  const REACH = 36, PULL = 0.28;
  let frame = 0, x = 0, y = 0;
  const move = () => {
    frame = 0;
    for (const el of document.querySelectorAll('[data-magnetic]')) {
      const [ox, oy] = el.magnet || [0, 0];
      const r = el.getBoundingClientRect();
      const dx = x - (r.left - ox + r.width / 2), dy = y - (r.top - oy + r.height / 2);
      const near = r.width && !el.disabled && Math.abs(dx) < r.width / 2 + REACH && Math.abs(dy) < r.height / 2 + REACH;
      el.classList.toggle('pulled', !!near);
      el.magnet = near ? [dx * PULL * 0.6, dy * PULL] : null;
      el.style.translate = near ? `${el.magnet[0].toFixed(1)}px ${el.magnet[1].toFixed(1)}px` : '';
    }
  };
  addEventListener('pointermove', (e) => { x = e.clientX; y = e.clientY; frame ||= requestAnimationFrame(move); }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => { x = y = -9999; frame ||= requestAnimationFrame(move); });
}

// ---------- gliding tab highlight ----------
const glides = {}; // where each highlight is, kept while pages are redrawn
const GLIDE_MS = 380;
/** Puts one highlight behind the current link and slides it over when the current link changes. */
export function glide(box, key) {
  const now = box?.querySelector('[aria-current=true],[aria-current=page]');
  let pill = box?.querySelector(':scope > .glider');
  if (!now) { pill?.remove(); delete glides[key]; return; }
  if (!pill) {
    pill = document.createElement('span');
    pill.className = 'glider';
    pill.setAttribute('aria-hidden', 'true');
    box.prepend(pill);
    const watch = new ResizeObserver(() => { // the window, the font or a count changed size
      const cur = box.querySelector('[aria-current=true],[aria-current=page]');
      const s = box.isConnected && glides[key]; // a redraw replaces the tabs: ignore the old ones
      if (cur && s && !same(s.to, place(cur))) { s.to = place(cur); s.t0 = -Infinity; pill.getAnimations().forEach((a) => a.cancel()); Object.assign(pill.style, s.to); }
    });
    watch.observe(box); watch.observe(now);
  }
  const id = now.getAttribute('data-k') ?? now.textContent;
  const to = place(now), old = glides[key], t = performance.now();
  const s = glides[key] = !old ? { id, from: to, to, t0: -Infinity }
    : old.id === id ? { ...old, to } : { id, from: old.to, to, t0: t };
  Object.assign(pill.style, to);
  const gone = t - s.t0;
  if (gone < GLIDE_MS && !still()) {
    pill.getAnimations().forEach((a) => a.cancel());
    // A redraw in the middle of a slide carries on from the same moment.
    pill.animate([s.from, s.to], { duration: GLIDE_MS, easing: 'cubic-bezier(.3,1.2,.4,1)' }).currentTime = gone;
  }
}
const place = (el) => ({ left: el.offsetLeft + 'px', top: el.offsetTop + 'px', width: el.offsetWidth + 'px', height: el.offsetHeight + 'px' });
const same = (a, b) => a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

// ---------- skeleton handoff ----------
const bone = (w, h, extra = '') => `<span class="bone" style="width:${w};height:${h}px;${extra}"></span>`;
const boneCard = `<div class="card">${bone('45%', 12)}${bone('70%', 20)}${bone('90%', 12)}${bone('60%', 12)}</div>`;
const SHAPES = {
  cards: `<div class="cards">${boneCard.repeat(3)}</div>`,
  list: `<div class="kpis" style="grid-template-columns:repeat(3,minmax(0,1fr))">${`<div class="kpi" style="display:block">${bone('40%', 24)}${bone('70%', 12)}</div>`.repeat(3)}</div>${bone('min(100%,420px)', 44, 'border-radius:99px;margin-bottom:18px')}<div class="cards">${boneCard.repeat(6)}</div>`,
  split: `<div class="two"><div class="card">${(bone('35%', 18) + bone('100%', 44) + bone('100%', 44)).repeat(2)}</div><div class="card">${bone('50%', 18)}${bone('100%', 12).repeat(5)}</div></div>`,
  table: `<div class="card">${bone('100%', 18).repeat(7)}</div>`,
};
/** Shows a grey outline of the page in `box`. Call the returned function once the real content is in place. */
export function skeleton(box, shape, withHead = true) {
  const el = document.createElement('div');
  el.className = 'skeleton';
  el.innerHTML = `<span class="sr-only" role="status">Loading…</span><div aria-hidden="true">${withHead ? `<div style="margin-bottom:22px">${bone('190px', 32)}${bone('260px', 14)}</div>` : ''}${SHAPES[shape]}</div>`;
  box.replaceChildren(el);
  const at = { left: el.offsetLeft + 'px', top: el.offsetTop + 'px', width: el.offsetWidth + 'px' };
  return () => {
    if (still() || el.isConnected || !box.isConnected) return;
    // The outline fades out on top while the content fades in underneath, in the same spot.
    Object.assign(el.style, { position: 'absolute', ...at });
    el.firstElementChild.remove();
    el.classList.add('leaving');
    for (const child of box.children) child.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 280, easing: 'ease-out' });
    box.append(el);
    setTimeout(() => el.remove(), 280);
  };
}

// ---------- button to progress bar ----------
/** Turns the button into a progress bar while `work` runs, and back into a button if it fails.
 *  The server doesn't report progress, so the bar eases along and only fills up when the answer arrives.
 *  The button can't be pressed twice in the meantime. */
export async function withProgress(btn, work) {
  const focused = document.activeElement === btn, started = performance.now();
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  btn.classList.add('busy');
  try {
    const result = await work();
    if (!still()) {
      await wait(Math.max(0, 420 - (performance.now() - started))); // let the change of shape finish
      btn.classList.add('filled');
      await wait(200);
    }
    return result; // stays a full bar: the caller moves on to the next screen
  } catch (e) {
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    btn.classList.remove('busy', 'filled');
    if (focused) btn.focus();
    throw e;
  }
}

// ---------- menu that grows out of its button ----------
/** Opens `menu` (an element) from `btn`. Returns a function that closes it. */
export function openMenu(btn, menu) {
  const b = btn.getBoundingClientRect();
  document.body.append(menu);
  menu.style.transformOrigin = `${b.left + b.width / 2 - menu.offsetLeft}px 100%`;
  menu.classList.add('opening');
  btn.setAttribute('aria-expanded', 'true');
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside);
    document.removeEventListener('keydown', esc);
    menu.classList.replace('opening', 'closing');
    setTimeout(() => menu.remove(), still() ? 0 : 130);
  };
  const outside = (e) => { if (!menu.contains(e.target) && !btn.contains(e.target)) close(); };
  const esc = (e) => { if (e.key === 'Escape') { close(); btn.focus(); } };
  document.addEventListener('pointerdown', outside);
  document.addEventListener('keydown', esc);
  return close;
}

// ---------- kilo slider whose label tilts with speed ----------
/** Keeps each slider and its number box the same, and swings the label as the slider moves. */
export function kiloSliders(root) {
  for (const wrap of root.querySelectorAll('.slide')) {
    const range = wrap.querySelector('input'), tip = wrap.querySelector('output');
    const box = wrap.closest('.item').querySelector('input.qty');
    const draw = () => {
      wrap.style.setProperty('--p', range.value / range.max);
      tip.textContent = `${Number(range.value)} kg`;
    };
    let angle = 0, spin = 0, last = null, frame = 0;
    const swing = () => {
      const at = Number(range.value) / range.max * range.offsetWidth;
      const speed = at - (last ?? at);
      last = at;
      const target = Math.max(-38, Math.min(38, -speed * 2.2)); // the label trails behind the thumb
      spin = (spin + (target - angle) * 0.16) * 0.78;
      angle += spin;
      tip.style.rotate = angle.toFixed(1) + 'deg';
      if (Math.abs(angle) > 0.1 || Math.abs(spin) > 0.1 || speed) frame = requestAnimationFrame(swing);
      else { frame = 0; last = null; tip.style.rotate = ''; }
    };
    range.addEventListener('input', () => {
      box.value = Number(range.value) ? range.value : '';
      if (!frame && !still()) { last = Number(wrap.style.getPropertyValue('--p')) * range.offsetWidth; frame = requestAnimationFrame(swing); }
      draw();
    });
    box.addEventListener('input', () => { range.value = Number(box.value) || 0; draw(); });
    range.value = Number(box.value) || 0;
    draw();
  }
}

// ---------- heart that fills like liquid ----------
let hearts = 0;
export function heartHtml() {
  const id = 'heart' + ++hearts;
  const shape = 'M16 28S3.5 20.2 3.5 11.4A6.9 6.9 0 0 1 16 7.4a6.9 6.9 0 0 1 12.5 4C28.5 20.2 16 28 16 28z';
  return `<svg class="heart" viewBox="0 0 32 32" aria-hidden="true"><clipPath id="${id}"><path d="${shape}"/></clipPath>
    <g clip-path="url(#${id})"><g class="rise"><path class="wave" d="M-32 2q8-5 16 0t16 0 16 0 16 0 16 0 16 0V40H-32z"/></g></g><path class="edge" d="${shape}"/></svg>`;
}
