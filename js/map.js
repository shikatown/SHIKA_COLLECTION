/* map.js — まち巡り画面と地図。
   地図は OpenStreetMap の標準タイルをそのまま表示する簡易スリッピーマップ。
   利用条件により、画面のすみに出典（© OpenStreetMap contributors）を必ず出す。
   経路・所要時間・ナビは Google Maps へ外部リンクで渡す。 */

import { app, isVisited, mapCards, commit } from './state.js';
import { el, clear, toast, dialog, cardFace, mapsRouteUrl, mapsCourseUrl } from './ui.js';
import * as geo from './geo.js';
import { coinCfg } from './rewards.js';
import { sfx, unlock } from './sound.js';
import { go } from './router.js';
import { openViewer } from './card-3d.js';
import { maybeCelebrateTitles } from './title-complete.js';
import { trackEvent } from './analytics.js';
import { showGuide } from './guide.js';
import { APPROX_HINT_M, getGeoDevice, geoPermissionHint, showGeoGuide } from './geo-guide.js';

/* 地図の絞り込み。モデルコースは、巡る順に並べたカード番号 */
const MAP_FILTERS = [
  { key: 'all', label: 'すべて' },
  { key: 'unvisited', label: '未訪問' },
  { key: 'visited', label: '訪問済み' },
  { key: 'history', label: '歴史と絶景を巡る志賀町観光モデルコース', ids: ['045', '041', '036', '035', '042', '046'] },
  { key: 'scenic', label: '絶景スポットを巡る志賀町観光モデルコース', ids: ['043', '041', '038', '037', '036', '035', '033', '034'] },
];
let mapFilter = 'all';   // 画面を移っても覚えておく

/** 絞り込みに当てはまるスポット */
function filteredSpots(key) {
  const all = mapCards();
  const f = MAP_FILTERS.find((x) => x.key === key) || MAP_FILTERS[0];
  if (f.ids) return f.ids.map((id) => all.find((c) => c.id === id)).filter(Boolean);
  if (key === 'unvisited') return all.filter((c) => c.gps.enabled && !isVisited(c.id));
  if (key === 'visited') return all.filter((c) => isVisited(c.id));
  return all;
}

/**
 * 現在地から全部のスポットを回るとき、道のりが短くなる順番を作る。
 * 距離は直線のめやす（アプリの中だけで計算する。現在地はどこにも送らない）。
 * 8か所までは、ありうる順番をすべて試して最短を選ぶ。それより多いときは、近い所から順に選ぶ。
 * @param {Array} spots スポット（カード）
 * @param {{lat:number,lng:number}|null} from 現在地。無ければ元の順のまま
 */
function bestOrder(spots, from) {
  if (!from || spots.length < 2) return spots.slice();
  const n = spots.length;
  // 距離の表を先に作る（同じ計算を何度もしない）。d0[i] = 現在地から i、d[i][j] = i から j
  const d0 = spots.map((c) => geo.distanceMeters(from.lat, from.lng, c.gps.lat, c.gps.lng));
  const d = spots.map((a) => spots.map((b) => geo.distanceMeters(a.gps.lat, a.gps.lng, b.gps.lat, b.gps.lng)));
  if (n <= 8) {
    let bestIdx = null;
    let bestLen = Infinity;
    const used = new Array(n).fill(false);
    const acc = [];
    const walk = (len, last) => {
      if (len >= bestLen) return;               // すでに長いので、この先は見ない
      if (acc.length === n) { bestLen = len; bestIdx = acc.slice(); return; }
      for (let i = 0; i < n; i += 1) {
        if (used[i]) continue;
        used[i] = true;
        acc.push(i);
        walk(len + (last < 0 ? d0[i] : d[last][i]), i);
        acc.pop();
        used[i] = false;
      }
    };
    walk(0, -1);
    return bestIdx ? bestIdx.map((i) => spots[i]) : spots.slice();
  }
  // 近い所から順に選ぶ
  const rest = spots.map((c, i) => i);
  const out = [];
  let last = -1;
  while (rest.length) {
    let bi = 0;
    let bd = Infinity;
    rest.forEach((i, k) => { const x = last < 0 ? d0[i] : d[last][i]; if (x < bd) { bd = x; bi = k; } });
    last = rest.splice(bi, 1)[0];
    out.push(spots[last]);
  }
  return out;
}

const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_ATTR = 'OpenStreetMap contributors';
const TILE_ATTR_URL = 'https://www.openstreetmap.org/copyright';
const MIN_Z = 8, MAX_Z = 18;

