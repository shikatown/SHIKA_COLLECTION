/* geo-guide.js — Android・iPhone の位置情報の案内。絵は自前の形と文字だけで作る。 */
import { el, clear, dialog } from './ui.js';

export const APPROX_HINT_M = 500;

export function getGeoDevice() {
  const ua = navigator.userAgent;
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = !isIOS && /Android/.test(ua);
  let iosBrowser = null;
  if (isIOS) {
    if (/Line\/|FBAN|FBAV|Instagram/.test(ua)) iosBrowser = 'ios-inapp';
    else if (/CriOS|FxiOS|EdgiOS/.test(ua)) iosBrowser = 'ios-otherbrowser';
    else iosBrowser = 'ios-safari';
  }
  let androidBrowser = null;
  if (isAndroid) {
    if (/; wv\)|Line\/|FBAN|FBAV|Instagram/.test(ua)) androidBrowser = 'webview';
    else if (/Chrome\//.test(ua) && !/SamsungBrowser|EdgA|OPR|Firefox|FxiOS|YaBrowser|UCBrowser|DuckDuckGo/.test(ua)) androidBrowser = 'chrome';
    else androidBrowser = 'other';
  }
  const isPWA = ['standalone', 'fullscreen', 'minimal-ui'].some((mode) =>
    window.matchMedia && window.matchMedia(`(display-mode: ${mode})`).matches) || navigator.standalone === true;
  return { isIOS, isAndroid, androidBrowser, iosBrowser, isPWA };
}

const text = (value, cls = '') => el('div', { class: cls, text: value });
const muted = (value) => text(value, 'geoguide__muted');

function target(node, label = 'ここ') {
  node.classList.add('geoguide__target');
  node.append(text(label, 'geoguide__tag'));
  return node;
}

function row(label, detail) {
  return el('div', { class: 'geoguide__row' }, [
    text(label), detail ? text(detail, 'geoguide__detail') : null,
  ]);
}

function picture() {
  return el('div', { class: 'geoguide__picture', attrs: { 'aria-hidden': 'true' } });
}

function searchButton() {
  return text('近くのスポットを探す', 'geoguide__search');
}

/** 位置の確認画面。初回案内と手順ガイドで同じ絵を使う。 */
export function permissionIllustration({ small = false } = {}) {
  const pic = picture();
  pic.classList.add('geoguide__permission');
  if (small) pic.classList.add('geoguide__picture--small');
  pic.append(el('div', { class: 'geoguide__request-head' }, [
    text('◎', 'geoguide__location'), text('デバイスの位置情報について、shikatown.github.io が使用許可を求めています', 'geoguide__request'),
  ]));
  const choice = (label, detail, selected) => el('div', { class: 'geoguide__choice' }, [
    el('span', { class: 'geoguide__map-shape' }), row(label, detail),
    text(selected ? '✓' : '○', 'geoguide__choice-mark'),
  ]);
  const choices = el('div', { class: 'geoguide__choices' }, [
    target(choice('正確な位置', '正確な現在地', true), '①'),
    el('div', { class: 'geoguide__muted' }, [choice('おおよその位置', '周辺エリア', false)]),
  ]);
  pic.append(choices,
    target(text('サイトへのアクセス時は許可', 'geoguide__allow'), '②'),
    text('今回のみ許可', 'geoguide__allow geoguide__muted'),
    text('許可しない', 'geoguide__allow geoguide__muted'));
  return pic;
}

export function geoPermissionHint() {
  return [
    el('p', { class: 'geoguide__important', text: '確認が出たら「正確な位置」を選んでから「サイトへのアクセス時は許可」を押してください。「おおよその位置」ではチェックインできません。' }),
    permissionIllustration({ small: true }),
  ];
}

function toolbar() {
  const pic = picture();
  const bar = el('div', { class: 'geoguide__toolbar' }, [
    el('span', { class: 'geoguide__house' }),
    text('shikatown.github.io', 'geoguide__address'), muted('＋'), text('1', 'geoguide__tab'),
    target(text('︙', 'geoguide__menu-dot')),
  ]);
  pic.append(bar);
  return pic;
}

function menu() {
  const pic = picture();
  for (const label of ['新しいタブ', '履歴', '閲覧履歴データを削除', 'サイトの設定', 'ダウンロード']) {
    const line = row(label);
    pic.append(label === 'サイトの設定' ? target(line) : el('div', { class: 'geoguide__muted' }, [line]));
  }
  return pic;
}

