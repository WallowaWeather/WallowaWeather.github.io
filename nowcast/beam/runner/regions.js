// Part of BEAM's phone code (kept identical to BEAM's own build).
// js/runner/regions.js - where BEAM runs: its regions. A region is a 304 x 304 window of NOAA's HRRR 3 km Lambert grid (rows counted
// from the south edge, as every BEAM stack) and the static channels 31-38 the model reads there (terrain x 4, radar coverage x 4):
//   inw    the Inland Northwest: the frame BEAM was trained and tested on (Wallowa County inside it). Statics: the pack's beam.static.
//   socal  Southern California around Los Angeles County: the same model on a frame it never saw (EXPERIMENTAL: not tested there).
//          Statics: this build's static/socal.f16, made the way the Inland Northwest's were, its size and sha256 pinned here and
//          checked when it is read.
// Everything that depends on where the frame is takes a region (an id, or a region object): the radar, satellite, lightning and HRRR
// builders' lookups (each cached per region), the derived-input cache keys (they carry the region id), the static channels and a run's
// result. The Inland Northwest is the default everywhere, and its inputs come out exactly as before (the same bits, the same stack).
//
//   import { REGIONS, regionOf, loadRegionStatic } from './regions.js';
//   regionOf('socal').frame                     // { row0, col0, size: 304, km: 3, grid, rowsFrom: 'south' }
//   await loadRegionStatic('socal')             // Uint16Array(8 x 304 x 304) float16 bits, checked against the pin
'use strict';
import { hrrrLatLon } from '../../stormscope/lcc.js';
import { sha256hex } from '../engine/sha256.js';
import { staticBits, S, STATIC_COUNT } from './stack.js';

const HRRR_NX = 1799, HRRR_NY = 1059;   // the full HRRR CONUS grid (columns, rows)
const frame = (row0, col0) => Object.freeze({ row0, col0, size: S, km: 3, grid: 'HRRR 3 km Lambert', rowsFrom: 'south' });

export const REGIONS = Object.freeze({
  inw: Object.freeze({
    id: 'inw', name: 'Inland Northwest', trained: true,
    frame: frame(689, 260),
    static: 'pack',
    // the training pull's lightning box (42-49 N, 121-111 W, widened by 1 degree): flashes outside it were never counted in training
    glmBox: Object.freeze({ lat0: 41, lat1: 50, lon0: -122, lon1: -110 }),
  }),
  socal: Object.freeze({
    id: 'socal', name: 'Southern California', trained: false,
    // a frame centred on Los Angeles County's mainland box (29.3-39.1 N, 124.5-112.6 W at the pixel centres); its static channels made by
    // the Inland Northwest pack's own recipe (which rebuilds that pack's beam.static bit for bit) from USGS 3DEP terrain and the NEXRAD
    // radars around it (NOAA)
    frame: frame(292, 114),
    static: Object.freeze({ file: 'static/socal.f16', bytes: STATIC_COUNT * S * S * 2, sha256: 'fee796734aef20945359d86effba75ed2bab13bcb48ad6a0738ca2f05ad5f1af' }),
    // no box of its own: every flash over the frame counts (the frame's extent, see glmBoxOf)
    glmBox: null,
  }),
});
export const DEFAULT_REGION = 'inw';

const own = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);
const isInt = (v) => Number.isInteger(v);
/** a frame's identity for the lookups' caches */
export const frameKey = (r) => { const f = regionOf(r).frame; return `${f.row0},${f.col0},${f.size}`; };

/** a region of the caller's own (a test, a new area): checked, then frozen */
function checkRegion(r) {
  const f = r.frame || {};
  if (!/^[a-z][a-z0-9_-]{0,23}$/.test(r.id)) throw new Error(`BEAM region: bad id ${JSON.stringify(r.id)}`);
  if (!isInt(f.row0) || !isInt(f.col0) || f.size !== S || f.row0 < 0 || f.col0 < 0 || f.row0 + S > HRRR_NY || f.col0 + S > HRRR_NX) throw new Error(`BEAM region ${r.id}: the frame must be 304 x 304 inside the HRRR grid`);
  const st = r.static;
  if (!(st === 'pack' || (st && typeof st === 'object' && (typeof st.file === 'string' || typeof st.url === 'string') && /^[0-9a-f]{64}$/.test(st.sha256 || '')))) throw new Error(`BEAM region ${r.id}: static must be 'pack' or { file | url, bytes, sha256 }`);
  const b = r.glmBox;
  if (b != null && ![b.lat0, b.lat1, b.lon0, b.lon1].every(Number.isFinite)) throw new Error(`BEAM region ${r.id}: bad glmBox`);
  return Object.freeze({ id: r.id, name: String(r.name || r.id), trained: !!r.trained, frame: Object.freeze({ ...frame(f.row0, f.col0) }), static: st === 'pack' ? 'pack' : Object.freeze({ ...st }), glmBox: b ? Object.freeze({ ...b }) : null });
}