/* ===== 投影 ===== */
function project(lat, lng, z) {
  const s = 256 * Math.pow(2, z);
  const x = ((lng + 180) / 360) * s;
  const sin = Math.sin((lat * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s;
  return { x, y };
}
function unproject(x, y, z) {
  const s = 256 * Math.pow(2, z);
  const lng = (x / s) * 360 - 180;
  const n = Math.PI - 2 * Math.PI * (y / s);
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { lat, lng };
}

/* ===== 地図 ===== */
export function createMap(container, { center, zoom }) {
  let z = Math.min(MAX_Z, Math.max(MIN_Z, zoom));
  let c = project(center.lat, center.lng, z);
  const tilesLayer = el('div', { class: 'map__tiles' });
  const markerLayer = el('div', { class: 'map__tiles' });
  container.append(tilesLayer, markerLayer);
  container.append(el('div', { class: 'map__attr' }, [
    el('span', { text: '地図：© ' }),
    el('a', { text: TILE_ATTR, attrs: { href: TILE_ATTR_URL, target: '_blank', rel: 'noopener noreferrer' } }),
  ]));

  const zoomBox = el('div', { class: 'map__zoom' });
  const zin = el('button', { attrs: { type: 'button', 'aria-label': '拡大' }, text: '+' });
  const zout = el('button', { attrs: { type: 'button', 'aria-label': '縮小' }, text: '−' });
  zoomBox.append(zin, zout);
  container.append(zoomBox);

  let markers = [];
  let me = null;
  let raf = 0;

  function size() { return { w: container.clientWidth, h: container.clientHeight }; }

  function draw() {
    const { w, h } = size();
    const left = c.x - w / 2, top = c.y - h / 2;
    const n = Math.pow(2, z);
    const x0 = Math.floor(left / 256), x1 = Math.floor((left + w) / 256);
    const y0 = Math.floor(top / 256), y1 = Math.floor((top + h) / 256);
    const keep = new Set();

    for (let ty = y0; ty <= y1; ty++) {
      if (ty < 0 || ty >= n) continue;
      for (let tx = x0; tx <= x1; tx++) {
        const wx = ((tx % n) + n) % n;
        const key = `${z}/${wx}/${ty}`;
        keep.add(key + `@${tx}`);
        let img = tilesLayer.querySelector(`[data-k="${key}@${tx}"]`);
        if (!img) {
          img = el('img', {
            class: 'map__tile',
            attrs: {
              'data-k': `${key}@${tx}`, alt: '', loading: 'eager', decoding: 'async',
              src: TILE_URL.replace('{z}', z).replace('{x}', wx).replace('{y}', ty),
            },
          });
          img.addEventListener('error', () => { img.style.visibility = 'hidden'; });
          tilesLayer.append(img);
        }
        img.style.transform = `translate(${tx * 256 - left}px, ${ty * 256 - top}px)`;
      }
    }
    for (const img of Array.from(tilesLayer.children)) {
      if (!keep.has(img.dataset.k)) img.remove();
    }
    placeMarkers(left, top);
  }

  function placeMarkers(left, top) {
    for (const m of markers) {
      const p = project(m.lat, m.lng, z);
      m.node.style.left = `${p.x - left}px`;
      m.node.style.top = `${p.y - top}px`;
    }
    if (me) {
      const p = project(me.lat, me.lng, z);
      me.node.style.left = `${p.x - left}px`;
      me.node.style.top = `${p.y - top}px`;
    }
  }

  // 描画はフレームにまとめるが、フレームが来ない環境でも必ず描けるよう保険を置く
  let guard = 0;
  function schedule() {
    cancelAnimationFrame(raf);
    clearTimeout(guard);
    raf = requestAnimationFrame(() => { clearTimeout(guard); draw(); });
    guard = setTimeout(() => { cancelAnimationFrame(raf); draw(); }, 120);
  }

  /* 操作：1本指で動かす／2本指でつまんで拡大・縮小。
     タイルは整数のズームでしか無いので、つまんでいるあいだは見た目だけを拡大し、
     指を離したところで近いズームに寄せて描き直す。 */
  const pts = new Map();          // いま触れている指
  let drag = null;
  let pinch = null;

  const local = (e) => {
    const r = container.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const midOf = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const distOf = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) || 1;
  const clampZ = (v) => Math.min(MAX_Z, Math.max(MIN_Z, v));

  /** 画面のある点が指している緯度経度 */
  function pointToLatLng(pt) {
    const { w, h } = size();
    return unproject(c.x - w / 2 + pt.x, c.y - h / 2 + pt.y, z);
  }
  /** ある緯度経度を、画面のある点に合わせる */
  function anchorAt(ll, pt, nz) {
    const { w, h } = size();
    z = nz;
    const p = project(ll.lat, ll.lng, nz);
    c = { x: p.x - (pt.x - w / 2), y: p.y - (pt.y - h / 2) };
    tilesLayer.replaceChildren();
    schedule();
  }

  function startPinch() {
    const [a, b] = [...pts.values()];
    const m = midOf(a, b);
    pinch = { d0: distOf(a, b), m0: m, m, s: 1, ll: pointToLatLng(m), z0: z };
    drag = null;
    tilesLayer.style.transformOrigin = `${m.x}px ${m.y}px`;
    markerLayer.style.transformOrigin = `${m.x}px ${m.y}px`;
  }
  function movePinch() {
    const [a, b] = [...pts.values()];
    pinch.m = midOf(a, b);
    pinch.s = distOf(a, b) / pinch.d0;
    const t = `translate(${pinch.m.x - pinch.m0.x}px, ${pinch.m.y - pinch.m0.y}px) scale(${pinch.s})`;
    tilesLayer.style.transform = t;
    markerLayer.style.transform = t;
  }
  function endPinch() {
    const { s, m, ll, z0 } = pinch;
    pinch = null;
    tilesLayer.style.transform = '';
    markerLayer.style.transform = '';
    anchorAt(ll, m, clampZ(Math.round(z0 + Math.log2(s))));
  }

  container.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.map__zoom') || e.target.closest('.map__pin')) return;
    try { container.setPointerCapture(e.pointerId); } catch (_) { /* 取れない端末でも指の追跡は続ける */ }
    pts.set(e.pointerId, local(e));
    if (pts.size >= 2) startPinch();
    else drag = local(e);
  });
  container.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, local(e));
    if (pinch) { movePinch(); return; }
    if (!drag) return;
    const p = local(e);
    c = { x: c.x - (p.x - drag.x), y: c.y - (p.y - drag.y) };
    drag = p;
    schedule();
  });
  const endPointer = (e) => {
    pts.delete(e.pointerId);
    if (pinch && pts.size < 2) endPinch();
    // 片方だけ離したら、残った指でそのまま動かせるようにする
    drag = pts.size === 1 ? { ...[...pts.values()][0] } : null;
  };
  container.addEventListener('pointerup', endPointer);
  container.addEventListener('pointercancel', endPointer);

  container.addEventListener('wheel', (e) => {
    e.preventDefault();
    // 指やカーソルの下の場所を動かさずに拡大縮小する
    setZoom(z + (e.deltaY < 0 ? 1 : -1), local(e));
  }, { passive: false });

  function setZoom(nz, at) {
    nz = clampZ(nz);
    if (nz === z) return;
    const { w, h } = size();
    const pt = at || { x: w / 2, y: h / 2 };
    anchorAt(pointToLatLng(pt), pt, nz);
  }
  zin.addEventListener('click', () => setZoom(z + 1));
  zout.addEventListener('click', () => setZoom(z - 1));

  const api = {
    setCenter(lat, lng, nz) {
      if (nz) z = Math.min(MAX_Z, Math.max(MIN_Z, nz));
      c = project(lat, lng, z);
      tilesLayer.replaceChildren();
      schedule();
    },
    addMarker(lat, lng, { color = '#2f6f8f', label = '', onClick = null, star = false } = {}) {
      const node = el('div', { class: `map__pin${star ? ' map__pin--star' : ''}`, attrs: { title: label } });
      /* 訪問した場所は、ピンの代わりに金の星を立てる（固定の図形なので innerHTML で差し込む） */
      node.innerHTML = star
        ? '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 2.6l3.9 8.3 9.1 1.1-6.7 6.2 1.8 9L16 22.7l-8.1 4.5 1.8-9L3 12l9.1-1.1z" fill="#f2b632" stroke="#8a5a00" stroke-width="1.6" stroke-linejoin="round"/><path d="M16 6.8l2.5 5.3 5.4.7" fill="none" stroke="#fff3c4" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" opacity=".85"/></svg>'
        : `<svg viewBox="0 0 26 32" aria-hidden="true"><path d="M13 31C13 31 24 19.5 24 12A11 11 0 1 0 2 12c0 7.5 11 19 11 19z" fill="${color}" stroke="#fff" stroke-width="1.6"/><circle cx="13" cy="12" r="4" fill="#fff"/></svg>`;
      if (onClick) node.addEventListener('click', onClick);
      markerLayer.append(node);
      markers.push({ lat, lng, node });
      schedule();
      return node;
    },
    /** ピンを全部はずす（絞り込みを変えたとき） */
    clearMarkers() {
      for (const m of markers) m.node.remove();
      markers = [];
      schedule();
    },
    /** いくつかの地点が全部入るように、真ん中と拡大を合わせる（近づきすぎないよう 15 まで） */
    fitBounds(points, pad = 36) {
      if (!points.length) return;
      const { w, h } = size();
      const box = (nz) => {
        const ps = points.map((p) => project(p.lat, p.lng, nz));
        const xs = ps.map((p) => p.x);
        const ys = ps.map((p) => p.y);
        return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
      };
      let nz = Math.min(15, MAX_Z);
      for (; nz > MIN_Z; nz -= 1) {
        const b = box(nz);
        // ピンは先が地点を指して上に伸びるので、上は多めにあける
        if (b.maxX - b.minX <= w - pad * 2 && b.maxY - b.minY <= h - pad * 2 - 30) break;
      }
      const b = box(nz);
      z = nz;
      c = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 - 15 };
      tilesLayer.replaceChildren();
      schedule();
    },
    setMe(lat, lng) {
      if (!me) { me = { node: el('div', { class: 'map__me' }) }; markerLayer.append(me.node); }
      me.lat = lat; me.lng = lng;
      schedule();
    },
    redraw: schedule,
    destroy() { cancelAnimationFrame(raf); clearTimeout(guard); markers = []; me = null; },
  };
  draw();
  window.addEventListener('resize', schedule);
  return api;
}