function sitePanel() {
  const pic = picture();
  pic.append(text('shikatown.github.io', 'geoguide__screen-title'),
    muted('この接続は保護されています'), row('Cookie とサイトデータ'),
    target(row('権限')), muted('最終アクセス日: 今日'));
  return pic;
}

function permissions({ pwa = false, reset = false, exact = false, denied = false } = {}) {
  const pic = picture();
  if (pwa) pic.classList.add('geoguide__picture--site');
  pic.append(text(pwa ? '← サイトの設定' : '← 権限', 'geoguide__screen-title'));
  if (pwa) pic.append(muted('ウェブサイト'), text('https://shikatown.github.io'), muted('権限'));
  const location = row('位置情報', exact ? '許可・正確' : '許可・おおよそ');
  const switchTarget = denied && !pwa && !reset && !exact;
  const toggle = el('span', { class: `geoguide__switch${switchTarget ? ' geoguide__switch--off' : ' geoguide__muted'}` });
  const line = el('div', { class: 'geoguide__location-row' }, [
    location, el('div', { class: 'geoguide__switch-cell' }, [switchTarget ? target(toggle) : toggle]),
  ]);
  if (exact) {
    location.classList.add('geoguide__success');
    location.append(text('✓', 'geoguide__check'));
  } else if (!reset && !switchTarget) target(location);
  pic.append(line);
  if (exact) { pic.append(searchButton()); return pic; }
  if (!pwa) pic.append(el('div', { class: 'geoguide__muted' }, [row('通知')]));
  pic.append(el('div', { class: 'geoguide__muted' }, [row('音声', '許可されています')]));
  if (pwa) {
    pic.append(el('div', { class: 'geoguide__avoid' }, [
      text('データを削除して権限をリセット'), text('✕ 押さない', 'geoguide__avoid-tag'),
    ]));
  } else {
    const resetLine = text('権限をリセット', 'geoguide__reset');
    pic.append(reset ? target(resetLine) : resetLine);
  }
  return pic;
}

function appIcon() {
  return el('div', { class: 'geoguide__app' }, [
    el('img', { attrs: { src: './assets/pwa/icon-192.png', alt: '' } }), text('しかコレ'),
  ]);
}

function homeScreen() {
  const pic = picture();
  const grid = el('div', { class: 'geoguide__home' });
  for (let i = 0; i < 9; i += 1) {
    grid.append(i === 4 ? target(appIcon()) : el('div', { class: 'geoguide__dummy-app' }));
  }
  pic.append(grid);
  return pic;
}

function appMenu() {
  const pic = picture();
  const gear = el('span', { class: 'geoguide__gear', html: '<svg viewBox="0 0 24 24"><path d="M9 3h6l1 4 4 1v8l-4 1-1 4H9l-1-4-4-1V8l4-1z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/></svg>' });
  pic.append(el('div', { class: 'geoguide__bubble' }, [
    text('しかコレ', 'geoguide__screen-title'),
    target(el('div', { class: 'geoguide__row geoguide__setting' }, [gear, text('サイトの設定')])),
  ]), appIcon());
  return pic;
}

function preciseChoice(denied) {
  const pic = picture();
  pic.append(text('← 位置情報', 'geoguide__screen-title'));
  if (denied) pic.append(el('div', { class: 'geoguide__setting' }, [text('位置情報'), el('span', { class: 'geoguide__switch geoguide__muted' })]));
  pic.append(el('div', { class: 'geoguide__bubble' }, [
    target(row('● 正確な位置')), el('div', { class: 'geoguide__muted' }, [row('○ おおよその位置')]),
  ]));
  return pic;
}

function searchPicture() {
  const pic = picture();
  pic.classList.add('geoguide__center');
  pic.append(target(searchButton()));
  return pic;
}

function recentApps() {
  const pic = picture();
  pic.append(text('↑', 'geoguide__swipe'), el('div', { class: 'geoguide__recent' }, [appIcon(), searchButton()]));
  return pic;
}

// iPhone の絵も既存の囲み・札を使い、対象外の行は薄くする。
function iosPicture() {
  const pic = picture();
  pic.classList.add('geoguide__picture--ios');
  return pic;
}