/** an id ('inw', 'socal'), a region object or nothing (the Inland Northwest) -> the region */
export function regionOf(r = null) {
  if (r == null || r === '') return REGIONS[DEFAULT_REGION];
  if (typeof r === 'string') { if (!own(REGIONS, r)) throw new Error(`BEAM: no region "${r}"`); return REGIONS[r]; }
  if (typeof r === 'object' && typeof r.id === 'string') {
    if (own(REGIONS, r.id)) {
      const k = REGIONS[r.id];
      if (r === k || (r.frame && r.frame.row0 === k.frame.row0 && r.frame.col0 === k.frame.col0)) return k;
      throw new Error(`BEAM: region "${r.id}" is taken (another frame)`);
    }
    return checkRegion(r);
  }
  throw new Error('BEAM: a region is an id or a region object');
}
/** what crosses to the input worker: a known region's id, else the region itself (plain data) */
export const regionRef = (r) => { const x = regionOf(r); return own(REGIONS, x.id) && REGIONS[x.id] === x ? x.id : { id: x.id, name: x.name, trained: x.trained, frame: { ...x.frame }, static: x.static === 'pack' ? 'pack' : { ...x.static }, glmBox: x.glmBox ? { ...x.glmBox } : null }; };

/** frame pixel (row from the south, column) -> { lat, lon } */
export function regionLatLon(region, row, col) { const f = regionOf(region).frame; return hrrrLatLon(f.col0 + col, f.row0 + row); }

const BOXES = new Map();
/** the lightning box of a region: its own (the Inland Northwest's training box), else the frame's extent (its outer pixel edges) plus
 *  0.05 degrees, so every flash over the frame is counted -> { lat0, lat1, lon0, lon1 } */
export function glmBoxOf(region) {
  const r = regionOf(region); if (r.glmBox) return r.glmBox;
  const k = frameKey(r); let b = BOXES.get(k); if (b) return b;
  const { row0, col0, size } = r.frame; let s = 90, n = -90, w = 180, e = -180;
  for (let i = 0; i <= size; i++) for (const [c, q] of [[i, 0], [i, size], [0, i], [size, i]]) {
    const p = hrrrLatLon(col0 - 0.5 + c, row0 - 0.5 + q);
    s = Math.min(s, p.lat); n = Math.max(n, p.lat); w = Math.min(w, p.lon); e = Math.max(e, p.lon);
  }
  b = Object.freeze({ lat0: s - 0.05, lat1: n + 0.05, lon0: w - 0.05, lon1: e + 0.05 });
  BOXES.set(k, b); return b;
}

// ------------------------------------------------------------------------------------------------ the static channels of a region file
const STATICS = new Map();   // frame key | pin -> Uint16Array: only a read that passed its checks is kept (never a pending, failed or aborted one)
export const STATIC_TIMEOUT_MS = 30e3;
const abortErr = () => Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ABORTED' });
/** the run's signal and a time limit as one signal, with AbortSignal.any where the browser has it (older Safari has not: the same by
 *  hand). The time limit is an ordinary timer, cleared by done() (AbortSignal.timeout's does not keep Node waiting for it)
 *  -> { signal, timedOut(), done() } */
export function deadline(signal, ms) {
  const tc = new AbortController(); let late = false;
  const t = setTimeout(() => { late = true; tc.abort(); }, ms);
  if (!signal) return { signal: tc.signal, timedOut: () => late, done() { clearTimeout(t); } };
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') return { signal: AbortSignal.any([signal, tc.signal]), timedOut: () => late && !signal.aborted, done() { clearTimeout(t); } };
  const ac = new AbortController(), stop = () => ac.abort();
  if (signal.aborted) ac.abort(); else signal.addEventListener('abort', stop, { once: true });
  tc.signal.addEventListener('abort', stop, { once: true });
  return { signal: ac.signal, timedOut: () => late && !signal.aborted, done() { clearTimeout(t); signal.removeEventListener('abort', stop); } };
}
async function readBytes(url, fetchFn, { signal = null, cache = undefined } = {}) {
  if (url.protocol === 'file:' && !fetchFn && globalThis.process && globalThis.process.versions && globalThis.process.versions.node) {   // Node: no fetch for file: URLs
    const fs = await import('node:fs/promises');
    return new Uint8Array(await fs.readFile(url, signal ? { signal } : undefined));
  }
  const init = { signal }; if (cache) init.cache = cache;
  const r = await (fetchFn || ((u, o) => globalThis.fetch(u, o)))(url.href, init);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}