/* ===== まち巡り画面 ===== */

let mapApi = null;
let redrawList = null;   // いま出ている一覧を作り直す（現在地が分かったら、近い順に並べ直すため）

export function renderMap(view, params) {
  clear(view);
  if (mapApi) { mapApi.destroy(); mapApi = null; }

  /* 絞り込み。3段（1段目：すべて・未訪問・訪問済み／2段目・3段目：モデルコース）。横にスクロールさせない。
     選んだものに当てはまるスポットのピンだけを地図に出す。ピンは今までどおり、訪問済みは金の星、まだの所はピン。 */
  const chips = el('div', { class: 'mapfilter', attrs: { role: 'group', 'aria-label': 'スポットを絞り込む' } });
  const chipRow = el('div', { class: 'mapfilter__row' });
  chips.append(chipRow);
  view.append(chips);

  const box = el('div', { class: 'mapwrap' });
  view.append(box);
  const empty = el('div', { class: 'map__empty', attrs: { hidden: '' } });

  const cfg = app.config || {};
  const home = cfg.mapCenter || { lat: 37.1057, lng: 136.7376 };
  mapApi = createMap(box, { center: home, zoom: cfg.mapZoom || 11 });
  box.append(empty);

  const drawPins = (fit) => {
    mapApi.clearMarkers();
    const list = filteredSpots(mapFilter);
    for (const c of list) {
      mapApi.addMarker(c.gps.lat, c.gps.lng, {
        color: c.gps.enabled ? '#2f6f8f' : '#a29a8c',
        star: isVisited(c.id),
        label: c.name,
        onClick: () => go(`#/card/${c.id}`),
      });
    }
    empty.hidden = list.length > 0;
    empty.textContent = mapFilter === 'visited' ? 'まだ訪問したスポットはありません' : 'すべてのスポットを訪問しました！';
    if (!fit) return;
    // 「すべて」はいつもの位置。ほかは選んだピンが全部入るように合わせる
    if (mapFilter === 'all' || !list.length) mapApi.setCenter(home.lat, home.lng, cfg.mapZoom || 11);
    else mapApi.fitBounds(list.map((c) => ({ lat: c.gps.lat, lng: c.gps.lng })));
  };

  /* 「近くのスポットを探す」の下に出す、選んだ絞り込みのスポット一覧。
     モデルコースは、決めた順（MAP_FILTERS の ids の順）に番号を振って並べ、
     1つずつの経路のほかに、全部の場所を回る経路（Googleマップに全部のピンが出る）も出す。
     現在地が分かっているときは、直線のおよその距離も添える。 */
  function drawList() {
    clear(listBox);
    const f = MAP_FILTERS.find((x) => x.key === mapFilter) || MAP_FILTERS[0];
    const base = filteredSpots(mapFilter);
    /* 現在地が分かっていれば、どの絞り込みでも近い順に並べる（「近くのスポットを探す」を押したあとなど）。
       モデルコースの番号は、コースで決めた順（base の並び）のまま添える。 */
    const near = geo.hasFix();
    const list = near
      ? base.slice().sort((a, b) => geo.distanceFromMe(a.gps.lat, a.gps.lng) - geo.distanceFromMe(b.gps.lat, b.gps.lng))
      : base;
    listBox.append(el('div', { class: 'homehead' }, [
      el('span', { text: near ? '近い順' : (f.ids ? 'コースの順番' : f.label) }),
      el('b', { text: `${list.length} か所` }),
    ]));
    if (!list.length) {
      listBox.append(el('p', { class: 'muted center', style: { margin: '6px 0 0' }, text: mapFilter === 'visited' ? 'まだ訪問したスポットはありません' : '当てはまるスポットはありません' }));
      return;
    }
    /* モデルコースは、全部の場所を回る経路も出す。
       現在地が分かっていれば、道のりが短くなる順に並べ替えてから渡す（bestOrder）。
       押した時点の現在地で計算し直すので、移動していても近い順になる。 */
    let orderIdx = null;   // 経路で回る順番（list の何番目を、何番目に回るか）
    if (f.ids && base.length > 1) {
      const routeOf = () => {
        const me = geo.myPosition();
        const order = bestOrder(base, me);
        orderIdx = me ? order.map((c) => base.indexOf(c)) : null;
        return mapsCourseUrl(order.map((c) => ({ lat: c.gps.lat, lng: c.gps.lng })));
      };
      const link = el('a', {
        class: 'btn btn--block spotlist__all',
        attrs: { href: routeOf(), target: '_blank', rel: 'noopener noreferrer' },
        html: '<span>コース全体の経路をGoogleマップで見る</span>',
      });
      // 押した瞬間に、そのときの現在地で並べ替え直す（リンクをたどる前に書き換える）
      link.addEventListener('click', () => { link.href = routeOf(); trackEvent('outbound', { link: 'route_course' }); });
      listBox.append(link);
      if (orderIdx) {
        listBox.append(el('p', { class: 'spotlist__note', text: `現在地から、道のりが短くなる順に回ります（直線距離のめやす）。経路の順：${orderIdx.map((i) => i + 1).join(' → ')}` }));
      } else {
        const note = el('p', { class: 'spotlist__note', text: '現在地から出発して、下の順に回ります。現在地が分かると、近い順に並べ替えます。' });
        listBox.append(note);
        // 現在地を取ってから並べ替える（チェックインはしない）
        listBox.append(el('button', {
          class: 'btn btn--block spotlist__locate', attrs: { type: 'button' }, text: '現在地を取得して、近い順にする',
          on: { click: (e) => locateForCourse(e.currentTarget) },
        }));
      }
    }
    list.forEach((c) => {
      const row = el('div', { class: 'spotlist__row', attrs: { role: 'button', tabindex: '0' } });
      row.append(el('span', {
        class: `spotlist__no${isVisited(c.id) ? ' is-visited' : ''}`,
        text: f.ids ? String(base.indexOf(c) + 1) : (isVisited(c.id) ? '★' : '●'),
      }));
      const mid = el('span', { class: 'spotlist__b' });
      mid.append(el('span', { class: 'spotlist__n', text: c.name }));
      const state = isVisited(c.id) ? '訪問済み' : (c.gps.enabled ? '未訪問' : '');
      const dist = geo.hasFix() ? geo.distanceText(c.gps.lat, c.gps.lng) : '';
      const step = orderIdx ? `経路の順 ${orderIdx.indexOf(base.indexOf(c)) + 1}番目` : '';
      mid.append(el('span', { class: 'spotlist__s', text: [state, dist, step].filter(Boolean).join(' ・ ') }));
      row.append(mid);
      const goLink = el('a', {
        class: 'spotlist__go',
        attrs: { href: mapsRouteUrl(c.gps.lat, c.gps.lng), target: '_blank', rel: 'noopener noreferrer', 'aria-label': `${c.name}への経路をGoogleマップで見る` },
        text: '経路',
      });
      goLink.addEventListener('click', () => trackEvent('outbound', { link: 'route_spot' }));
      row.append(goLink);
      const open = () => go(`#/card/${c.id}`);
      row.addEventListener('click', (e) => { if (!e.target.closest('a')) open(); });
      row.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === row) { e.preventDefault(); open(); } });
      listBox.append(row);
    });
  }

    // 「近くのスポットを探す」から一覧を作り直すための入口（現在地が分かると、近い順に並び替わる）
  redrawList = drawList;

  /** 一覧を現在地から近い順にするために、現在地だけを取る（チェックインはしない） */
  async function locateForCourse(btnEl) {
    unlock();
    if (!geo.supported()) { await geoFailDialog('unsupported'); return; }
    const before = btnEl.textContent;
    btnEl.disabled = true;
    try {
      const me = await geo.acquire((msg) => { btnEl.textContent = msg; });
      mapApi.setMe(me.lat, me.lng);
      status.textContent = `現在地: ${geo.fixAgeMinutes()}分前に確認`;
      drawList();
    } catch (e) {
      btnEl.disabled = false;
      btnEl.textContent = before;
      if (String(e.message) !== 'busy') await geoFailDialog(geo.errorKind(e));
    }
  }

  const chipBtns = MAP_FILTERS.map((f) => {
    const b = el('button', {
      class: `mapchip${f.ids ? ' mapchip--wide' : ''}${mapFilter === f.key ? ' is-active' : ''}`,
      attrs: { type: 'button', 'aria-pressed': String(mapFilter === f.key) },
      text: f.label,
    });
    b.addEventListener('click', () => {
      mapFilter = f.key;
      chipBtns.forEach((x, i) => {
        const on = MAP_FILTERS[i].key === mapFilter;
        x.classList.toggle('is-active', on);
        x.setAttribute('aria-pressed', String(on));
      });
      drawPins(true);
      drawList();
    });
    (f.ids ? chips : chipRow).append(b);
    return b;
  });
  drawPins(mapFilter !== 'all');
  const me = geo.myPosition();
  if (me) mapApi.setMe(me.lat, me.lng);

  const status = el('p', { class: 'muted center', style: { marginTop: '10px' } });
  status.textContent = geo.hasFix()
    ? `現在地: ${geo.fixAgeMinutes()}分前に確認`
    : '現在地は取得していません';
  view.append(status);

  const btn = el('button', {
    class: 'btn btn--primary btn--block btn--lg', attrs: { type: 'button' },
    text: '近くのスポットを探す',
    style: { marginTop: '4px' },
    on: { click: () => runCheckIn(view, status, btn) },
  });
  view.append(btn);

  // 選んだ絞り込みのスポットを、ボタンの下に一覧で出す（モデルコースは巡る順）
  const listBox = el('div', { class: 'spotlist' });
  view.append(listBox);
  drawList();


  if (params && params.checkin) setTimeout(() => runCheckIn(view, status, btn), 60);

  // 初めて開いたときだけの案内（お知らせやチェックインの結果が出ていれば、閉じてから出る）
  showGuide('mapGuideShown', {
    icon: 'pin',
    title: 'まち巡りのあそびかた',
    lines: [
      '地図のピンが、チェックインできるスポットです。',
      '上のボタンで、未訪問・訪問済み・モデルコースのスポットに絞り込めます。',
      'スポットの近くで「近くのスポットを探す」を押すと、チェックインして SHIKA COIN がもらえます。',
      '行った場所は、金の星に変わります。',
    ],
  });
}