function iosRow(label, value = '') {
  return el('div', { class: 'geoguide__ios-row' }, [
    text(label), value ? text(value, 'geoguide__ios-value') : null,
  ]);
}

function iosMuted(node) {
  node.classList.add('geoguide__muted');
  return node;
}

function iosHome() {
  const pic = iosPicture();
  const grid = el('div', { class: 'geoguide__home' });
  for (let i = 0; i < 9; i += 1) {
    const icon = el('div', { class: 'geoguide__dummy-app' });
    if (i === 4) {
      // 自前の単純な歯車。Apple の画像・アイコンは使わない。
      icon.append(el('span', { class: 'geoguide__gear', html: '<svg viewBox="0 0 24 24"><path d="M9 3h6l1 4 4 1v8l-4 1-1 4H9l-1-4-4-1V8l4-1z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/></svg>' }));
      grid.append(target(el('div', { class: 'geoguide__app geoguide__ios-app' }, [icon, text('設定')])));
    } else grid.append(icon);
  }
  pic.append(grid);
  return pic;
}

function iosSettings() {
  const pic = iosPicture();
  pic.append(text('設定', 'geoguide__screen-title'),
    iosMuted(iosRow('一般', '›')), iosMuted(iosRow('サウンドと触覚', '›')),
    target(iosRow('プライバシーとセキュリティ', '›')), iosMuted(iosRow('バッテリー', '›')));
  return pic;
}

function iosPrivacy() {
  const pic = iosPicture();
  pic.append(text('＜ プライバシーとセキュリティ', 'geoguide__screen-title'),
    target(iosRow('位置情報サービス', 'オン ›')));
  for (let i = 0; i < 2; i += 1) pic.append(iosPlaceholder());
  return pic;
}

function iosPlaceholder() {
  return el('div', { class: 'geoguide__ios-row geoguide__muted' }, [
    el('span', { class: 'geoguide__ios-square' }), el('span', { class: 'geoguide__ios-line' }),
  ]);
}

function iosLocationList() {
  const pic = iosPicture();
  pic.append(text('＜ 位置情報サービス', 'geoguide__screen-title'), iosPlaceholder(),
    target(iosRow('Safariのウェブサイト', '共有時 ›')), iosPlaceholder());
  return pic;
}

function iosPrecise(denied) {
  const pic = iosPicture();
  const choices = el('div', { class: 'geoguide__ios-group' });
  choices.append(iosMuted(iosRow('しない', denied ? '✓' : '')));
  const allowed = el('div', {}, [
    iosRow('次回または共有時に確認', denied ? '' : '✓'), iosRow('このアプリの使用中'),
  ]);
  if (denied) choices.append(target(allowed, '①'));
  else {
    choices.append(allowed);
    choices.classList.add('geoguide__muted');
  }
  const precise = el('div', { class: 'geoguide__ios-row' }, [
    text('正確な位置情報'), el('span', { class: 'geoguide__switch geoguide__switch--off' }),
  ]);
  pic.append(text('＜ Safariのウェブサイト', 'geoguide__screen-title'),
    text('位置情報の利用を許可', 'geoguide__ios-caption'), choices,
    target(precise, denied ? '②' : 'ここ'));
  return pic;
}

function iosToolbar() {
  const pic = iosPicture();
  pic.classList.add('geoguide__ios-browser');
  const address = el('div', { class: 'geoguide__ios-address' }, [
    target(text('≡', 'geoguide__ios-menu')), text('shikatown.github.io'), muted('↻'),
  ]);
  pic.append(el('div', { class: 'geoguide__ios-toolbar' }, [
    text('＜', 'geoguide__ios-back geoguide__muted'), address,
    el('span', { class: 'geoguide__ios-tabs geoguide__muted' }),
  ]));
  return pic;
}

function iosSiteMenu() {
  const pic = iosPicture();
  const panel = el('div', { class: 'geoguide__ios-group geoguide__ios-menu-panel' });
  for (const label of ['プライバシーとセキュリティ ›', 'デスクトップ用ウェブサイトを表示', 'ツールバーを非表示', 'ウェブサイトの設定…', 'ウェブサイトの問題を報告']) {
    panel.append(label === 'ウェブサイトの設定…' ? target(iosRow(label)) : iosMuted(iosRow(label)));
  }
  pic.append(panel);
  return pic;
}