/** a copy that failed its checks, replaced in every cache that holds it (the app's offline store) by the good bytes: best effort */
async function replaceCached(url, b) {
  try {
    const C = globalThis.caches; if (!C || typeof C.keys !== 'function') return 0;
    let n = 0;
    for (const name of await C.keys()) {
      const c = await C.open(name);
      if (await c.match(url.href)) { await c.put(url.href, new Response(b, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } })); n++; }
    }
    return n;
  } catch (e) { return 0; }
}
/**
 * the static channels 31-38 of a region whose statics are a file (not the pack's): read (relative to this module, or opts.url / the
 * region's static.url), its size and sha256 checked against the region's pin -> Promise<Uint16Array(8 x 304 x 304)>; a good read is
 * kept for the session.
 * opts: { fetch, url, allowPlaceholder, signal (the run's: Cancel), timeoutMs (default 30 s) } - a placeholder static is refused unless
 * allowPlaceholder (tests: the plumbing only, never a forecast). A read that takes longer than the time limit stops (STATIC_READ); the
 * run's signal stops it at once (AbortError). A copy of the wrong size or sha256 (an old copy in an offline store, a cut download) is
 * read ONCE more straight from the network - the address with ?sha=<pin> and cache 'reload', so neither the offline store (it answers
 * the app's own files from itself, whatever the cache mode) nor the browser's cache answers - and the good bytes replace the bad copy
 * where it was kept; only then is the file refused (STATIC_SIZE / STATIC_SHA256).
 */
export async function loadRegionStatic(region, { fetch: fetchFn = null, url = null, allowPlaceholder = false, signal = null, timeoutMs = STATIC_TIMEOUT_MS } = {}) {
  const r = regionOf(region), st = r.static;
  if (st === 'pack') throw Object.assign(new Error(`BEAM region ${r.id}: its static channels are the pack's (beam.static)`), { code: 'PACK_STATIC' });
  if (st.placeholder && !allowPlaceholder) throw Object.assign(new Error(`BEAM region ${r.id}: its static channels are a placeholder, not the region's terrain and radar coverage: no forecast is made from them`), { code: 'PLACEHOLDER_STATIC' });
  const k = frameKey(r) + '|' + st.sha256;
  if (STATICS.has(k)) return STATICS.get(k);
  if (signal && signal.aborted) throw abortErr();
  const u = url ? new URL(String(url), globalThis.location ? globalThis.location.href : import.meta.url) : new URL(st.url || ('../' + st.file), import.meta.url);
  const want = STATIC_COUNT * S * S * 2;
  const check = async (b) => (b.byteLength !== want || (st.bytes && b.byteLength !== st.bytes) ? 'STATIC_SIZE' : (await sha256hex(b)) !== st.sha256 ? 'STATIC_SHA256' : '');
  const read = async (from, cache) => {
    const d = deadline(signal, timeoutMs);
    try { return await readBytes(from, fetchFn, { signal: d.signal, cache }); } catch (e) {
      if (signal && signal.aborted) throw abortErr();
      throw Object.assign(new Error(`BEAM region ${r.id}: its static channels could not be read (${d.timedOut() ? `no answer in ${Math.round(timeoutMs / 1000)} s` : (e && e.message) || e})`), { code: 'STATIC_READ' });
    } finally { d.done(); }
  };
  let b = await read(u), bad = await check(b), more = '';
  if (bad && u.protocol !== 'file:') {   // once more, past every cache
    const fresh = new URL(u.href); fresh.searchParams.set('sha', st.sha256);
    let b2 = null;
    try { b2 = await read(fresh, 'reload'); } catch (e) { if (e && e.name === 'AbortError') throw e; more = ` (a fresh copy could not be read either: ${(e && e.message) || e})`; }
    if (b2 && !(await check(b2))) { b = b2; bad = ''; await replaceCached(u, b2); } else if (b2) more = ' (a fresh copy was no better)';
  }
  if (bad === 'STATIC_SIZE') throw Object.assign(new Error(`BEAM region ${r.id}: its static file is ${b.byteLength} bytes, expected ${want}${more}`), { code: 'STATIC_SIZE' });
  if (bad) throw Object.assign(new Error(`BEAM region ${r.id}: its static file does not match the pinned sha256${more}`), { code: 'STATIC_SHA256' });
  const bits = staticBits(b);
  STATICS.set(k, bits);
  return bits;
}