/* ===== チェックイン ===== */

/**
 * 現在地を確認できなかったときの案内。理由ごとに、利用者がすることを分けて伝える。
 * 以前はどの理由でも「屋外で再度お試しください」だったので、許可していない人は何度試しても直らなかった。
 * @returns {Promise<boolean>} 「もう一度試す」を押したら true
 */
async function geoFailDialog(kind) {
  const { isIOS, isAndroid, androidBrowser, iosBrowser, isPWA } = getGeoDevice();
  const closeOnly = [{ label: '閉じる', value: false, primary: true }];
  const withRetry = [{ label: '閉じる', value: false }, { label: 'もう一度試す', value: true, primary: true }];
  const steps = (lines) => {
    const ol = el('ol', { class: 'geofail__steps' });
    for (const t of lines) ol.append(el('li', { text: t }));
    return ol;
  };
  const note = (text) => el('p', { class: 'geofail__note', text });
  const settingsVariantNote = '※機種やOS・ブラウザのバージョンによって、項目の名前や場所が異なることがあります。見つからないときは、お使いの機種やブラウザの説明書・サポートページで「位置情報」の設定方法をご確認ください。';
  const pwaWarning = () => el('p', { class: 'geofail__warn', text: '「データを削除して権限をリセット」は押さないでください。カードやコインなど、しかコレの遊びの記録が消えてしまいます。' });
  const longPressNote = () => note('長押ししても「サイトの設定」が出ない機種では、Chrome を開き、右上の「︙」→「設定」→「サイトの設定」→「位置情報」から shikatown.github.io を選んで変えられます。');
  const webviewMessage = 'LINE などのアプリの中で開いていると、位置情報が正しく使えないことがあります。画面のメニューから「ブラウザで開く」（Chrome で開く）を選んで、開き直してください。';
  const webviewNote = () => note('アプリの中とブラウザでは、遊びのデータが別になります。設定のバックアップで移せます。');
  const outdoorMessage = '屋外など、空が見える場所へ移動してから、もう一度お試しください。';
  const iosBrowserMessage = 'iPhoneの「設定」→「アプリ」→ お使いのブラウザ（Chrome など）→「位置情報」で「このアプリの使用中」を選び、「正確な位置情報」をオンにしてください。';
  const iosInappMessage = 'LINE などのアプリの中で開いていると、位置情報が正しく使えないことがあります。画面のメニューから「Safariで開く」（ブラウザで開く）を選んで、開き直してください。';
  const iosInappNote = () => note('アプリの中とSafariでは、遊びのデータが別になります。設定のバックアップで移せます。');
  const iosPwaNote = () => note('※iPhoneでホーム画面に追加したアプリでは、iOSの仕様により位置情報を利用できない場合があります。その場合は、Safariで開いてご利用ください（ホーム画面のアプリとSafariでは遊びのデータが別になります。設定のバックアップで移せます）。');
  let guideRoute = null;

  let title;
  let body;
  let actions = withRetry;
  if (kind === 'unsupported') {
    title = '現在地を使えません';
    body = ['この端末・ブラウザでは位置情報を取得できません。'];
    actions = closeOnly;
  } else if (kind === 'denied') {
    title = '位置情報が許可されていません';
    if (!window.isSecureContext) {
      body = ['安全な接続（https）で開いていないため、位置情報を使えません。https:// から始まるアドレスで開き直してください。'];
    } else if (isIOS) {
      if (iosBrowser === 'ios-safari') {
        guideRoute = 'ios-precise';
        const lines = [
          '「設定」アプリ→「プライバシーとセキュリティ」→「位置情報サービス」をオンにする',
          '同じ画面の「Safariのウェブサイト」を押し、「次回または共有時に確認」か「このアプリの使用中」を選ぶ（「正確な位置情報」もオン）',
        ];
        if (!isPWA) lines.push('Safariに戻り、アドレスバーの左の「≡」→ メニューを下へ送って「ウェブサイトの設定…」→「位置情報」を「確認」か「許可」にする');
        body = ['このサイトに位置情報の利用が許可されていないため、現在地を確認できません。', steps(lines)];
        if (isPWA) {
          body.push(iosPwaNote(), '変更したら、しかコレを開き直して「近くのスポットを探す」をもう一度押してください。');
        } else {
          body.push('変更したら、この画面に戻って「近くのスポットを探す」をもう一度押してください。',
            note('古いiOSでは、アドレスバーの「ぁあ」から「Webサイトの設定」を開きます。'), iosPwaNote());
        }
      } else if (iosBrowser === 'ios-inapp') {
        body = [iosInappMessage, iosInappNote(), outdoorMessage];
      } else {
        body = [iosBrowserMessage, outdoorMessage];
      }
    } else if (isAndroid) {
      body = ['このサイトに位置情報の利用が許可されていないため、現在地を確認できません。'];
      if (androidBrowser === 'chrome') {
        guideRoute = isPWA ? 'pwa' : 'web';
        body.push(steps(isPWA ? [
          'しかコレを閉じて、ホーム画面の「しかコレ」のアイコンを長く押す',
          '出てきた「サイトの設定」→「位置情報」を押して、「正確な位置」を選ぶ',
          '端末の位置情報がオフなら、画面上から下へスワイプしてオンにする',
        ] : [
          '画面の右上の「︙」→「サイトの設定」→「権限」を押す',
          '「位置情報」のスイッチをオンにして、「許可・正確」にする',
          '端末の位置情報がオフなら、画面上から下へスワイプしてオンにする',
        ]));
        if (isPWA) body.push('変更したら、しかコレを開き直して「近くのスポットを探す」をもう一度押してください。', pwaWarning(), longPressNote());
        else body.push('変更したら、ページを開き直して「近くのスポットを探す」をもう一度押してください。');
      } else if (androidBrowser === 'webview') {
        body.push(webviewMessage, webviewNote());
      } else {
        body.push('ブラウザのサイトの設定で、このサイトの位置情報を「許可」にしてください。',
          '端末の位置情報がオフなら、画面上から下へスワイプしてオンにする');
      }
    } else {
      body = [
        'このサイトに位置情報の利用が許可されていないため、現在地を確認できません。',
        'ブラウザのサイト設定で、このサイトの位置情報を「許可」に変更してから、もう一度お試しください。',
      ];
    }
    actions = closeOnly;   // 設定を変えるまでは、何度試しても同じ結果になる
  } else if (kind === 'unavailable') {
    title = '現在地が見つかりませんでした';
    body = [
      '端末の位置情報（GPS）がオフになっていないか確認してください。',
      '建物の中や地下では見つからないことがあります。',
    ];
  } else if (kind === 'inaccurate') {
    const acc = geo.currentAccuracy();
    title = '現在地の精度が足りませんでした';
    body = [
      acc != null
        ? `いまの精度は約 ${acc} m です。チェックインには約 ${geo.accuracyLimit()} m 以内の精度が必要です。`
        : `チェックインには約 ${geo.accuracyLimit()} m 以内の精度が必要です。`,
      '屋外など、空が見える場所へ移動してから、もう一度お試しください。',
    ];
    if (!isIOS && isAndroid) {
      if (androidBrowser === 'chrome') {
        guideRoute = isPWA ? 'pwa' : 'web';
        body.splice(1);
        if (acc != null && acc >= APPROX_HINT_M) {
          body.push('位置情報の許可で「おおよその位置」が選ばれている可能性があります。次の手順で「正確な位置」に切り替えてください。');
        } else {
          body.push(outdoorMessage, 'それでも直らないときは、位置情報の許可が「おおよその位置」になっていないか確かめてください。');
        }
        body.push(steps(isPWA ? [
          'しかコレを閉じて、ホーム画面の「しかコレ」のアイコンを長く押す',
          '出てきた「サイトの設定」を押す',
          '「位置情報」を押して「正確な位置」を選ぶ',
          'しかコレを開き直して「近くのスポットを探す」をもう一度押す',
        ] : [
          '画面の右上の「︙」→「サイトの設定」→「権限」を押す',
          '「位置情報」の文字のところを押して「許可・正確」にする',
          '画面を閉じて「近くのスポットを探す」をもう一度押す',
        ]));
        if (isPWA) {
          body.push(pwaWarning(),
            note('「位置情報」が見つからないときや切り替えられないとき（はじめに「今回のみ許可」を選んだとき）は、しかコレを閉じ、最近使ったアプリの一覧からも消してから開き直してください。確認が出たら「正確な位置」を選んで「サイトへのアクセス時は許可」を押してください。'),
            longPressNote());
        } else {
          body.push(note('「位置情報」を押しても切り替わらないとき（はじめに「今回のみ許可」を選んだとき）は、同じ画面の「権限をリセット」を押してから「近くのスポットを探す」を押し、確認が出たら「正確な位置」を選んで「サイトへのアクセス時は許可」を押してください。'));
        }
        if (isPWA || (acc != null && acc >= APPROX_HINT_M)) body.push(note('それでも直らないときは、屋外の空が見える場所でお試しください。端末の「設定」→「アプリ」→「Chrome」→「権限」→「位置情報」で「正確な位置情報を使用」がオンになっているかも確かめてください。'));
      } else if (androidBrowser === 'webview') {
        body.splice(1, 1, webviewMessage, webviewNote(), outdoorMessage);
      } else {
        body.splice(1, 0, 'ブラウザのサイトの設定で、このサイトの位置情報が「おおよそ」ではなく「正確」になっているか確かめてください。');
      }
    } else if (isIOS) {
      body.splice(1);
      if (iosBrowser === 'ios-safari') {
        guideRoute = 'ios-precise';
        const approximate = acc != null && acc >= APPROX_HINT_M;
        if (approximate) {
          body.push('iPhoneの設定で「正確な位置情報」がオフになっている可能性があります。次の手順でオンにしてください。');
        } else {
          body.push(outdoorMessage, 'それでも直らないときは、iPhoneの設定で「正確な位置情報」がオフになっていないか確かめてください。');
        }
        body.push(steps([
          '「設定」アプリを開き、「プライバシーとセキュリティ」→「位置情報サービス」を押す',
          '一覧の「Safariのウェブサイト」を押す',
          '「正確な位置情報」をオンにする',
          'しかコレに戻って「近くのスポットを探す」をもう一度押す',
        ]));
        if (isPWA) body.push(note('ホーム画面に追加したしかコレも、この「Safariのウェブサイト」の設定に従います。'));
        if (approximate) body.push(note('それでも直らないときは、屋外の空が見える場所でお試しください。'));
      } else if (iosBrowser === 'ios-inapp') {
        body.push(iosInappMessage, iosInappNote(), outdoorMessage);
      } else {
        body.push(iosBrowserMessage, outdoorMessage);
      }
    } else if (!isIOS) {
      body.push('パソコンは GPS がないため、精度が足りないことがあります。スマートフォンでお試しください。');
    }
  } else {
    // 時間切れと、理由の分からない失敗
    title = '時間内に現在地を確認できませんでした';
    body = [
      '電波の状況によって、時間がかかることがあります。',
      '少し待ってから、もう一度お試しください。',
    ];
  }
  // 設定を案内する本文の末尾にだけ、機種・バージョンによる違いを補足する。
  const hasSettingsGuide = isIOS
    ? iosBrowser === 'ios-safari' || iosBrowser === 'ios-otherbrowser'
    : isAndroid
      ? androidBrowser === 'chrome' || androidBrowser === 'other'
      : kind === 'denied';
  if (window.isSecureContext && (kind === 'denied' || kind === 'inaccurate') && hasSettingsGuide) {
    body.push(note(settingsVariantNote));
  }
  if (guideRoute) {
    actions = [{ label: '閉じる', value: false }, { label: '画面で見る', value: 'guide', primary: kind === 'denied' }];
    if (kind === 'inaccurate') actions.push({ label: 'もう一度試す', value: true, primary: true });
  }
  // ガイドから戻るときは、同じ本文と kind を再利用する。
  while (true) {
    const result = await dialog({ title, body, actions, cls: 'dialog--scroll geofail' });
    if (result !== 'guide') return !!result;
    await showGeoGuide(guideRoute, { kind, isPWA });
  }
}