function iosSitePanel(done = false) {
  const pic = iosPicture();
  const check = text('✓', 'geoguide__ios-done');
  pic.append(el('div', { class: 'geoguide__ios-panel-head' }, [
    text('shikatown.github.ioの設定'), done ? target(check) : iosMuted(check),
  ]), text('shikatown.github.ioにアクセスを許可', 'geoguide__ios-caption'),
  iosMuted(iosRow('カメラ', '確認')), iosMuted(iosRow('マイク', '確認')),
  done ? iosMuted(iosRow('位置情報', '確認')) : target(iosRow('位置情報', '拒否')));
  return pic;
}

function guideRoute(route, kind, isPWA) {
  const denied = kind === 'denied';
  if (route === 'ios-precise') return {
    title: '正確な位置情報をオンにする（iPhone）',
    next: denied && !isPWA ? 'ios-site' : null, nextLabel: 'Safariのサイトの設定も確かめる', pages: [
      { description: '「設定」アプリを開きます', draw: iosHome },
      { description: '「プライバシーとセキュリティ」を押します', note: '一覧を下へ送ると見つかります。', draw: iosSettings },
      { description: denied ? '一番上の「位置情報サービス」を押し、オンにします' : '一番上の「位置情報サービス」を押します', draw: iosPrivacy },
      { description: '一覧の「Safariのウェブサイト」を押します', note: '一覧はアプリの名前の順です。下へ送ると見つかります。', draw: iosLocationList },
      { description: denied ? '「次回または共有時に確認」か「このアプリの使用中」を選び、「正確な位置情報」もオンにします' : '「正確な位置情報」をオンにします',
        note: denied ? null : '上の欄が「しない」のときは、「次回または共有時に確認」を選びます。', draw: () => iosPrecise(denied) },
      { description: 'しかコレに戻って「近くのスポットを探す」をもう一度押します', draw: searchPicture },
    ],
  };
  if (route === 'ios-site') return {
    title: 'サイトの位置情報を許可する（Safari）', pages: [
      { description: 'アドレスバーの左の「≡」を押します', note: '古いiOSでは「ぁあ」を押し、「Webサイトの設定」を選びます。', draw: iosToolbar },
      { description: 'メニューを下へ送り、「ウェブサイトの設定…」を押します', draw: iosSiteMenu },
      { description: '「位置情報」を押して、「確認」か「許可」にします', draw: () => iosSitePanel() },
      { description: '右上の「✓」を押して閉じ、「近くのスポットを探す」をもう一度押します', draw: () => iosSitePanel(true) },
    ],
  };
  if (route === 'web') return {
    title: '正確な位置に切り替える（Chrome）', next: 'web-reset', pages: [
      { description: '画面の右上の「︙」を押します', draw: toolbar },
      { description: '「サイトの設定」を押します', draw: menu },
      { description: '「権限」を押します', draw: sitePanel },
      { description: denied ? '「位置情報」のスイッチをオンにして、「許可・正確」にします' : '「位置情報」の文字のところを押して、「許可・正確」にします',
        note: denied ? '「許可・おおよそ」のときは、文字のところを押して「正確」に切り替えます。' : '右のスイッチではなく、文字のところを押します。', draw: () => permissions({ denied }) },
      { description: '「許可・正確」になったら、画面を閉じて「近くのスポットを探す」をもう一度押します', draw: () => permissions({ exact: true }) },
    ],
  };
  if (route === 'web-reset') return {
    title: '切り替わらないとき（Chrome）', pages: [
      { description: '画面の右上の「︙」→「サイトの設定」→「権限」を開きます', draw: toolbar },
      { description: '下の「権限をリセット」を押します', draw: () => permissions({ reset: true }) },
      { description: '画面を閉じて「近くのスポットを探す」をもう一度押します', draw: searchPicture },
      { description: '確認が出たら「正確な位置」を選び、「サイトへのアクセス時は許可」を押します', draw: permissionIllustration },
    ],
  };
  if (route === 'pwa') return {
    title: '正確な位置に切り替える（ホーム画面のアプリ）', next: 'pwa-reopen', pages: [
      { description: 'しかコレを閉じて、ホーム画面の「しかコレ」のアイコンを長く押します', draw: homeScreen },
      { description: '出てきた「サイトの設定」を押します', note: '機種によって見た目が少し違います。', draw: appMenu },
      { description: '「権限」の下の「位置情報」を押します', note: '右のスイッチではなく、文字のところを押します。', warn: '「データを削除して権限をリセット」は押さないでください。遊びの記録が消えてしまいます。', draw: () => permissions({ pwa: true }) },
      { description: denied ? '「位置情報」をオンにして、「正確な位置」を選びます' : '「正確な位置」を選びます', draw: () => preciseChoice(denied) },
      { description: 'しかコレを開き直して「近くのスポットを探す」をもう一度押します', draw: searchPicture },
    ],
  };
  if (route === 'pwa-reopen') return {
    title: '切り替わらないとき（ホーム画面のアプリ）', pages: [
      { description: 'しかコレを閉じ、最近使ったアプリの一覧からも上へはらって消します', draw: recentApps },
      { description: 'しかコレを開き直して「近くのスポットを探す」を押します', draw: searchPicture },
      { description: '確認が出たら「正確な位置」を選び、「サイトへのアクセス時は許可」を押します', draw: permissionIllustration },
    ],
  };
  return null;
}