async function runCheckIn(view, status, btn) {
  unlock();
  if (!geo.supported()) {
    await geoFailDialog('unsupported');
    return;
  }
  const { androidBrowser } = getGeoDevice();
  const firstHint = !app.state.flags.spotHintShown;
  let permissionPrompt = false;
  if (!firstHint && androidBrowser === 'chrome') {
    try {
      permissionPrompt = (await navigator.permissions.query({ name: 'geolocation' })).state === 'prompt';
    } catch (_) { /* 未対応・照会失敗なら、これまでどおり取得へ進む。 */ }
  }
  if (firstHint || permissionPrompt) {
    const body = firstHint ? [
      '現地チェックインの判定に現在地を使用します。',
      '位置情報は保存・送信しません。判定した結果（訪問済み）だけを端末内に残します。',
    ] : [];
    if (androidBrowser === 'chrome') body.push(...geoPermissionHint());
    const ok = await dialog({
      title: firstHint ? '現在地の確認について' : '位置情報の確認が出ます',
      body,
      cls: 'dialog--scroll geofail',
      actions: [{ label: 'やめる', value: false }, { label: '探す', value: true, primary: true }],
    });
    if (!ok) return;
    if (firstHint) commit((s) => { s.flags.spotHintShown = true; });
  }

  btn.disabled = true;
  const orig = btn.textContent;
  try {
    await geo.acquire((msg) => { status.textContent = msg; btn.textContent = '探しています…'; });
  } catch (e) {
    btn.disabled = false; btn.textContent = orig;
    const kind = geo.errorKind(e);
    if (kind === 'busy') return;   // すでに探している最中
    status.textContent = '現在地は取得していません';
    sfx.error();
    const retry = await geoFailDialog(kind);
    if (retry && btn.isConnected) return runCheckIn(view, status, btn);
    return;
  }

  btn.disabled = false;
  btn.textContent = '近くのスポットを探す';

  if (!geo.accuracyOK()) {
    status.textContent = '現在地は取得していません';
    sfx.error();
    const retry = await geoFailDialog('inaccurate');
    if (!btn.isConnected) return;   // 案内を見ているあいだに別の画面へ移った
    if (retry) return runCheckIn(view, status, btn);
    return;
  }

  const me = geo.myPosition();
  if (mapApi && me) { mapApi.setMe(me.lat, me.lng); mapApi.setCenter(me.lat, me.lng, 14); }
  status.textContent = '現在地: たった今 確認';

  const res = geo.checkIn();
  if (res.saveFailed) return;   // 保存できなかった。チェックインの成功は知らせない
  if (res.out) {
    /* まだどのスポットの範囲にも入っていないとき。
       以前は「チェックイン範囲外です」の案内を出していたが、
       下の一覧が現在地から近い順に並び替わり、それぞれの距離も出るので、案内は出さない（v1.48.2）。 */
    if (redrawList) redrawList();   // 近い順に並べ直す
    showNearest(view, res.nearest);
    return;
  }

  sfx.checkin();
  trackEvent('checkin', { spots: res.checkins.length });   // 何か所チェックインできたかだけ（現在地は送らない）
  await showCheckinResult(res);
  renderMap(view, null);
  // チェックインで称号がそろったら、獲得演出へ
  maybeCelebrateTitles();
}

function showCheckinResult(res) {
  const body = [];
  for (const ci of res.checkins) {
    if (ci.town) { body.push(makeLine(`志賀町 初訪問 +${ci.coins}`)); continue; }
    if (ci.event) { body.push(makeLine(`${ci.name || 'イベント会場'} +${ci.coins}`)); continue; }
    const wrap = el('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', margin: '0 0 10px' } });
    const w = el('div', { style: { width: '58px', flex: 'none' } });
    w.append(cardFace(ci.card, { small: true }));
    wrap.append(w);
    const t = el('div');
    t.append(el('div', {
      style: { fontSize: '11px', letterSpacing: '.14em', color: ci.newCard ? '#b3402f' : '#4a7a4a', fontWeight: '800' },
      text: ci.newCard ? 'SPOT DISCOVERED' : 'VISITED!',
    }));
    t.append(el('div', { style: { fontSize: '14px', fontWeight: '700' }, text: ci.card.name }));
    t.append(el('div', { style: { fontSize: '12px', color: '#8d867c' }, text: ci.first ? '現地訪問' : '再訪' }));
    wrap.append(t);
    body.push(wrap);
  }
  body.push(el('div', {
    style: { textAlign: 'right', fontWeight: '800', color: '#b8862b', borderTop: '1px dashed #e2ceaa', paddingTop: '8px' },
    text: `+${res.coins} SHIKA COIN`,
  }));

  if (res.nearest.length) {
    body.push(el('div', { style: { fontSize: '12px', color: '#8d867c', marginTop: '10px' }, text: 'この近くの未訪問スポット' }));
    for (const n of res.nearest) {
      body.push(el('div', { style: { fontSize: '12.5px' }, text: `・${n.card.name}（${geo.formatDistance(n.distance)}）` }));
    }
  }

  return dialog({
    title: 'チェックインしました',
    body,
    actions: [{ label: '閉じる', value: null, primary: true }],
  });
}

function makeLine(text) {
  return el('div', { style: { fontSize: '13.5px', margin: '0 0 6px' }, text });
}

function showNearest(view, nearest) {
  if (!nearest.length) return;
  toast(`近い未訪問: ${nearest[0].card.name}（${geo.formatDistance(nearest[0].distance)}）`, 3200);
}