/** 閉じるまで待つ。呼び出した案内は呼び出し元で同じ kind のまま再表示する。 */
export async function showGeoGuide(route, { kind = 'inaccurate', isPWA = false } = {}) {
  let guide = guideRoute(route, kind, isPWA);
  if (!guide) return;
  let index = 0;
  let renderedGuide = null;
  let pages = [];
  const heading = el('h3');
  const variant = el('p', { class: 'geoguide__variant', text: '※機種やバージョンによって、実際の画面と異なることがあります。' });
  const content = el('div', { class: 'geoguide__content', attrs: { 'aria-live': 'polite' } });
  const navigation = el('div', { class: 'geoguide__nav' });
  const count = el('span');
  const prev = el('button', { class: 'btn', text: '＜', attrs: { type: 'button', 'aria-label': '前の手順' }, on: { click: () => {
    if (index > 0) { index -= 1; render(); }
  } } });
  const next = el('button', { class: 'btn', text: '＞', attrs: { type: 'button', 'aria-label': '次の手順' }, on: { click: () => {
    if (index < guide.pages.length - 1) { index += 1; render(); }
  } } });
  navigation.append(prev, count, next);
  const alternate = el('button', { class: 'btn geoguide__alternate', text: '切り替わらないとき', attrs: { type: 'button' }, on: { click: () => {
    if (!guide.next) return;
    guide = guideRoute(guide.next, kind, isPWA);
    index = 0;
    render();
  } } });
  function render() {
    heading.textContent = guide.title;
    alternate.textContent = guide.nextLabel || '切り替わらないとき';
    if (renderedGuide !== guide) {
      clear(content);
      content.classList.toggle('geoguide__content--confirmation', !guide.next);
      // 非表示のページも高さの計算に参加させる。画面幅・高さが変わってもCSSでそろう。
      pages = guide.pages.map((page) => {
        const notes = el('div', { class: 'geoguide__notes' });
        if (page.note) notes.append(el('p', { class: 'geoguide__note', text: page.note }));
        if (page.warn) notes.append(el('p', { class: 'geofail__warn geoguide__note', text: page.warn }));
        return el('div', { class: 'geoguide__page', attrs: { 'aria-hidden': 'true' } }, [
          el('p', { class: 'geoguide__description', text: page.description }), page.draw(), notes,
        ]);
      });
      content.append(...pages);
      renderedGuide = guide;
    }
    pages.forEach((page, pageIndex) => {
      const active = pageIndex === index;
      page.classList.toggle('geoguide__page--active', active);
      page.setAttribute('aria-hidden', String(!active));
    });
    count.textContent = `${index + 1} / ${guide.pages.length}`;
    prev.disabled = index === 0;
    next.disabled = index === guide.pages.length - 1;
    alternate.hidden = !guide.next;
    alternate.disabled = index !== guide.pages.length - 1;
    alternate.style.visibility = alternate.disabled ? 'hidden' : 'visible';
    content.scrollTop = 0;
    const box = content.closest('.dialog');
    if (box) box.scrollTop = 0;
  }
  const iosClass = route.startsWith('ios-') ? ' geoguide--ios' : '';
  const closed = dialog({ cls: `dialog--scroll geoguide${iosClass}`, body: [heading, variant, content, navigation], actions: [{ label: '閉じる', value: null }] });
  content.closest('.dialog').querySelector('.dialog__acts').prepend(alternate);
  render();
  await closed;
}
