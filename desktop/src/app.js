'use strict'

// ================= API =================

const BASE = atob('aHR0cHM6Ly9tM3U4LmdpcmlnaXJpbG92ZS5jb20vYXBpLnBocC8=')
const IMG = atob('aHR0cHM6Ly9qcGcuZ2lyaWdpcmlsb3ZlLmNvbS8=')

const TYPES = [[2, '日番'], [21, '劇場版'], [3, '美番'], [20, '真人番劇'], [24, 'BD副音軌'], [26, '演唱會及其他']]
const ORDERS = [['pubdate', '最新'], ['hits', '總熱度'], ['hits_week', '本週熱門'], ['hits_month', '本月熱門'], ['hits_day', '今日熱門'], ['score', '評分']]
const WEEK = ['一', '二', '三', '四', '五', '六', '日']
const PAGE = 36

// 網站偶爾回 HTML 的 System Error、5xx 或連線中斷，通常馬上重試就好；每次重試前等這麼久
const RETRY_DELAYS = [600, 1500]
// 短時間內同樣的請求直接用上次的回應（回首頁、來回切換作品頁、相關作品不用重抓）
const API_TTL = 3 * 60 * 1000
const API_CACHE_MAX = 200
const apiCache = new Map() // 網址 → { at, p: Promise<info> }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 回傳 code === 1 的 info；暫時性錯誤自動重試，code !== 1（伺服器明確回的錯誤）不重試 */
async function fetchInfo(url) {
  for (let attempt = 0; ; attempt++) {
    let err
    try {
      let res
      try {
        res = await fetch(url, { headers: { Accept: 'application/json' } })
      } catch {
        throw Object.assign(new Error('網路錯誤，請檢查連線'), { retry: navigator.onLine !== false })
      }
      if (!res.ok) throw Object.assign(new Error(`伺服器錯誤（HTTP ${res.status}）`), { retry: res.status >= 500 || res.status === 429 })
      let json
      try { json = JSON.parse(await res.text()) } catch { throw Object.assign(new Error('伺服器回應格式錯誤'), { retry: true }) }
      if (json.code !== 1) throw new Error(json.msg || '載入失敗')
      return json.info
    } catch (e) {
      err = e
    }
    if (!err.retry || attempt >= RETRY_DELAYS.length) throw err
    await sleep(RETRY_DELAYS[attempt])
  }
}

/** opts.fresh：不用快取，一定重新向伺服器要（例如檢查追番有沒有新集）；結果一樣會放進快取 */
async function api(path, params = {}, opts = {}) {
  const url = new URL(BASE + path)
  for (const [k, v] of Object.entries(params)) if (v !== '' && v != null) url.searchParams.set(k, v)
  const key = url.href
  const hit = apiCache.get(key)
  let p
  if (!opts.fresh && hit && Date.now() - hit.at < API_TTL) {
    p = hit.p
  } else {
    p = fetchInfo(url)
    const entry = { at: Date.now(), p }
    apiCache.delete(key)
    apiCache.set(key, entry)
    if (apiCache.size > API_CACHE_MAX) apiCache.delete(apiCache.keys().next().value)
    // 失敗的不留著，下次重新要
    p.catch(() => { if (apiCache.get(key) === entry) apiCache.delete(key) })
  }
  // 每次給一份複本：呼叫端改了也不會影響快取裡的
  return structuredClone(await p)
}

function img(p) {
  if (!p) return ''
  if (p.startsWith('http')) return p
  if (p.startsWith('//')) return 'https:' + p
  return IMG + p.replace(/^\/+/, '')
}

// 有些欄位會是數字（例如時間表的 vod_time），一律轉成字串
// 網站有些文字是 HTML 跳脫過的（例如標題裡的 &amp;），還原成一般字元
const unescapeHtml = (s) => (s.includes('&') ? s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&amp;/g, '&') : s)
const str = (v) => unescapeHtml((v == null ? '' : String(v)).trim())
const anime = (o) => ({
  id: o.vod_id,
  name: str(o.vod_name),
  cover: img(str(o.vod_pic)),
  remarks: str(o.vod_remarks) || (typeof o.vod_time === 'string' ? str(o.vod_time) : ''),
  year: str(o.vod_year),
  score: str(o.vod_score),
  // 季度月份（一月／四月／七月／十月），相關作品排序用
  month: str(o.vod_area),
})

// 繁體 → 簡體（逐字，對照表在 t2s.js）。網站資料都是簡體，搜尋時先轉換，打繁體也找得到
let t2sMap = null
function toSimplified(s) {
  if (!s) return s
  if (!t2sMap) {
    t2sMap = new Map()
    const a = [...(window.T2S_PAIRS || '')]
    for (let i = 0; i + 1 < a.length; i += 2) t2sMap.set(a[i], a[i + 1])
  }
  return [...s].map((c) => t2sMap.get(c) || c).join('')
}

async function list(q, offset, limit = PAGE) {
  const info = await api('Vod/get_list', {
    type_id: q.typeId, offset, limit, orderby: q.orderby || 'pubdate',
    vod_name: toSimplified(q.name), vod_class: q.cls, vod_year: q.year, vod_area: q.month, vod_version: q.version,
  })
  return { items: (info.rows || []).map(anime), total: info.total || 0 }
}

function parseSources(from, urls) {
  const names = (from || '').split('$$$')
  return (urls || '').split('$$$').map((group, i) => {
    const eps = group.split('#').map((part) => {
      const idx = part.indexOf('$')
      const name = idx >= 0 ? part.slice(0, idx).trim() : ''
      const url = (idx >= 0 ? part.slice(idx + 1) : part).trim()
      return url.startsWith('http') ? { name: name || '播放', url } : null
    }).filter(Boolean)
    const code = (names[i] || '').toLowerCase()
    const label = code === 'cht' ? '繁體中文' : code === 'chs' ? '簡體中文' : code || `線路 ${i + 1}`
    return eps.length ? { name: label, episodes: eps } : null
  }).filter(Boolean)
}

const stripHtml = (s) => (s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim()

// 快取在 api()（3 分鐘）：以前這裡永久快取，程式開著幾天，作品頁的集數、時間表的停更判斷都不會更新
async function detail(id, opts = {}) {
  const o = await api('Vod/get_detail', { vod_id: id }, opts)
  const d = {
    anime: anime(o),
    sub: str(o.vod_sub),
    blurb: stripHtml(o.vod_content) || o.vod_blurb || '',
    classes: (o.vod_class || '').split(/[,，/]/).map((s) => s.trim()).filter(Boolean),
    area: o.vod_area || '', lang: o.vod_lang || '', version: o.vod_version || '',
    director: str(o.vod_director), actors: str(o.vod_actor), weekday: str(o.vod_weekday),
    sources: parseSources(o.vod_play_from, o.vod_play_url),
    // 最後更新、上架時間（毫秒），用來判斷本週有沒有停更
    updatedAt: (Number(o.vod_time) || 0) * 1000,
    addedAt: (Number(o.vod_time_add) || 0) * 1000,
    // 2 日番、21 劇場版…；相關作品分類用
    typeId: Number(o.type_id) || 0,
    // 網站維護的同系列作品 id（含自己），可能有已下架的
    relIds: String(o.vod_rel_vod || '').split(',').map(Number).filter((n) => n > 0),
  }
  return d
}

// ================= 彈幕 =================
// 兩個來源合併：站內使用者彈幕 + 外部彙整彈幕 XML（各彈幕站匯總，B 站格式）。
// 時間都是對應同一個影片檔的秒數。

const hexColor = (v) => {
  if (typeof v === 'string') {
    const t = v.trim()
    if (/^#[0-9a-f]{6}$/i.test(t)) return t.toLowerCase()
    if (/^[0-9a-f]{6}$/i.test(t)) return '#' + t.toLowerCase()
    if (t && Number.isFinite(Number(t))) return hexColor(Number(t))
  }
  if (typeof v === 'number' && Number.isFinite(v)) return '#' + Math.max(0, Math.min(0xffffff, Math.trunc(v))).toString(16).padStart(6, '0')
  return '#ffffff'
}

async function postForm(path, playUrl) {
  const fd = new FormData()
  fd.append('play_url', playUrl)
  const res = await fetch(BASE + path, { method: 'POST', body: fd, headers: { Accept: 'application/json' } })
  const json = await res.json()
  return json.code === 1 ? json.info : null
}

async function danmakuInternal(playUrl) {
  const arr = await postForm('Scrolling/getScrolling', playUrl).catch(() => null)
  return (Array.isArray(arr) ? arr : []).map((o) => {
    let j = o.scroll_json
    if (typeof j === 'string') { try { j = JSON.parse(j) } catch { j = null } }
    if (!j) return null
    const time = Number(j.time)
    const text = String(j.content ?? j.text ?? '').trim()
    if (!Number.isFinite(time) || time < 0 || !text) return null
    const mode = Number(j.mode)
    return { time, text, color: hexColor(j.style?.color ?? j.color), type: mode === 2 ? 'top' : mode === 3 ? 'bottom' : 'scroll' }
  }).filter(Boolean)
}

/** 自家 CDN 的 …/01/playlist.m3u8 → …/01.xml（和網站播放器同樣的規則） */
function fallbackXml(playUrl) {
  try {
    const u = new URL(playUrl)
    const site = new URL(BASE).hostname.split('.').slice(1).join('.')
    if (u.protocol !== 'https:' || !u.hostname.endsWith('.' + site) || !u.pathname.startsWith('/zijian/') || !u.pathname.endsWith('/playlist.m3u8')) return null
    return `https://${u.hostname}${u.pathname.replace(/\/playlist\.m3u8$/, '.xml')}`
  } catch {
    return null
  }
}

async function danmakuExternal(playUrl) {
  try {
    const info = await postForm('Scrolling/getVodOutScrolling', playUrl).catch(() => null)
    const url = (typeof info === 'string' && info.trim().startsWith('http') ? info.trim() : null) || fallbackXml(playUrl)
    if (!url) return []
    const res = await fetch(url)
    if (!res.ok) return []
    const doc = new DOMParser().parseFromString(await res.text(), 'text/xml')
    return [...doc.getElementsByTagName('d')].map((d) => {
      const p = (d.getAttribute('p') || '').split(',')
      const time = Number(p[0])
      const text = (d.textContent || '').trim()
      if (!Number.isFinite(time) || time < 0 || !text) return null
      const mode = Number(p[1])
      return { time, text, color: hexColor(Number(p[3])), type: mode === 5 ? 'top' : mode === 4 ? 'bottom' : 'scroll' }
    }).filter(Boolean)
  } catch {
    return []
  }
}

async function loadDanmaku(playUrl) {
  const [a, b] = await Promise.all([danmakuInternal(playUrl), danmakuExternal(playUrl)])
  return [...a, ...b].sort((x, y) => x.time - y.time)
}

const SCROLL_SEC = 8
const FIXED_SEC = 4
const SPRITES_PER_FRAME = 12

/**
 * 彈幕層。每則彈幕的位置都由「影片目前時間 − 彈幕時間」算出來，不用自己的計時器，
 * 所以暫停會停住、拖動會跳到對的位置、倍速時跟著變快，永遠和影片時間軸對齊。
 */
function danmakuLayer(canvas, video) {
  const ctx = canvas.getContext('2d')
  const st = {
    items: [], on: store.get('dm_on', true), size: store.get('dm_size', 1), alpha: store.get('dm_alpha', 0.85),
    area: store.get('dm_area', 0.5), offset: 0,
  }
  let active = [], lanes = {}, next = 0, lastPos = NaN, raf = 0, W = 0, H = 0, dpr = 1

  const reset = () => { active = []; lanes = { scroll: [], top: [], bottom: [] }; lastPos = NaN }

  // 平滑時鐘：video.currentTime 是一格一格跳的（不是每一幀都更新），直接拿來算位置彈幕會一頓一頓。
  // 播放中用系統時間往前推算，再慢慢修正到影片時間；差太多（拖動、卡住緩衝）就直接對齊。
  let clock = { media: 0, at: 0 }
  function mediaTime(t) {
    const vt = video.currentTime
    const stalled = video.paused || video.seeking || (video.readyState !== undefined && video.readyState < 3)
    if (stalled || !clock.at) { clock = { media: vt, at: t }; return vt }
    const predicted = clock.media + ((t - clock.at) / 1000) * (video.playbackRate || 1)
    if (Math.abs(predicted - vt) > 0.25) { clock = { media: vt, at: t }; return vt }
    clock = { media: predicted + (vt - predicted) * 0.05, at: t }
    return clock.media
  }

  // 每則彈幕出現時先畫好一張小圖（描邊＋填色只畫一次），之後每一幀只貼圖。
  // 以前每一幀都重畫全部文字的描邊，彈幕一多就超過一幀的時間（實測最密集時平均 23 ms、最慢 138 ms）
  function sprite(d, w, fs) {
    const pad = Math.ceil(Math.max(1.5, fs / 12)) + 1
    const cw = Math.ceil(w) + pad * 2, ch = Math.ceil(fs * 1.25) + pad * 2
    // 用 OffscreenCanvas 畫完轉成 ImageBitmap：不可變、可以留在 GPU 上，
    // 貼圖時不用每幀重新上傳（一般的小 canvas 放在 CPU，每次貼都要上傳一次，反而更慢）
    const c = new OffscreenCanvas(Math.ceil(cw * dpr), Math.ceil(ch * dpr))
    const g = c.getContext('2d')
    g.scale(dpr, dpr)
    g.font = ctx.font
    g.textBaseline = 'alphabetic'
    g.lineJoin = 'round'
    g.lineWidth = Math.max(1.5, fs / 12)
    g.strokeStyle = 'rgba(0,0,0,0.8)'
    g.fillStyle = d.color
    const baseY = pad + fs
    g.strokeText(d.text, pad, baseY)
    g.fillText(d.text, pad, baseY)
    return { img: c.transferToImageBitmap(), cw, ch, pad, baseY }
  }
  const lowerBound = (t) => {
    let lo = 0, hi = st.items.length
    while (lo < hi) { const m = (lo + hi) >> 1; st.items[m].time < t ? (lo = m + 1) : (hi = m) }
    return lo
  }
  const fontSize = () => Math.max(14, H / 22) * st.size
  const lineH = () => fontSize() * 1.25
  const speed = (w) => (W + w) / SCROLL_SEC

  function spawn(d) {
    const w = ctx.measureText(d.text).width
    const line = lineH()
    const add = (lane, list) => {
      const a = { d, w, lane, s: null } // 小圖在畫的時候才產生（每幀有上限）
      list[lane] = a
      active.push(a)
    }
    if (d.type === 'scroll') {
      const count = Math.max(1, Math.floor((H * st.area) / line))
      for (let i = 0; i < count; i++) {
        const last = lanes.scroll[i]
        // 同軌道上一則的尾巴已經離開右邊，而且新的在上一則離開畫面前追不上它
        const ok = !last || (
          W - (d.time - last.d.time) * speed(last.w) + last.w + 16 <= W &&
          W - (last.d.time + SCROLL_SEC - d.time) * speed(w) >= 0
        )
        if (ok) { add(i, lanes.scroll); return }
      }
    } else {
      const list = lanes[d.type]
      const count = Math.max(1, Math.floor((H * 0.3) / line))
      for (let i = 0; i < count; i++) {
        const last = list[i]
        if (!last || d.time - last.d.time >= FIXED_SEC) { add(i, list); return }
      }
    }
    // 軌道都滿了就不顯示，避免疊在一起
  }

  function frame(t) {
    raf = requestAnimationFrame(frame)
    const ratio = window.devicePixelRatio || 1
    const cw = canvas.clientWidth, ch = canvas.clientHeight
    if (cw !== W || ch !== H || ratio !== dpr) {
      W = cw; H = ch; dpr = ratio
      canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr)
      reset()
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, W, H)
    if (!st.on || !st.items.length || !W) return

    const pos = mediaTime(t ?? performance.now()) - st.offset
    // 往回拖或往前跳超過 1 秒：重新排，「現在應該在畫面上」的彈幕也補上
    if (Number.isNaN(lastPos) || pos < lastPos - 0.05 || pos - lastPos > 1) {
      reset()
      next = lowerBound(pos - SCROLL_SEC)
    }
    lastPos = pos

    const fs = fontSize(), line = lineH()
    ctx.font = `bold ${fs}px "Microsoft JhengHei", "PingFang TC", sans-serif`
    ctx.globalAlpha = st.alpha

    while (next < st.items.length && st.items[next].time <= pos) {
      const d = st.items[next++]
      const age = pos - d.time
      if (age < (d.type === 'scroll' ? SCROLL_SEC : FIXED_SEC)) spawn(d)
    }

    // 原地移除過期的，不每幀建新陣列
    // 每幀最多新畫 12 張小圖：開始播放、拖動進度時畫面上一下子要補幾十則，分散到後面幾幀才不會卡一下
    let budget = SPRITES_PER_FRAME
    let k = 0
    for (let i = 0; i < active.length; i++) {
      const a = active[i]
      const age = pos - a.d.time
      let x, y
      if (a.d.type === 'scroll') {
        if (age > SCROLL_SEC) continue
        x = W - age * speed(a.w); y = line * (a.lane + 1) - line * 0.22
      } else {
        if (age > FIXED_SEC) continue
        x = (W - a.w) / 2
        y = a.d.type === 'top' ? line * (a.lane + 1) - line * 0.22 : H - line * a.lane - line * 0.35
      }
      active[k++] = a
      if (!a.s) {
        if (budget <= 0) continue
        budget--
        a.s = sprite(a.d, a.w, fs)
      }
      // 對齊到實際像素，貼圖不用重新取樣、文字也比較銳利
      const s = a.s
      const dx = Math.round((x - s.pad) * dpr) / dpr
      const dy = Math.round((y - s.baseY) * dpr) / dpr
      ctx.drawImage(s.img, dx, dy, s.cw, s.ch)
    }
    active.length = k
    ctx.globalAlpha = 1
  }

  reset()
  raf = requestAnimationFrame(frame)
  return {
    st,
    set(items) { st.items = items; reset() },
    update(k, v) { st[k] = v; if (k !== 'offset') store.set('dm_' + k, v); reset() },
    destroy() { cancelAnimationFrame(raf) },
  }
}

// ================= 本機儲存（收藏、紀錄、進度） =================

/**
 * 字串對字串的儲存區，用法和 localStorage 一樣。
 * 桌面版存在程式資料夾的 data/aniplay-data.json（主程序負責寫檔），
 * 不再用 localStorage：它在重開程式後會掉資料，更新完紀錄就不見了。
 * 用瀏覽器開（devserver）時沒有 appData，才退回 localStorage。
 */
const kv = (() => {
  const native = window.appData
  if (!native) {
    return {
      getItem: (k) => localStorage.getItem(k),
      setItem: (k, v) => { try { localStorage.setItem(k, String(v)) } catch {} cloud.changed(k) },
      removeItem: (k) => { localStorage.removeItem(k); cloud.changed(k) },
      keys: () => Object.keys(localStorage),
      replace() {},
    }
  }
  const { found, data: loaded } = native.load()
  const data = Object.assign(Object.create(null), loaded)
  // 第一次用新版：把舊版存在 localStorage 的資料搬過來
  if (!found) {
    try {
      for (const k of Object.keys(localStorage)) data[k] = localStorage.getItem(k)
    } catch {}
    native.saveNow({ ...data })
  }
  let timer = 0
  const save = () => {
    clearTimeout(timer)
    timer = setTimeout(() => native.save({ ...data }), 500)
  }
  // pagehide 在所有 beforeunload（例如播放頁存進度）之後才觸發，最後一次寫入不會漏掉
  window.addEventListener('pagehide', () => { clearTimeout(timer); native.saveNow({ ...data }) })
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem(k, v) { data[k] = String(v); save(); cloud.changed(k) },
    removeItem(k) { if (k in data) { delete data[k]; save(); cloud.changed(k) } },
    keys: () => Object.keys(data),
    /** 還原備份後換成新資料（主程序已經寫好檔案） */
    replace(map) {
      clearTimeout(timer)
      for (const k of Object.keys(data)) delete data[k]
      Object.assign(data, map)
    },
  }
})()

const store = {
  get(k, def) {
    try { return JSON.parse(kv.getItem(k)) ?? def } catch { return def }
  },
  set(k, v) {
    kv.setItem(k, JSON.stringify(v))
  },
  favorites() { return this.get('favorites', []) },
  isFav(id) { return this.favorites().some((a) => a.id === id) },
  toggleFav(a) {
    let f = this.favorites()
    if (f.some((x) => x.id === a.id)) f = f.filter((x) => x.id !== a.id)
    else f.unshift(a)
    this.set('favorites', f)
  },
  // 待看清單：想看但還沒開始看的作品，新加的在前面
  later() { return this.get('watch_later', []) },
  isLater(id) { return this.later().some((a) => a.id === id) },
  toggleLater(a) {
    let l = this.later()
    if (l.some((x) => x.id === a.id)) l = l.filter((x) => x.id !== a.id)
    else l.unshift(a)
    this.set('watch_later', l)
  },
  history() { return this.get('history', []) },
  last(id) { return this.history().find((h) => h.anime.id === id) },
  addHistory(item) {
    const h = this.history().filter((x) => x.anime.id !== item.anime.id)
    h.unshift(item)
    this.set('history', h.slice(0, 300))
  },
  /** 看完最後一集時標記 finished，不再出現在「繼續觀看」；重新播放任何一集（addHistory）就會變回未看完 */
  setFinished(id, finished) {
    const h = this.history()
    const x = h.find((x) => x.anime.id === id)
    if (!x || !!x.finished === finished) return
    x.finished = finished
    this.set('history', h)
  },
  /** 從「繼續觀看」移除（觀看紀錄保留）；重新播放任何一集（addHistory）就會回來 */
  setDismissed(id) {
    const h = this.history()
    const x = h.find((x) => x.anime.id === id)
    if (!x || x.dismissed) return
    x.dismissed = true
    this.set('history', h)
  },
  // ---------- 追番：看完的連載後來出了新集 ----------
  // kv 'new_eps'：{ [作品 id]: { s: 線路, n: 那條線路目前的集數, last: 最新一集名稱 } }。只存本機、不同步（每台各自檢查）
  latest() { return this.get('new_eps', {}) },
  /** 看完的作品後來又出了幾集（沒看完、移除了、換了線路都算 0） */
  newEpisodes(x, latest = this.latest()) {
    if (!x.finished || x.dismissed) return 0
    const l = latest[x.anime.id]
    if (!l || l.s !== x.source) return 0
    return Math.max(0, l.n - (x.episode + 1))
  },
  /** 首頁「繼續觀看」：看完的連載出了新集排最前面，接著是還沒看完的 */
  continueList() {
    const h = this.history(), latest = this.latest()
    return [...h.filter((x) => this.newEpisodes(x, latest) > 0), ...h.filter((x) => !x.finished && !x.dismissed)]
  },
  /** 用最新的作品資料更新集數（追番檢查、打開作品頁時）；回傳有沒有變 */
  noteEpisodes(d) {
    const id = Number(d.anime.id)
    const hist = this.history()
    const x = hist.find((h) => Number(h.anime.id) === id)
    const eps = x && d.sources[x.source]?.episodes
    const value = eps && eps.length > x.episode + 1 ? { s: x.source, n: eps.length, last: eps[eps.length - 1].name } : null
    const latest = this.latest()
    if (JSON.stringify(latest[id] ?? null) === JSON.stringify(value)) return false
    if (value) latest[id] = value
    else delete latest[id]
    // 被擠出觀看紀錄的作品順便清掉
    const ids = new Set(hist.map((h) => String(h.anime.id)))
    for (const k of Object.keys(latest)) if (!ids.has(k)) delete latest[k]
    this.set('new_eps', latest)
    return true
  },
  /** 一次加很多部到收藏（從待看、觀看紀錄的批量管理），已經收藏的略過；回傳實際加了幾部 */
  addFavMany(list) {
    const f = this.favorites()
    const have = new Set(f.map((a) => Number(a.id)))
    const add = []
    for (const a of list) {
      if (have.has(Number(a.id))) continue
      have.add(Number(a.id))
      add.push({ ...a })
    }
    if (add.length) this.set('favorites', [...add, ...f])
    return add.length
  },
  /** 批量移除：kind＝favorites / later / history；觀看紀錄連播放進度一起刪 */
  removeMany(kind, ids) {
    const drop = new Set([...ids].map(Number))
    if (kind === 'favorites') this.set('favorites', this.favorites().filter((a) => !drop.has(Number(a.id))))
    else if (kind === 'later') this.set('watch_later', this.later().filter((a) => !drop.has(Number(a.id))))
    else if (kind === 'history') {
      this.set('history', this.history().filter((h) => !drop.has(Number(h.anime.id))))
      kv.keys().filter((k) => k.startsWith('pos_') && drop.has(Number(k.split('_')[1]))).forEach((k) => kv.removeItem(k))
    }
  },
  clearHistory() {
    this.set('history', [])
    kv.keys().filter((k) => k.startsWith('pos_')).forEach((k) => kv.removeItem(k))
  },
  // 播放進度存成「秒數/片長」，例如 "754/1420"（舊版只有秒數，一樣讀得到）
  pos(id, s, e) { return this.posInfo(id, s, e).sec },
  posInfo(id, s, e) {
    const [sec, dur] = String(kv.getItem(`pos_${id}_${s}_${e}`) || '').split('/').map(Number)
    return { sec: sec || 0, dur: dur || 0 }
  },
  savePos(id, s, e, sec, dur = 0) {
    const k = `pos_${id}_${s}_${e}`
    const v = dur > 0 ? `${Math.floor(sec)}/${Math.floor(dur)}` : String(Math.floor(sec))
    sec > 0 ? kv.setItem(k, v) : kv.removeItem(k)
  },
  words() { return this.get('search_words', []) },
  addWord(w) { this.set('search_words', [w, ...this.words().filter((x) => x !== w)].slice(0, 20)) },
  /** 觀看紀錄最多 300 部，被擠出紀錄的作品，播放進度也一起刪掉，不要越積越多 */
  prunePositions() {
    const ids = new Set(this.history().map((h) => String(h.anime.id)))
    try {
      kv.keys()
        .filter((k) => k.startsWith('pos_') && !ids.has(k.split('_')[1]))
        .forEach((k) => kv.removeItem(k))
    } catch {}
  },
}
store.prunePositions()

// ================= 畫面工具 =================

const view = document.getElementById('view')
// 捲動的是外層 main（裡面有返回列和 view）
const scroller = document.getElementById('scroller')
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild }
const loading = () => '<div class="center"><div class="spinner"></div></div>'

// 線條風格 SVG 圖示（stroke／fill 跟著文字顏色），取代 emoji：emoji 每台電腦字型不同，大小、顏色都不一致
const ICONS = {
  play: '<path d="M7 4.5v15a1 1 0 0 0 1.5.9l12-7.5a1 1 0 0 0 0-1.8l-12-7.5A1 1 0 0 0 7 4.5z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1.2" fill="currentColor" stroke="none"/><rect x="14" y="4" width="4" height="16" rx="1.2" fill="currentColor" stroke="none"/>',
  prev: '<path d="M18 5.5v13a1 1 0 0 1-1.6.8L8 13a1.2 1.2 0 0 1 0-2l8.4-6.3a1 1 0 0 1 1.6.8z" fill="currentColor" stroke="none"/><path d="M5 5v14"/>',
  next: '<path d="M6 5.5v13a1 1 0 0 0 1.6.8L16 13a1.2 1.2 0 0 0 0-2L7.6 4.7A1 1 0 0 0 6 5.5z" fill="currentColor" stroke="none"/><path d="M19 5v14"/>',
  volume: '<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>',
  mute: '<path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/><path d="m22 9-6 6M16 9l6 6"/>',
  expand: '<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M16 21h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>',
  shrink: '<path d="M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M16 21v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21.2l7.8-7.7 1-1.1a5.5 5.5 0 0 0 0-7.8z"/>',
  heartFill: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21.2l7.8-7.7 1-1.1a5.5 5.5 0 0 0 0-7.8z" fill="currentColor"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
}
const icon = (name) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`

function errorBox(msg, retry) {
  const el = h(`<div class="center"><div>${esc(msg)}</div><button>重試</button></div>`)
  el.querySelector('button').onclick = retry
  return el
}

/**
 * 作品卡片。opts：
 * - href：點了去哪（預設作品頁）
 * - progress：0～1，封面底部顯示觀看進度條
 * - status：{ cls, text }，封面左上角的狀態標籤（本週停更等）
 */
function card(a, sub, opts = {}) {
  const score = a.score && a.score !== '0.0' ? `<span class="score">${esc(a.score)}</span>` : ''
  const badge = a.remarks ? `<div class="badge">${esc(a.remarks)}</div>` : ''
  const progress = opts.progress > 0 ? `<div class="progress"><i style="width:${Math.min(100, opts.progress * 100).toFixed(1)}%"></i></div>` : ''
  const status = opts.status ? `<span class="status ${opts.status.cls}">${esc(opts.status.text)}</span>` : ''
  const el = h(`<div class="card${opts.status?.cls === 'st-paused' ? ' paused' : ''}${opts.status?.cls === 'st-new' ? ' has-new' : ''}">
    <div class="cover"><img loading="lazy" src="${esc(a.cover)}" alt="">${badge}${progress}${status}${score}</div>
    <div class="name">${esc(a.name)}</div>
    ${sub ? `<div class="sub">${esc(sub)}</div>` : ''}
  </div>`)
  el.onclick = () => go(opts.href || `#/detail/${a.id}`)
  if (opts.onRemove) {
    const x = h(`<button class="remove" title="從繼續觀看移除" aria-label="從繼續觀看移除">${icon('close')}</button>`)
    x.onclick = (ev) => { ev.stopPropagation(); opts.onRemove() }
    el.querySelector('.cover').appendChild(x)
  }
  return el
}

/** 觀看紀錄的一筆 → 「第 03 集 12:34 / 23:40」和進度（0～1） */
function watchInfo(x) {
  const p = store.posInfo(x.anime.id, x.source, x.episode)
  const n = store.newEpisodes(x)
  if (n > 0) return { text: `已看完・有 ${n} 集新的`, progress: 0 }
  if (x.finished) return { text: '已看完', progress: 0 }
  let text = `第 ${x.episodeName} 集`
  if (p.sec > 0) text += ` ${fmt(p.sec)}${p.dur ? ` / ${fmt(p.dur)}` : ''}`
  return { text, progress: p.sec > 0 && p.dur > 0 ? p.sec / p.dur : 0 }
}

function chips(label, options, selected, onSelect) {
  const el = h(`<div class="chips">${label ? `<span class="label">${esc(label)}</span>` : ''}</div>`)
  for (const [v, text] of options) {
    const b = h(`<button>${esc(text)}</button>`)
    if (String(v) === String(selected)) b.classList.add('on')
    b.onclick = () => onSelect(v)
    el.appendChild(b)
  }
  return el
}

/** 分頁載入的網格，捲到底自動載下一頁 */
function feed(container, q) {
  const grid = h('<div class="grid"></div>')
  const foot = h('<div></div>')
  container.append(grid, foot)
  let offset = 0, done = false, busy = false
  const token = (route.token = {})
  async function more() {
    if (busy || done || route.token !== token) return
    busy = true
    foot.innerHTML = loading()
    try {
      const p = await list(q, offset)
      if (route.token !== token) return
      p.items.forEach((a) => grid.appendChild(card(a)))
      offset += p.items.length
      done = p.items.length < PAGE || offset >= p.total
      foot.innerHTML = offset === 0 ? '<div class="center">這裡什麼都沒有</div>' : done ? '<div class="center muted">沒有更多了</div>' : ''
      if (!done && scroller.scrollHeight <= scroller.clientHeight + 300) more()
    } catch (e) {
      foot.replaceChildren(errorBox(e.message, () => { busy = false; more() }))
    } finally {
      busy = false
    }
  }
  route.onScroll = () => { if (scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - 600) more() }
  more()
}

// ================= 路由 =================

const route = { token: null, onScroll: null, cleanup: null }
scroller.addEventListener('scroll', () => route.onScroll && route.onScroll())

function go(hash) { location.hash = hash }

// ---------- 返回 ----------
// 自己記走過的頁面：hash 路由的 history.back() 本身可以用，但要知道「有沒有上一頁」才能決定顯示返回列
const navStack = []
let replacing = false

/** 換掉目前這一頁、不留在返回紀錄裡（例如播放器裡換集） */
function goReplace(hash) {
  replacing = true
  location.replace(hash)
}

function trackNav() {
  const cur = location.hash || '#/home'
  if (replacing) {
    replacing = false
    if (navStack.length) navStack[navStack.length - 1] = cur
    else navStack.push(cur)
  } else if (navStack.length >= 2 && navStack[navStack.length - 2] === cur) {
    navStack.pop() // 按了返回（或瀏覽器的上一頁）
  } else if (navStack[navStack.length - 1] !== cur) {
    navStack.push(cur)
  }
}

const canGoBack = () => navStack.length > 1

/** 返回上一頁；沒有上一頁就去 fallback */
function goBack(fallback = '#/home') {
  if (canGoBack()) history.back()
  else if (location.hash !== fallback) goReplace(fallback)
}

const backbar = document.getElementById('backbar')
backbar.querySelector('.back-btn').onclick = () => goBack()

// 滑鼠側鍵（上一頁／下一頁）、Alt+←、Backspace
window.addEventListener('mouseup', (e) => {
  if (e.button === 3) { e.preventDefault(); goBack() }
  else if (e.button === 4) { e.preventDefault(); history.forward() }
})
window.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== 'range'
  if ((e.altKey && e.key === 'ArrowLeft') || (e.key === 'Backspace' && !typing)) {
    if (document.fullscreenElement) return
    e.preventDefault()
    goBack()
  }
})

function render() {
  if (route.cleanup) { route.cleanup(); route.cleanup = null }
  route.onScroll = null
  route.token = {}
  trackNav()
  scroller.scrollTop = 0
  const [path, qs] = location.hash.slice(1).split('?')
  const parts = path.split('/').filter(Boolean)
  const params = new URLSearchParams(qs || '')
  const tab = parts[0] || 'home'
  // 播放器有自己的返回按鈕
  backbar.classList.toggle('show', canGoBack() && tab !== 'play')
  // 全螢幕只給播放器用：換集（還是播放頁）就維持全螢幕，離開播放器才退出
  if (document.fullscreenElement && tab !== 'play') document.exitFullscreen()
  document.querySelectorAll('.sidebar a[data-tab]').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab))
  view.innerHTML = ''
  switch (tab) {
    case 'browse': return pageBrowse()
    case 'week': return pageWeek()
    case 'search': return pageSearch(params.get('q') || '')
    case 'favorites': return pageLocal('favorites')
    case 'later': return pageLocal('later')
    case 'history': return pageLocal('history')
    case 'changelog': return pageChangelog()
    case 'data': return pageData()
    case 'list': return pageList(params.get('title') || '', JSON.parse(params.get('q') || '{}'))
    case 'detail': return pageDetail(Number(parts[1]))
    case 'play': return pagePlay(Number(parts[1]), Number(parts[2]) || 0, Number(parts[3]) || 0)
    default: return pageHome()
  }
}
window.addEventListener('hashchange', render)

// ================= 頁面 =================

const HOME_ROWS = [
  ['本週熱門', { orderby: 'hits_week' }],
  ['最新日番', { typeId: 2, orderby: 'pubdate' }],
  ['劇場版', { typeId: 21, orderby: 'pubdate' }],
  ['美番', { typeId: 3, orderby: 'pubdate' }],
  ['高分推薦', { orderby: 'score' }],
  ['人氣經典', { orderby: 'hits' }],
]

async function pageHome() {
  const token = route.token
  view.innerHTML = loading()
  try {
    const [banners, rows] = await Promise.all([
      api('App2/bannerList').catch(() => []),
      Promise.all(HOME_ROWS.map(([t, q]) => list(q, 0, 18).then((p) => [t, q, p.items]))),
    ])
    if (route.token !== token) return
    view.innerHTML = ''

    // 輪播只留連到站內作品的
    const bs = (banners || []).map((b) => ({
      title: b.title, desc: b.description, cover: img(b.cover),
      id: Number((String(b.link || '').match(/^\/video\/(\d+)/) || [])[1] || b.video_key) || 0,
    })).filter((b) => b.id)
    if (bs.length) {
      const el = h('<div class="banner"><img alt=""><div class="info"><b></b><p></p></div><div class="dots"></div></div>')
      let i = 0
      const show = () => {
        const b = bs[i]
        el.querySelector('img').src = b.cover
        el.querySelector('b').textContent = b.title
        el.querySelector('p').textContent = b.desc
        el.querySelector('.dots').innerHTML = bs.map((_, j) => `<i class="${j === i ? 'on' : ''}"></i>`).join('')
      }
      show()
      el.onclick = () => go(`#/detail/${bs[i].id}`)
      const timer = setInterval(() => { i = (i + 1) % bs.length; show() }, 5000)
      route.cleanup = () => clearInterval(timer)
      view.appendChild(el)
    }

    const later = store.later().slice(0, 18)
    if (later.length) {
      const head = h('<h2>待看清單<span class="more">全部 ›</span></h2>')
      head.querySelector('.more').onclick = () => go('#/later')
      const row = h('<div class="row"></div>')
      later.forEach((x) => row.appendChild(card(x)))
      view.append(head, row)
    }
    // 最後一集已經看完的、自己移除的不顯示；看完的連載出了新集排最前面。
    // 追番檢查（30 分鐘一次）查到新集時只重畫這一排
    const contSlot = h('<div style="display:contents"></div>')
    const drawContinue = () => {
      contSlot.innerHTML = ''
      const latest = store.latest()
      const hist = store.continueList().slice(0, 18)
      if (!hist.length) return
      const head = h('<h2>繼續觀看</h2>')
      const row = h('<div class="row"></div>')
      // 點了直接從上次的位置繼續播（有新集就播下一集）；✕ 從這裡移除
      hist.forEach((x) => {
        const n = store.newEpisodes(x, latest)
        const w = watchInfo(x)
        const onRemove = () => {
          store.setDismissed(x.anime.id)
          c.remove()
          if (!row.children.length) { head.remove(); row.remove() }
        }
        const c = n > 0
          ? card({ ...x.anime, remarks: '' }, `更新到第 ${latest[x.anime.id].last} 集`, {
            status: { cls: 'st-new', text: `${n} 集新的` },
            href: `#/play/${x.anime.id}/${x.source}/${x.episode + 1}`,
            onRemove,
          })
          : card({ ...x.anime, remarks: '' }, w.text, {
            progress: w.progress,
            href: `#/play/${x.anime.id}/${x.source}/${x.episode}`,
            onRemove,
          })
        row.appendChild(c)
      })
      contSlot.append(head, row)
    }
    drawContinue()
    view.appendChild(contSlot)
    checkNewEpisodes().then((changed) => { if (changed && route.token === token) drawContinue() }).catch(() => {})
    for (const [title, q, items] of rows) {
      if (!items.length) continue
      const head = h(`<h2>${esc(title)}<span class="more">更多 ›</span></h2>`)
      head.querySelector('.more').onclick = () => go(`#/list?title=${encodeURIComponent(title)}&q=${encodeURIComponent(JSON.stringify(q))}`)
      const row = h('<div class="row"></div>')
      items.forEach((a) => row.appendChild(card(a)))
      view.append(head, row)
    }
  } catch (e) {
    if (route.token === token) view.replaceChildren(errorBox(e.message, render))
  }
}

let tagOptions = null
const browseState = { typeId: 2, orderby: 'pubdate', cls: '', year: '', month: '', version: '' }
// 網站以季度分新番（存在 vod_area 欄位）
const MONTHS = ['一月', '四月', '七月', '十月']

async function pageBrowse() {
  const token = route.token
  if (!tagOptions) tagOptions = await api('Vod/getAllTagOption').catch(() => null)
  if (route.token !== token) return
  const now = new Date().getFullYear()
  const years = [['', '全部']].concat(Array.from({ length: now - 1999 }, (_, i) => [String(now - i), String(now - i)]))
  const draw = () => {
    route.token = {}
    view.innerHTML = '<h1>分類</h1>'
    const set = (k) => (v) => { browseState[k] = v; draw() }
    view.appendChild(chips('類別', TYPES, browseState.typeId, set('typeId')))
    view.appendChild(chips('排序', ORDERS, browseState.orderby, set('orderby')))
    if (tagOptions) {
      view.appendChild(chips('類型', [['', '全部'], ...tagOptions.vod_class.map((c) => [c, c])], browseState.cls, set('cls')))
      view.appendChild(chips('版本', [['', '全部'], ...tagOptions.vod_version.map((c) => [c, c])], browseState.version, set('version')))
    }
    view.appendChild(chips('年份', years, browseState.year, set('year')))
    view.appendChild(chips('月份', [['', '全部'], ...MONTHS.map((m) => [m, m])], browseState.month, set('month')))
    view.appendChild(h('<div style="height:10px"></div>'))
    feed(view, { ...browseState })
  }
  draw()
}

function pageList(title, q) {
  view.innerHTML = `<h1>${esc(title)}</h1>`
  feed(view, q)
}

// ---------- 本週停更 ----------
// 網站時間表沒有「停更」欄位，用作品的「最後更新時間」推算：
// 這週的播出日（時間表上那一天）過了 36 小時還沒更新，就算本週停更。
const HOUR = 3600 * 1000
const DAY = 24 * HOUR
const PAUSE_AFTER = 36 * HOUR
const weekStatus = new Map() // vod_id → { cls, text }
let weekStatusAt = 0

/** 最近一次（今天或之前）的週 w 的 00:00；w：1＝週一 … 7＝週日 */
function lastSlot(w, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const todayIdx = (now.getDay() + 6) % 7
  return today - ((todayIdx - (w - 1) + 7) % 7) * DAY
}

function statusOf(a, week, d) {
  if (/完结|完結/.test(a.remarks)) return { cls: 'st-end', text: '已完結' }
  if (/起\s*$/.test(a.remarks)) return { cls: 'st-upcoming', text: '尚未開播' }
  // 只有每週連載（「更新至03集 / 23點30分」）才判斷停更；「10月25日／星期日」這類單次播出的特別篇不算
  if (!/更新至/.test(a.remarks)) return null
  if (!d || !d.updatedAt) return null
  const slot = lastSlot(week)
  // 時間表上的時間常是深夜（例如 00:30 算前一天），更新也可能早半天，往前多算 12 小時
  if (d.updatedAt >= slot - 12 * HOUR || d.addedAt >= slot - 12 * HOUR) return { cls: 'st-updated', text: '本週已更新' }
  if (Date.now() - slot < PAUSE_AFTER) return { cls: 'st-waiting', text: '等待更新' }
  return { cls: 'st-paused', text: '本週停更' }
}

/** 同時最多 n 個請求 */
async function pool(items, n, fn) {
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const x = items[i++]; await fn(x).catch(() => {}) }
  }))
}

// ---------- 相關作品（同系列的各季、OVA・SP、劇場版） ----------

const SPECIAL_RE = /OVA|OAD|\bSP\b|特别篇|特別篇|番外|总集篇|總集篇/i
const MONTH_ORDER = { 一月: 1, 四月: 4, 七月: 7, 十月: 10 }

/** 「关于我转生变成史莱姆这档事 第二季」→「关于我转生变成史莱姆这档事」 */
function seriesName(name) {
  const base = toSimplified(name).split(/[\s：:（(]|第[一二三四五六七八九十百\d]+[季期部]|剧场版|劇場版|OVA|OAD|特别篇|特別篇/i)[0].trim()
  return base.length >= 2 ? base : ''
}

const relatedCache = new Map()
/**
 * 兩個來源合併：網站維護的 vod_rel_vod（不同名字的前作也找得到）＋ 用系列名搜尋（依類型分三次查，順便知道分類）。
 * 回傳 { tv, ova, movie }，各組依年份、季度排序，包含目前這部。
 */
async function related(id, d) {
  if (relatedCache.has(id)) return relatedCache.get(id)
  const kind = new Map() // id → 'tv' | 'ova' | 'movie'
  const items = new Map()
  const add = (a, k) => {
    if (!a || !a.id || items.has(a.id)) return
    items.set(a.id, a)
    kind.set(a.id, k === 'tv' && SPECIAL_RE.test(a.name) ? 'ova' : k)
  }
  const base = seriesName(d.anime.name)
  if (base) {
    const search = (q) => list({ name: base, orderby: 'pubdate', ...q }, 0, 60)
      .then((r) => r.items.filter((a) => toSimplified(a.name).startsWith(base)))
      .catch(() => [])
    const [movies, ovas, tvs] = await Promise.all([search({ typeId: 21 }), search({ typeId: 2, version: 'OVA' }), search({ typeId: 2 })])
    movies.forEach((a) => add(a, 'movie'))
    ovas.forEach((a) => add(a, 'ova'))
    tvs.forEach((a) => add(a, 'tv'))
  }
  // 目前這部一定要在
  add({ ...d.anime }, d.typeId === 21 ? 'movie' : d.version === 'OVA' ? 'ova' : 'tv')
  const missing = d.relIds.filter((x) => !items.has(x)).slice(0, 40)
  await pool(missing, 6, async (rid) => {
    const r = await detail(rid)
    if (r.typeId !== 2 && r.typeId !== 21) return
    add(r.anime, r.typeId === 21 ? 'movie' : r.version === 'OVA' ? 'ova' : 'tv')
  })
  const order = (a) => (Number(a.year) || 9999) * 100 + (MONTH_ORDER[a.month] || 0)
  const group = (k) => [...items.values()].filter((a) => kind.get(a.id) === k).sort((a, b) => order(a) - order(b) || a.id - b.id)
  const r = { tv: group('tv'), ova: group('ova'), movie: group('movie') }
  relatedCache.set(id, r)
  return r
}

// ---------- 追番有新集 ----------
// 觀看紀錄裡「看完最後一集」的連載，網站之後出了新集，就回到首頁「繼續觀看」最前面並標「N 集新的」。
// 要查的：看完的、沒被移除的，而且在本季時間表上，或當時的角標是「更新至…」（連載中）；
// 最多查最近 30 部、同時 4 個請求，重新抓作品資料比對那條線路的集數。30 分鐘內查過就不再查
const NEW_EPS_INTERVAL = 30 * 60 * 1000
const NEW_EPS_MAX = 30
let newEpsAt = 0
let newEpsRunning = null

/** 回傳有沒有查到變化（要不要重畫） */
function checkNewEpisodes(force = false) {
  if (newEpsRunning) return newEpsRunning
  if (!force && Date.now() - newEpsAt < NEW_EPS_INTERVAL) return Promise.resolve(false)
  newEpsRunning = (async () => {
    const days = await api('App2/weekList', {}, { fresh: true }).catch(() => [])
    const airing = new Set((days || []).flatMap((d) => (d.video || []).map((v) => Number(v.vod_id))))
    const cands = store.history()
      .filter((x) => x.finished && !x.dismissed && (airing.has(Number(x.anime.id)) || /更新/.test(x.anime.remarks || '')))
      .slice(0, NEW_EPS_MAX)
    let changed = false
    await pool(cands, 4, async (x) => {
      const d = await detail(x.anime.id, { fresh: true })
      if (store.noteEpisodes(d)) changed = true
    })
    newEpsAt = Date.now()
    return changed
  })().finally(() => { newEpsRunning = null })
  return newEpsRunning
}

async function pageWeek() {
  const token = route.token
  view.innerHTML = '<h1>本季新番時間表</h1>' + loading()
  try {
    const days = await api('App2/weekList')
    if (route.token !== token) return
    const today = (new Date().getDay() + 6) % 7
    let day = today
    let checking = false
    let checked = 0
    const shows = (days || []).flatMap((d) => (d.video || []).map((v) => ({ week: d.week, a: anime(v) })))
    const ongoing = shows.filter((x) => /更新至/.test(x.a.remarks))
    const ids = [...new Set(ongoing.map((x) => x.a.id))]

    const draw = () => {
      if (route.token !== token) return
      const y = scroller.scrollTop
      view.innerHTML = '<h1>本季新番時間表</h1>'

      // 上面列出本週停更的作品，點名字直接跳到作品頁
      const paused = shows.filter((x) => weekStatus.get(x.a.id)?.cls === 'st-paused')
      const uniq = [...new Map(paused.map((x) => [x.a.id, x])).values()]
      const sum = h('<div class="week-summary"></div>')
      if (checking) sum.appendChild(h(`<span>正在檢查本週更新狀態… ${checked} / ${ids.length}</span>`))
      else if (uniq.length) {
        sum.appendChild(h(`<span>本週停更 <span class="paused-count">${uniq.length}</span> 部：</span>`))
        uniq.forEach((x) => {
          const n = h(`<span class="paused-name" title="週${WEEK[x.week - 1]}">${esc(x.a.name)}</span>`)
          n.onclick = () => go(`#/detail/${x.a.id}`)
          sum.appendChild(n)
        })
      } else sum.appendChild(h('<span>本週沒有停更的作品</span>'))
      view.appendChild(sum)

      // 星期選單：有停更的那天標出數量
      const pausedByDay = (i) => paused.filter((x) => x.week === i + 1).length
      view.appendChild(chips('', WEEK.map((n, i) => {
        const p = pausedByDay(i)
        return [i, `${i === today ? '今天' : `週${n}`}${p ? `（${p} 停更）` : ''}`]
      }), day, (v) => { day = Number(v); scroller.scrollTop = 0; draw() }))

      const grid = h('<div class="grid" style="margin-top:12px"></div>')
      const d = (days || []).find((x) => x.week === day + 1)
      ;(d?.video || []).map(anime).forEach((a) => {
        const st = weekStatus.get(a.id) || statusOf(a, day + 1, null)
        grid.appendChild(card({ ...a, remarks: '' }, a.remarks, { status: st }))
      })
      view.appendChild(grid)
      scroller.scrollTop = y
    }

    // 10 分鐘內查過就直接用，不然重新查每部作品的最後更新時間
    if (Date.now() - weekStatusAt > 10 * 60 * 1000) {
      weekStatus.clear()
      checking = true
      draw()
      let lastDraw = 0
      await pool(ids, 6, async (id) => {
        const dt = await detail(id)
        for (const x of shows) if (x.a.id === id) {
          const st = statusOf(x.a, x.week, dt)
          // 同一部在兩天都有播：任一天停更就算停更
          if (st && weekStatus.get(id)?.cls !== 'st-paused') weekStatus.set(id, st)
        }
        checked++
        if (Date.now() - lastDraw > 400) { lastDraw = Date.now(); draw() }
      })
      for (const x of shows) if (!weekStatus.has(x.a.id)) { const st = statusOf(x.a, x.week, null); if (st) weekStatus.set(x.a.id, st) }
      weekStatusAt = Date.now()
      checking = false
    }
    draw()
  } catch (e) {
    if (route.token === token) view.replaceChildren(errorBox(e.message, render))
  }
}

function pageSearch(q) {
  view.innerHTML = '<h1>搜尋</h1>'
  const box = h('<div class="search-box"><input placeholder="輸入作品名稱後按 Enter" /><button class="primary">搜尋</button></div>')
  const input = box.querySelector('input')
  input.value = q
  const submit = () => {
    const w = input.value.trim()
    if (!w) return
    store.addWord(w)
    go(`#/search?q=${encodeURIComponent(w)}`)
  }
  input.onkeydown = (e) => { if (e.key === 'Enter') submit() }
  box.querySelector('button').onclick = submit
  view.appendChild(box)
  if (q) {
    feed(view, { name: q, orderby: 'hits' })
  } else {
    const words = store.words()
    if (words.length) {
      view.appendChild(h('<div class="muted" style="margin-bottom:8px">搜尋紀錄</div>'))
      view.appendChild(chips('', words.map((w) => [w, w]), null, (w) => go(`#/search?q=${encodeURIComponent(w)}`)))
    }
  }
  setTimeout(() => input.focus(), 0)
}

const LOCAL_PAGES = {
  favorites: { title: '收藏', empty: '還沒有收藏，在作品頁按「收藏」加入' },
  later: { title: '待看清單', empty: '待看清單是空的，在作品頁按「＋ 待看」加入' },
  history: { title: '觀看紀錄', empty: '還沒有觀看紀錄' },
}

/** 收藏、待看清單、觀看紀錄。「批量管理」：點卡片勾選（Shift 連選），一次移除 */
function pageLocal(kind, manage = false, note = '') {
  const page = LOCAL_PAGES[kind]
  view.innerHTML = ''
  const head = h(`<h1 class="local-head">${page.title}</h1>`)
  view.appendChild(head)
  const list = () => (kind === 'favorites' ? store.favorites() : kind === 'later' ? store.later() : store.history())
  const items = kind === 'history'
    ? store.history().map((x) => {
      const w = watchInfo(x)
      return [{ ...x.anime, remarks: '' }, w.text, { progress: w.progress }]
    })
    : list().map((a) => [a, null])
  if (!items.length) {
    view.appendChild(h(`<div class="center">${page.empty}</div>`))
    return
  }
  const tools = h('<div class="head-tools"></div>')
  head.appendChild(tools)
  const grid = h(`<div class="grid${manage ? ' managing' : ''}"></div>`)
  if (!manage) {
    const m = h(`<button class="manage">${icon('check')}批量管理</button>`)
    m.onclick = () => pageLocal(kind, true)
    tools.appendChild(m)
    if (kind === 'history') {
      const b = h('<button>清除全部紀錄</button>')
      b.onclick = () => { if (confirm('確定清除所有觀看紀錄和播放進度？')) { store.clearHistory(); render() } }
      tools.appendChild(b)
    }
    items.forEach(([a, sub, opts]) => grid.appendChild(card(a, sub, opts)))
    view.appendChild(grid)
    return
  }

  const selected = new Set()
  let last = -1
  const verb = kind === 'history' ? '刪除' : '移除'
  const bar = h(`<div class="manage-bar" role="toolbar" aria-label="批量管理">
    <span class="count" aria-live="polite"></span>
    <button class="all"></button>
    ${kind === 'favorites' ? '' : `<button class="fav" disabled>${icon('heart')}<span></span></button>`}
    <button class="danger del" disabled></button>
    <button class="primary done">完成</button>
  </div>`)
  const draw = () => {
    const n = selected.size
    bar.querySelector('.count').textContent = n ? `已選 ${n} 部` : note || '點作品來選取（按住 Shift 可以連選）'
    if (n) note = ''
    bar.querySelector('.all').textContent = n === items.length ? '全部取消' : '全選'
    const del = bar.querySelector('.del')
    del.disabled = !n
    del.textContent = n ? `${verb}（${n}）` : verb
    const fav = bar.querySelector('.fav')
    if (fav) {
      fav.disabled = !n
      fav.querySelector('span').textContent = n ? `加到收藏（${n}）` : '加到收藏'
    }
  }
  const cards = items.map(([a, sub, opts], i) => {
    const el = card(a, sub, opts || {})
    el.classList.add('selectable')
    el.setAttribute('role', 'checkbox')
    el.setAttribute('aria-checked', 'false')
    el.tabIndex = 0
    el.querySelector('.cover').appendChild(h(`<span class="check" aria-hidden="true">${icon('check')}</span>`))
    // 待看、觀看紀錄裡已經收藏的，右下角標一顆愛心
    if (kind !== 'favorites' && store.isFav(a.id)) {
      el.querySelector('.cover').appendChild(h(`<span class="fav-mark" title="已收藏">${icon('heartFill')}</span>`))
    }
    const set = (on) => {
      if (on) selected.add(a.id)
      else selected.delete(a.id)
      el.classList.toggle('selected', on)
      el.setAttribute('aria-checked', String(on))
    }
    el.onclick = (ev) => {
      const on = !selected.has(a.id)
      // Shift＋點：從上一次點的那張到這張，全部設成同一個狀態
      if (ev.shiftKey && last >= 0) {
        const [from, to] = last < i ? [last, i] : [i, last]
        for (let j = from; j <= to; j++) cards[j].set(on)
      } else {
        set(on)
      }
      last = i
      draw()
    }
    el.onkeydown = (ev) => {
      if (ev.key === ' ' || ev.key === 'Enter') { ev.preventDefault(); el.click() }
    }
    grid.appendChild(el)
    return { set }
  })
  bar.querySelector('.all').onclick = () => {
    const on = selected.size !== items.length
    cards.forEach((c) => c.set(on))
    draw()
  }
  bar.querySelector('.del').onclick = () => {
    const n = selected.size
    const ask = kind === 'history' ? `要刪除 ${n} 部的觀看紀錄和播放進度嗎？` : `要把 ${n} 部從${page.title}移除嗎？`
    if (!n || !confirm(ask)) return
    store.removeMany(kind, selected)
    pageLocal(kind, list().length > 0, `已${verb} ${n} 部`)
  }
  const favBtn = bar.querySelector('.fav')
  if (favBtn) {
    favBtn.onclick = () => {
      const pick = list().map((x) => (kind === 'history' ? x.anime : x)).filter((a) => selected.has(a.id))
      const added = store.addFavMany(pick)
      const had = pick.length - added
      pageLocal(kind, true, added
        ? `已加入收藏 ${added} 部${had ? `（${had} 部原本就在收藏）` : ''}`
        : '選的作品都已經在收藏裡')
    }
  }
  bar.querySelector('.done').onclick = () => pageLocal(kind)
  draw()
  view.appendChild(bar)
  view.appendChild(grid)
}

async function pageDetail(id) {
  const token = route.token
  view.innerHTML = loading()
  let d
  try {
    d = await detail(id)
  } catch (e) {
    if (route.token === token) view.replaceChildren(errorBox(e.message, render))
    return
  }
  if (route.token !== token) return
  // 順便更新追番集數：首頁「繼續觀看」的新集提示跟作品頁一致
  store.noteEpisodes(d)
  const a = d.anime
  const last = store.last(id)
  let source = last && last.source < d.sources.length ? last.source : 0

  const info = [a.year, d.area, d.version, d.lang].filter(Boolean).join(' · ')
  const el = h(`<div>
    <div class="detail-head">
      <img class="poster" src="${esc(a.cover)}" alt="">
      <div class="meta">
        <h1>${esc(a.name)}</h1>
        ${d.sub ? `<div class="muted">${esc(d.sub)}</div>` : ''}
        ${info ? `<div class="muted">${esc(info)}</div>` : ''}
        ${a.remarks ? `<div style="color:var(--accent)">${esc(a.remarks)}${d.weekday ? `　每週${esc(d.weekday)}更新` : ''}</div>` : ''}
        <div class="tags"></div>
        ${d.director ? `<div class="muted">導演：${esc(d.director)}</div>` : ''}
        ${d.actors ? `<div class="muted">聲優：${esc(d.actors)}</div>` : ''}
        <div class="blurb">${esc(d.blurb)}</div>
        <div class="actions"></div>
      </div>
    </div>
    <div class="eps-area"></div>
    <div class="related"></div>
  </div>`)
  const tags = el.querySelector('.tags')
  d.classes.forEach((c) => {
    const t = h(`<span>${esc(c)}</span>`)
    t.onclick = () => go(`#/list?title=${encodeURIComponent(c)}&q=${encodeURIComponent(JSON.stringify({ cls: c, orderby: 'hits' }))}`)
    tags.appendChild(t)
  })

  const actions = el.querySelector('.actions')
  const area = el.querySelector('.eps-area')
  const draw = () => {
    actions.innerHTML = ''
    if (d.sources.length) {
      const list = d.sources[source].episodes
      const resume = last && last.source === source && last.episode < list.length ? last : null
      // 看完的連載出了新集：直接播下一集
      const next = resume && resume.finished && resume.episode + 1 < list.length ? resume.episode + 1 : null
      const label = next != null ? `看新的一集：第 ${esc(list[next].name)} 集` : resume ? `繼續看第 ${esc(resume.episodeName)} 集` : '開始播放'
      const play = h(`<button class="primary">${icon('play')}${label}</button>`)
      play.onclick = () => go(`#/play/${id}/${source}/${next ?? (resume ? resume.episode : 0)}`)
      actions.appendChild(play)
    }
    const fav = h(`<button class="${store.isFav(id) ? 'is-on' : ''}">${store.isFav(id) ? `${icon('heartFill')}已收藏` : `${icon('heart')}收藏`}</button>`)
    fav.onclick = () => { store.toggleFav({ ...a }); draw() }
    actions.appendChild(fav)
    const later = h(`<button class="${store.isLater(id) ? 'is-on' : ''}">${store.isLater(id) ? `${icon('check')}已在待看` : `${icon('plus')}待看`}</button>`)
    later.onclick = () => { store.toggleLater({ ...a }); draw() }
    actions.appendChild(later)

    area.innerHTML = ''
    if (!d.sources.length) {
      area.appendChild(h('<div class="center">這部作品暫時沒有播放來源</div>'))
      return
    }
    area.appendChild(h('<h2>選集</h2>'))
    if (d.sources.length > 1) area.appendChild(chips('線路', d.sources.map((s, i) => [i, s.name]), source, (v) => { source = Number(v); draw() }))
    const eps = h('<div class="episodes"></div>')
    d.sources[source].episodes.forEach((e, i) => {
      const b = h(`<button title="${esc(e.name)}">${esc(e.name)}</button>`)
      if (last && last.source === source && last.episode === i) b.classList.add('on')
      b.onclick = () => go(`#/play/${id}/${source}/${i}`)
      eps.appendChild(b)
    })
    area.appendChild(eps)
  }
  draw()
  view.replaceChildren(el)

  // 相關作品：詳情先顯示，這裡慢慢載；載不到就不顯示
  related(id, d).then((r) => {
    if (route.token !== token) return
    const groups = [['TV 系列', r.tv], ['OVA・SP', r.ova], ['劇場版', r.movie]].filter(([, list]) => list.length)
    if (groups.reduce((n, [, list]) => n + list.length, 0) <= 1) return
    const box = el.querySelector('.related')
    box.appendChild(h('<h2>相關作品</h2>'))
    for (const [title, list] of groups) {
      box.appendChild(h(`<div class="related-title">${title}</div>`))
      const row = h('<div class="row"></div>')
      for (const x of list) {
        const cur = x.id === id
        const c = card({ ...x, remarks: '' }, cur ? '目前這部' : [x.year, x.month].filter(Boolean).join(' '))
        if (cur) { c.classList.add('current'); c.onclick = null }
        row.appendChild(c)
      }
      box.appendChild(row)
    }
  }).catch(() => {})
}

async function pagePlay(id, source, ep) {
  const token = route.token
  view.innerHTML = loading()
  let d
  try {
    d = await detail(id)
  } catch (e) {
    if (route.token !== token) return
    // 全螢幕時換集失敗：退出全螢幕，不然只看得到黑畫面
    if (document.fullscreenElement) document.exitFullscreen()
    view.replaceChildren(errorBox(e.message, render))
    return
  }
  if (route.token !== token) return
  const src = d.sources[source]
  if (!src || !src.episodes[ep]) { go(`#/detail/${id}`); return }
  const a = d.anime
  const e = src.episodes[ep]
  store.addHistory({ anime: { ...a }, source, episode: ep, episodeName: e.name })

  // 控制列全部疊在影片上（video-wrap 裡），全螢幕時 video-wrap 蓋滿整個畫面，
  // 所以全螢幕時彈幕、控制列、彈幕設定、選集都還在
  const multi = src.episodes.length > 1
  const el = h(`<div class="player-page">
    <div class="player-main">
      <div class="video-wrap">
        <video autoplay disablepictureinpicture></video>
        <canvas class="danmaku"></canvas>
        <div class="toast" style="opacity:0"></div>
        <div class="play-error" hidden><div class="box">
          <b>播放失敗</b><p class="why muted"></p>
          <p>可以再試一次；一直失敗的話，可能是這條線路有問題，換另一條線路試試。</p>
          <div class="actions"></div>
        </div></div>
        <div class="ctrl">
          <div class="ctrl-top"><button class="back-in" title="返回" aria-label="返回">${icon('back')}</button><span class="ctrl-title">${esc(a.name)}${multi ? `　第 ${esc(e.name)} 集` : ''}</span></div>
          <div class="ctrl-click"></div>
          <div class="panel dm-panel">
            <div class="panel-head"><b>彈幕設定</b><span class="muted dm-count"></span><button class="panel-close" aria-label="關閉">${icon('close')}</button></div>
            <div class="row"><span class="label">彈幕</span><div class="opts dm-on"></div></div>
            <div class="row"><span class="label">時間微調</span><div class="opts"><button class="dm-minus">−0.5s</button><span class="dm-offset"></span><button class="dm-plus">+0.5s</button><button class="dm-zero">歸零</button></div></div>
            <div class="row"><span class="label">字體大小</span><div class="opts dm-size"></div></div>
            <div class="row"><span class="label">不透明度</span><div class="opts dm-alpha"></div></div>
            <div class="row"><span class="label">顯示範圍</span><div class="opts dm-area"></div></div>
          </div>
          <div class="panel ep-panel">
            <div class="panel-head"><b>選集</b>${d.sources.length > 1 ? `<span class="muted">${esc(src.name)}</span>` : ''}<button class="panel-close" aria-label="關閉">${icon('close')}</button></div>
            <div class="episodes"></div>
          </div>
          <div class="panel speed-panel">
            <div class="panel-head"><b>播放速度</b><button class="panel-close" aria-label="關閉">${icon('close')}</button></div>
            <div class="opts speed-opts"></div>
          </div>
          <div class="ctrl-bottom">
            <div class="seek"><div class="seek-buf"></div><div class="seek-play"></div><div class="seek-knob"></div><div class="seek-tip"></div></div>
            <div class="ctrl-row">
              <button class="c-play" title="播放／暫停（空白鍵）" aria-label="播放／暫停">${icon('play')}</button>
              ${multi ? `<button class="c-prev" title="上一集（P）" aria-label="上一集">${icon('prev')}</button><button class="c-next" title="下一集（N）" aria-label="下一集">${icon('next')}</button>` : ''}
              <span class="c-time">0:00 / 0:00</span>
              <button class="c-mute" title="靜音" aria-label="靜音">${icon('volume')}</button><input class="c-vol" type="range" min="0" max="1" step="0.05">
              <span class="grow"></span>
              <button class="c-dm" title="彈幕開關（D）">彈</button>
              <button class="c-dmset" title="彈幕設定">彈幕設定</button>
              <button class="c-speed" title="播放速度">1x</button>
              ${multi ? '<button class="c-eps" title="選集">選集</button>' : ''}
              <button class="c-fs" title="全螢幕（F／雙擊影片）" aria-label="全螢幕">${icon('expand')}</button>
            </div>
          </div>
        </div>
      </div>
      <div class="player-title">
        <button class="back">${icon('back')}返回</button>
        <h1>${esc(a.name)}${multi ? `　第 ${esc(e.name)} 集` : ''}</h1>
      </div>
      <div class="keys">空白鍵 暫停／播放　← → 快退／快進 10 秒　↑ ↓ 音量　F 全螢幕　N 下一集　P 上一集　D 彈幕開關　[ ] 彈幕時間微調　Esc 關閉面板／離開全螢幕</div>
    </div>
    <div class="player-side"><b>選集</b>${d.sources.length > 1 ? `<span class="muted">（${esc(src.name)}）</span>` : ''}<div class="episodes" style="margin-top:10px"></div></div>
  </div>`)
  const $ = (q) => el.querySelector(q)
  const wrap = $('.video-wrap')
  const video = $('video')
  const toast = $('.toast')
  let toastTimer
  const showToast = (t) => {
    toast.textContent = t
    toast.style.opacity = 1
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { toast.style.opacity = 0 }, 1600)
  }

  // 換集用 replace：返回時直接回到進播放器前的那一頁，不會一集一集往回退
  const goEp = (i) => { if (i >= 0 && i < src.episodes.length) goReplace(`#/play/${id}/${source}/${i}`) }
  $('.back').onclick = () => goBack(`#/detail/${id}`)
  $('.back-in').onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); goBack(`#/detail/${id}`) }
  if (multi) {
    const p = $('.c-prev'), n = $('.c-next')
    p.disabled = ep <= 0
    n.disabled = ep >= src.episodes.length - 1
    p.onclick = () => goEp(ep - 1)
    n.onclick = () => goEp(ep + 1)
  }

  // 選集：右邊欄和影片上的面板各一份
  for (const box of el.querySelectorAll('.episodes')) {
    src.episodes.forEach((x, i) => {
      const b = h(`<button title="${esc(x.name)}">${esc(x.name)}</button>`)
      if (i === ep) b.classList.add('on')
      b.onclick = () => goEp(i)
      box.appendChild(b)
    })
  }
  view.replaceChildren(el)
  $('.player-side .episodes .on')?.scrollIntoView({ block: 'center' })

  // ---------- 播放：mp4 直接播，m3u8 用 hls.js（Chromium 不支援 HLS） ----------
  let hls = null
  let left = false // 已經離開這一頁（cleanup 之後不再重連）
  const start = store.pos(id, source, ep)
  const useHls = /\.m3u8(\?|$)/i.test(e.url) && window.Hls && Hls.isSupported()
  const startHls = (at) => {
    if (hls) hls.destroy()
    // 往前最多預載 60 秒；已經播過的只留 90 秒在記憶體（hls.js 預設是全部留著，長片會越看越吃記憶體）
    hls = new Hls({ maxBufferLength: 60, backBufferLength: 90, startPosition: at > 0 ? at : -1 })
    hls.loadSource(e.url)
    hls.attachMedia(video)
    hls.on(Hls.Events.ERROR, (_, data) => {
      if (!data.fatal || left) return
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        // 解碼出錯：先原地修復，第二次再換音訊解碼方式修復，還是不行才算失敗
        mediaFixes++
        if (mediaFixes === 1) hls.recoverMediaError()
        else if (mediaFixes === 2) { hls.swapAudioCodec(); hls.recoverMediaError() }
        else showFail(`影片解碼失敗（${data.details}）`)
      } else {
        retryLater(data.type === Hls.ErrorTypes.NETWORK_ERROR ? `網路錯誤（${data.details}）` : `播放錯誤（${data.details}）`)
      }
    })
  }
  if (useHls) startHls(0)
  else video.src = e.url

  // ---------- 播放失敗：先自動重連幾次（每次多等一點），還是不行就讓使用者選重試或換線路 ----------
  const MAX_RETRIES = 3
  let retries = 0, retryTimer = 0, mediaFixes = 0
  const failBox = $('.play-error')
  function reconnect(at) {
    failBox.hidden = true
    // 重新載入影片會把倍速重設成 1，接好之後設回來
    const rate = video.playbackRate
    video.addEventListener('loadedmetadata', () => {
      video.playbackRate = rate
      if (!useHls && at > 0) video.currentTime = at
      video.play().catch(() => {})
    }, { once: true })
    if (useHls) startHls(at)
    else { video.src = e.url; video.load() }
  }
  function retryLater(reason) {
    if (left) return
    if (retries >= MAX_RETRIES) { showFail(reason); return }
    retries++
    showToast(`連線中斷，重新連線中（${retries}/${MAX_RETRIES}）…`)
    const at = video.currentTime || start
    clearTimeout(retryTimer)
    retryTimer = setTimeout(() => { if (!left) reconnect(at) }, 1500 * retries)
  }
  function showFail(reason) {
    if (left) return
    clearTimeout(retryTimer)
    failBox.querySelector('.why').textContent = reason
    const actions = failBox.querySelector('.actions')
    actions.innerHTML = ''
    const retry = h('<button class="primary">重試</button>')
    retry.onclick = () => { retries = 0; mediaFixes = 0; reconnect(video.currentTime || start) }
    actions.appendChild(retry)
    // 其他線路有這一集就直接換過去（同一集）
    d.sources.forEach((s2, i) => {
      if (i === source || !s2.episodes[ep]) return
      const b = h(`<button>改看「${esc(s2.name)}」</button>`)
      b.onclick = () => goReplace(`#/play/${id}/${i}/${ep}`)
      actions.appendChild(b)
    })
    const back = h('<button>返回</button>')
    back.onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); goBack(`#/detail/${id}`) }
    actions.appendChild(back)
    failBox.hidden = false
    showCtrl()
  }
  // mp4：video 自己的錯誤（hls.js 播的錯誤走上面的 hls 事件）
  video.addEventListener('error', () => {
    if (useHls || left || !video.error) return
    const code = video.error.code
    if (code === 1) return // 使用者中斷
    if (code === 3) showFail('影片解碼失敗')
    else retryLater(code === 2 ? '網路錯誤' : '影片載入失敗')
  })
  video.addEventListener('playing', () => { retries = 0; mediaFixes = 0; failBox.hidden = true })
  const savedSpeed = Number(kv.getItem('speed')) || 1
  video.volume = Math.min(1, Math.max(0, Number(kv.getItem('volume') ?? 1)))
  video.addEventListener('loadedmetadata', () => {
    video.playbackRate = savedSpeed
    if (start > 0 && start < video.duration - 5) {
      video.currentTime = start
      showToast(`從 ${fmt(start)} 繼續播放`)
    }
  }, { once: true })

  // ---------- 控制列 ----------
  const togglePlay = () => { video.paused || video.ended ? video.play() : video.pause() }
  const seekBy = (sec) => {
    if (!video.duration) return
    video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + sec))
    showToast(sec > 0 ? `快進 ${sec} 秒` : `快退 ${-sec} 秒`)
  }
  const setVolume = (v) => {
    video.volume = Math.max(0, Math.min(1, v))
    video.muted = false
    kv.setItem('volume', String(video.volume))
  }

  const playBtn = $('.c-play')
  const timeEl = $('.c-time')
  const seek = $('.seek')
  const vol = $('.c-vol')
  const muteBtn = $('.c-mute')
  const drawState = () => {
    const playIcon = video.paused || video.ended ? 'play' : 'pause'
    if (playBtn.dataset.icon !== playIcon) { playBtn.dataset.icon = playIcon; playBtn.innerHTML = icon(playIcon) }
    const dur = video.duration || 0
    const t = video.currentTime || 0
    timeEl.textContent = `${fmt(t)} / ${dur ? fmt(dur) : '--:--'}`
    const pct = dur ? (t / dur) * 100 : 0
    $('.seek-play').style.width = pct + '%'
    $('.seek-knob').style.left = pct + '%'
    let buf = 0
    for (let i = 0; i < video.buffered.length; i++) if (video.buffered.start(i) <= t + 1) buf = Math.max(buf, video.buffered.end(i))
    $('.seek-buf').style.width = (dur ? (buf / dur) * 100 : 0) + '%'
    vol.value = video.muted ? 0 : video.volume
    const muteIcon = video.muted || video.volume === 0 ? 'mute' : 'volume'
    if (muteBtn.dataset.icon !== muteIcon) { muteBtn.dataset.icon = muteIcon; muteBtn.innerHTML = icon(muteIcon) }
  }
  ;['timeupdate', 'play', 'pause', 'progress', 'durationchange', 'volumechange', 'ended'].forEach((ev) => video.addEventListener(ev, drawState))

  playBtn.onclick = togglePlay
  vol.oninput = () => setVolume(Number(vol.value))
  muteBtn.onclick = () => { video.muted = !video.muted }

  // 進度條：點擊或拖曳跳轉，滑過顯示時間
  const seekRatio = (ev) => {
    const r = seek.getBoundingClientRect()
    return Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width))
  }
  seek.addEventListener('pointerdown', (ev) => {
    if (!video.duration) return
    seek.setPointerCapture(ev.pointerId)
    video.currentTime = seekRatio(ev) * video.duration
    const move = (m) => { video.currentTime = seekRatio(m) * video.duration }
    const up = () => { seek.removeEventListener('pointermove', move); seek.removeEventListener('pointerup', up) }
    seek.addEventListener('pointermove', move)
    seek.addEventListener('pointerup', up)
  })
  seek.addEventListener('pointermove', (ev) => {
    if (!video.duration) return
    const tip = $('.seek-tip')
    tip.textContent = fmt(seekRatio(ev) * video.duration)
    tip.style.left = seekRatio(ev) * 100 + '%'
  })

  // 面板：彈幕設定、選集、倍速，同時只開一個
  const panels = { dm: $('.dm-panel'), ep: $('.ep-panel'), speed: $('.speed-panel') }
  const openPanel = (name) => {
    for (const [k, p] of Object.entries(panels)) p.classList.toggle('open', k === name && !p.classList.contains('open'))
    if (name === 'ep') panels.ep.querySelector('.on')?.scrollIntoView({ block: 'center' })
    showCtrl()
  }
  const anyPanel = () => Object.values(panels).some((p) => p.classList.contains('open'))
  el.querySelectorAll('.panel-close').forEach((b) => { b.onclick = () => openPanel(null) })
  $('.c-dmset').onclick = () => openPanel('dm')
  $('.c-speed').onclick = () => openPanel('speed')
  if (multi) $('.c-eps').onclick = () => openPanel('ep')

  const speedBtn = $('.c-speed')
  const speedOpts = $('.speed-opts')
  const drawSpeed = () => {
    speedBtn.textContent = `${video.playbackRate}x`
    speedOpts.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === video.playbackRate))
  }
  ;[0.5, 0.75, 1, 1.25, 1.5, 2].forEach((v) => {
    const b = h(`<button data-v="${v}">${v}x</button>`)
    b.onclick = () => { video.playbackRate = v; kv.setItem('speed', String(v)); drawSpeed() }
    speedOpts.appendChild(b)
  })
  video.addEventListener('ratechange', drawSpeed)

  // 控制列自動隱藏：滑鼠不動 3 秒、正在播放、沒開面板時隱藏（滑鼠游標也一起藏）
  let hideTimer
  let overBar = false
  const showCtrl = () => {
    wrap.classList.add('show')
    clearTimeout(hideTimer)
    hideTimer = setTimeout(() => {
      if (!video.paused && !anyPanel() && !overBar) wrap.classList.remove('show')
    }, 3000)
  }
  wrap.addEventListener('mousemove', showCtrl)
  $('.ctrl-bottom').addEventListener('mouseenter', () => { overBar = true })
  $('.ctrl-bottom').addEventListener('mouseleave', () => { overBar = false; showCtrl() })
  wrap.addEventListener('mouseleave', () => { if (!video.paused && !anyPanel()) wrap.classList.remove('show') })
  video.addEventListener('pause', showCtrl)
  video.addEventListener('play', showCtrl)
  showCtrl()

  // 點影片：關掉面板或暫停／播放；雙擊：全螢幕
  const clickArea = $('.ctrl-click')
  let clickTimer = null
  clickArea.addEventListener('click', () => {
    if (anyPanel()) { openPanel(null); return }
    clearTimeout(clickTimer)
    clickTimer = setTimeout(togglePlay, 220) // 等一下確定不是雙擊
  })
  clickArea.addEventListener('dblclick', (ev) => {
    ev.preventDefault()
    clearTimeout(clickTimer)
    toggleFs()
  })

  // 全螢幕的是整個頁面（html），再用 CSS 讓 video-wrap 蓋滿畫面。
  // 不直接全螢幕 video-wrap：換集會重建播放頁，舊的 video-wrap 被移除時就會跳出全螢幕
  const toggleFs = () => {
    if (document.fullscreenElement) document.exitFullscreen()
    else document.documentElement.requestFullscreen().catch(() => {})
  }
  $('.c-fs').onclick = toggleFs
  const drawFs = () => { $('.c-fs').innerHTML = document.fullscreenElement ? `${icon('shrink')}<span>離開</span>` : icon('expand') }
  const onFsChange = () => { drawFs(); showCtrl() }
  document.addEventListener('fullscreenchange', onFsChange)
  drawFs()

  // ---------- 彈幕 ----------
  const dm = danmakuLayer($('canvas.danmaku'), video)
  const offsetKey = `dm_offset_${id}`
  dm.update('offset', Number(kv.getItem(offsetKey)) || 0)
  const fmtOffset = (v) => (v === 0 ? '不調整' : v > 0 ? `延後 ${v.toFixed(1)} 秒` : `提前 ${(-v).toFixed(1)} 秒`)
  const optGroups = [
    ['.dm-size', 'size', [[0.75, '小'], [1, '中'], [1.25, '大'], [1.5, '特大']]],
    ['.dm-alpha', 'alpha', [[1, '100%'], [0.85, '85%'], [0.7, '70%'], [0.5, '50%'], [0.3, '30%']]],
    ['.dm-area', 'area', [[0.25, '1/4'], [0.5, '半屏'], [0.75, '3/4'], [1, '全屏']]],
  ]
  const drawDm = () => {
    $('.c-dm').classList.toggle('on', dm.st.on)
    $('.c-dm').textContent = dm.st.on ? '彈' : '彈̸'
    $('.dm-offset').textContent = fmtOffset(dm.st.offset)
    $('.dm-on').querySelectorAll('button').forEach((b) => b.classList.toggle('on', (b.dataset.v === '1') === dm.st.on))
    for (const [cls, key] of optGroups) {
      $(cls).querySelectorAll('button').forEach((b) => b.classList.toggle('on', Math.abs(Number(b.dataset.v) - dm.st[key]) < 0.01))
    }
  }
  const toggleDm = () => { dm.update('on', !dm.st.on); drawDm(); showToast(dm.st.on ? '彈幕已開啟' : '彈幕已關閉') }
  // 正數＝彈幕延後出現；這部作品的每一集都套用
  const setOffset = (v) => {
    v = Math.round(Math.max(-30, Math.min(30, v)) * 10) / 10
    dm.update('offset', v)
    v ? kv.setItem(offsetKey, String(v)) : kv.removeItem(offsetKey)
    drawDm()
    showToast(`彈幕${fmtOffset(v)}`)
  }
  ;[['1', '開'], ['0', '關']].forEach(([v, t]) => {
    const b = h(`<button data-v="${v}">${t}</button>`)
    b.onclick = () => { if ((v === '1') !== dm.st.on) toggleDm() }
    $('.dm-on').appendChild(b)
  })
  for (const [cls, key, opts] of optGroups) {
    for (const [v, t] of opts) {
      const b = h(`<button data-v="${v}">${t}</button>`)
      b.onclick = () => { dm.update(key, v); drawDm() }
      $(cls).appendChild(b)
    }
  }
  $('.c-dm').onclick = toggleDm
  $('.dm-minus').onclick = () => setOffset(dm.st.offset - 0.5)
  $('.dm-plus').onclick = () => setOffset(dm.st.offset + 0.5)
  $('.dm-zero').onclick = () => setOffset(0)
  drawDm()
  drawSpeed()
  drawState()
  const dmCount = $('.dm-count')
  dmCount.textContent = '載入中…'
  loadDanmaku(e.url).then((items) => {
    if (route.token !== token) return
    dm.set(items)
    dmCount.textContent = items.length ? `共 ${items.length} 則` : '這集沒有彈幕'
    if (items.length && dm.st.on) showToast(`已載入 ${items.length} 則彈幕`)
  })

  // 進度：每 5 秒存一次，看到最後 30 秒就當作看完
  const save = () => {
    if (!video.duration) return
    const done = video.duration - video.currentTime < 30
    store.savePos(id, source, ep, done ? 0 : video.currentTime, video.duration)
    if (done && ep === src.episodes.length - 1) store.setFinished(id, true)
  }
  const timer = setInterval(save, 5000)
  video.addEventListener('ended', () => {
    store.savePos(id, source, ep, 0)
    if (ep === src.episodes.length - 1) store.setFinished(id, true)
    if (ep < src.episodes.length - 1) { showToast('自動播放下一集'); setTimeout(() => goEp(ep + 1), 1200) }
  })

  const onKey = (ev) => {
    if (ev.target.tagName === 'INPUT' && ev.target.type !== 'range') return
    if (ev.target.tagName === 'SELECT') return
    switch (ev.key) {
      case ' ': case 'k': togglePlay(); break
      case 'ArrowLeft': seekBy(-10); break
      case 'ArrowRight': seekBy(10); break
      case 'ArrowUp': setVolume(video.volume + 0.1); showToast(`音量 ${Math.round(video.volume * 100)}%`); break
      case 'ArrowDown': setVolume(video.volume - 0.1); showToast(`音量 ${Math.round(video.volume * 100)}%`); break
      case 'f': case 'F': toggleFs(); break
      case 'n': case 'N': goEp(ep + 1); break
      case 'p': case 'P': goEp(ep - 1); break
      case 'd': case 'D': toggleDm(); break
      case '[': setOffset(dm.st.offset - 0.5); break
      case ']': setOffset(dm.st.offset + 0.5); break
      case 'Escape': if (anyPanel()) openPanel(null); else return; break
      default: return
    }
    ev.preventDefault()
    showCtrl()
  }
  document.addEventListener('keydown', onKey)

  route.cleanup = () => {
    left = true
    clearTimeout(retryTimer)
    save()
    clearInterval(timer)
    clearTimeout(hideTimer)
    document.removeEventListener('keydown', onKey)
    document.removeEventListener('fullscreenchange', onFsChange)
    dm.destroy()
    if (hls) hls.destroy()
    video.removeAttribute('src')
    video.load()
  }
}

function fmt(sec) {
  sec = Math.floor(sec)
  const hh = Math.floor(sec / 3600), mm = Math.floor(sec / 60) % 60, ss = sec % 60
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`
}

// ================= 更新 =================

const RELEASES_API = 'https://api.github.com/repos/DLIN131/AniPlay/releases'

/** 發布說明裡 --- 以下是固定的下載資訊，Co-Authored-By 也不用給使用者看 */
const cleanNotes = (body) => String(body || '').split('\n---')[0].split('\n').filter((l) => !l.startsWith('Co-Authored-By')).join('\n').trim()

/** 所有版本的更新內容，新的在前面（就是每個 GitHub Release 的說明） */
async function fetchChangelog() {
  const res = await fetch(`${RELEASES_API}?per_page=50`, { headers: { Accept: 'application/vnd.github+json' } })
  if (!res.ok) throw new Error(`無法取得更新紀錄（HTTP ${res.status}）`)
  return (await res.json()).map((r) => ({
    code: Number(String(r.tag_name || '').split('.').pop()) || 0,
    version: r.tag_name || '',
    date: String(r.published_at || '').slice(0, 10),
    notes: cleanNotes(r.body),
  })).filter((n) => n.code).sort((a, b) => b.code - a.code)
}

async function pageChangelog() {
  const token = route.token
  const current = Number(window.APP_VERSION) || 0
  view.innerHTML = `<h1>更新紀錄</h1><div class="muted" style="margin:-4px 0 14px">目前版本 ${current ? 'v1.0.' + current : '開發版'}</div>` + loading()
  try {
    const list = await fetchChangelog()
    if (route.token !== token) return
    view.querySelector('.center')?.remove()
    for (const n of list) {
      const el = h(`<div class="note-card">
        <div class="note-head"><b>${esc(n.version)}</b>${n.code === current ? '<span class="note-current">目前版本</span>' : ''}<span class="muted">${esc(n.date)}</span></div>
        <div class="note-body"></div>
      </div>`)
      el.querySelector('.note-body').textContent = n.notes || '（這個版本沒有寫更新說明）'
      view.appendChild(el)
    }
  } catch (e) {
    if (route.token === token) view.replaceChildren(errorBox(e.message, render))
  }
}

/** 備份與還原：資料檔位置、匯出、從檔案或自動備份還原 */
async function pageData() {
  const token = route.token
  view.innerHTML = '<h1>同步與備份</h1>' + loading()
  if (!window.appData) {
    view.innerHTML = '<h1>同步與備份</h1><div class="note-card">只有電腦版程式可以備份和還原。</div>'
    return
  }
  const info = await window.appData.info()
  if (route.token !== token) return
  const fmtTime = (ms) => new Date(ms).toLocaleString('zh-TW', { hour12: false })
  const { summary: n } = info
  view.innerHTML = `<h1>同步與備份</h1>
    <h2>雲端同步</h2>
    <div class="note-card sync-card"></div>
    <h2>本機紀錄</h2>
    <div class="note-card data-card">
      <div>收藏 <b>${n.favorites}</b> 部　待看 <b>${n.later}</b> 部　觀看紀錄 <b>${n.history}</b> 部</div>
      <div class="muted data-path">紀錄存在：<span></span></div>
      <div class="muted">這個資料夾在 AniPlay 程式資料夾裡，程式內更新不會動到它。整個 AniPlay 資料夾搬到別的地方或別台電腦，紀錄也會跟著走。</div>
      <div class="data-actions">
        <button class="primary export">匯出備份…</button>
        <button class="import">從備份檔還原…</button>
        <button class="open">開啟資料夾</button>
      </div>
      <div class="muted data-status"></div>
    </div>
    <h2>自動備份</h2>
    <div class="muted" style="margin:-4px 0 10px">每天第一次開程式時自動備份一次，保留最新 20 份；還原前也會先把目前的紀錄備份起來。</div>
    <div class="backup-list"></div>`
  syncCard(view.querySelector('.sync-card'))
  view.querySelector('.data-path span').textContent = info.file
  const status = view.querySelector('.data-status')
  const restored = (map) => {
    if (!map) return
    kv.replace(map)
    status.textContent = '已還原，重新載入中…'
    setTimeout(() => location.reload(), 600)
  }
  const fail = (e) => { status.textContent = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }
  view.querySelector('.export').onclick = async () => {
    try {
      const f = await window.appData.exportTo()
      if (f) status.textContent = `已匯出到 ${f}`
    } catch (e) { fail(e) }
  }
  view.querySelector('.import').onclick = () => window.appData.restore().then(restored, fail)
  view.querySelector('.open').onclick = () => window.appData.openFolder()
  const list = view.querySelector('.backup-list')
  if (!info.backups.length) list.innerHTML = '<div class="muted">還沒有自動備份</div>'
  for (const b of info.backups) {
    const row = h(`<div class="backup-row"><span class="name"></span><span class="muted">${fmtTime(b.time)}　${Math.max(1, Math.round(b.size / 1024))} KB</span><button>還原</button></div>`)
    row.querySelector('.name').textContent = b.name.replace(/\.json$/, '')
    row.querySelector('button').onclick = () => {
      if (!confirm(`要用「${b.name.replace(/\.json$/, '')}」的備份取代目前的紀錄嗎？
目前的紀錄會先另外備份一份。`)) return
      window.appData.restore(b.name).then(restored, fail)
    }
    list.appendChild(row)
  }
}

/** 雲端同步卡片：沒登入顯示登入表單，登入後顯示同步狀態和「幫電視登入」 */
function syncCard(box) {
  const fmtTime = (ms) => new Date(ms).toLocaleString('zh-TW', { hour12: false })
  let msg = ''
  let busy = false
  const draw = () => {
    if (!box.isConnected) return
    if (!cloud.configured()) {
      box.innerHTML = '<div class="muted">這個版本還沒設定雲端同步。</div>'
      return
    }
    const u = cloud.user()
    if (!u) {
      // 重畫時保留已經打的字
      const email = box.querySelector('.sync-email')?.value || ''
      const pass = box.querySelector('.sync-pass')?.value || ''
      box.innerHTML = `<div>登入後，收藏、待看清單、觀看紀錄和播放進度會在電腦、手機、電視之間自動同步。</div>
        <div class="muted">第一次登入時，這台電腦現有的紀錄會和帳號裡的合併，不會被蓋掉。</div>
        <form class="sync-form">
          <input class="sync-email" type="email" placeholder="Email" autocomplete="username" required />
          <input class="sync-pass" type="password" placeholder="密碼（至少 6 個字元）" autocomplete="current-password" required minlength="6" />
          <div class="data-actions">
            <button class="primary" type="submit" data-act="in">登入</button>
            <button type="submit" data-act="up">註冊新帳號</button>
            <button type="button" class="forgot">忘記密碼</button>
          </div>
        </form>
        <div class="muted sync-msg" role="status"></div>`
      box.querySelector('.sync-email').value = email
      box.querySelector('.sync-pass').value = pass
      const form = box.querySelector('form')
      form.onsubmit = async (ev) => {
        ev.preventDefault()
        if (busy) return
        const act = ev.submitter?.dataset.act || 'in'
        busy = true
        msg = act === 'up' ? '註冊中…' : '登入中…'
        box.querySelector('.sync-msg').textContent = msg
        try {
          await (act === 'up' ? cloud.signUp : cloud.signIn)(form.querySelector('.sync-email').value.trim(), form.querySelector('.sync-pass').value)
          msg = ''
        } catch (e) {
          msg = e.message
        }
        busy = false
        draw()
      }
      box.querySelector('.forgot').onclick = async () => {
        const email = form.querySelector('.sync-email').value.trim()
        if (!email) { box.querySelector('.sync-msg').textContent = '先在上面填 Email，再按忘記密碼'; return }
        try {
          await cloud.resetPassword(email)
          msg = `重設密碼的信已寄到 ${email}`
        } catch (e) {
          msg = e.message
        }
        draw()
      }
      box.querySelector('.sync-msg').textContent = msg
      return
    }
    const st = cloud.status
    const line = st.syncing ? '同步中…' : st.error ? `同步失敗：${st.error}` : cloud.lastSync() ? `上次同步：${fmtTime(cloud.lastSync())}` : '尚未同步'
    const code = box.querySelector('.pair-code')?.value || ''
    box.innerHTML = `<div>已登入：<b class="sync-who"></b></div>
      <div class="muted sync-state${st.error ? ' is-error' : ''}" role="status"></div>
      <div class="data-actions">
        <button class="primary sync-now"${st.syncing ? ' disabled' : ''}>立即同步</button>
        <button class="sync-out">登出</button>
      </div>
      <div class="pair">
        <div>讓電視登入這個帳號：在電視版的「帳號同步」頁會看到 8 碼配對碼（也可以用手機掃電視上的 QR Code）</div>
        <form class="pair-form">
          <input class="pair-code" placeholder="配對碼，例如 ABCD-2345" maxlength="9" autocomplete="off" spellcheck="false" />
          <button type="submit">讓電視登入</button>
        </form>
        <div class="muted pair-msg" role="status"></div>
      </div>`
    box.querySelector('.sync-who').textContent = u.email
    box.querySelector('.sync-state').textContent = line
    box.querySelector('.pair-code').value = code
    box.querySelector('.pair-msg').textContent = msg
    box.querySelector('.sync-now').onclick = () => cloud.syncNow()
    box.querySelector('.sync-out').onclick = () => {
      if (confirm('要登出嗎？這台電腦的紀錄會保留，只是不再同步。')) { msg = ''; cloud.signOut() }
    }
    box.querySelector('.pair-form').onsubmit = async (ev) => {
      ev.preventDefault()
      if (busy) return
      busy = true
      box.querySelector('.pair-msg').textContent = '配對中…'
      try {
        await cloud.pairTv(box.querySelector('.pair-code').value)
        msg = '已送出，電視幾秒內就會登入'
        box.querySelector('.pair-code').value = ''
      } catch (e) {
        msg = e.message
      }
      busy = false
      draw()
    }
  }
  draw()
  const off = cloud.subscribe(draw)
  const prev = route.cleanup
  route.cleanup = () => { off(); prev && prev() }
}

/** 剛更新完第一次開啟：顯示這次更新了什麼。第一次安裝不顯示 */
async function checkWhatsNew() {
  const current = Number(window.APP_VERSION) || 0
  if (!current) return
  const last = Number(kv.getItem('last_seen_version')) || 0
  if (last === current) return
  kv.setItem('last_seen_version', String(current))
  if (!last) return
  try {
    const note = (await fetchChangelog()).find((n) => n.code === current)
    if (!note) return
    const dlg = h(`<div class="modal-backdrop"><div class="modal">
      <h2 style="margin:0 0 4px">已更新到 ${esc(note.version)}</h2>
      <div class="muted" style="margin-bottom:12px">這次更新了什麼</div>
      <div class="note-body"></div>
      <div class="modal-actions"><button class="more">所有更新紀錄</button><button class="primary ok">知道了</button></div>
    </div></div>`)
    dlg.querySelector('.note-body').textContent = note.notes || '（這個版本沒有寫更新說明）'
    const close = () => dlg.remove()
    dlg.querySelector('.ok').onclick = close
    dlg.querySelector('.more').onclick = () => { close(); go('#/changelog') }
    dlg.onclick = (e) => { if (e.target === dlg) close() }
    document.body.appendChild(dlg)
  } catch {}
}
checkWhatsNew()

// version.js 由 CI 寫入（APP_VERSION = run_number），本機開發是 0，不檢查
async function checkUpdate() {
  const current = Number(window.APP_VERSION) || 0
  if (!current) return
  try {
    const res = await fetch('https://api.github.com/repos/DLIN131/AniPlay/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
    })
    if (!res.ok) return
    const r = await res.json()
    const code = Number(String(r.tag_name || '').split('.').pop()) || 0
    const asset = (r.assets || []).find((a) => a.name === 'AniPlay-Windows.zip')
    if (code <= current || !asset || Number(kv.getItem('skipped_version')) === code) return
    const notes = cleanNotes(r.body)
    const bar = h(`<div class="update-bar">
      <div><b>發現新版本 v1.0.${code}</b>（目前 v1.0.${current}）<div class="notes"></div><div class="status"></div></div>
      <button class="primary">立即更新</button><button class="skip">略過這個版本</button><button class="later">稍後</button>
    </div>`)
    bar.querySelector('.notes').textContent = notes
    const status = bar.querySelector('.status')
    const primary = bar.querySelector('.primary')
    const inApp = window.updater && (await window.updater.supported().catch(() => false))
    let busy = false
    primary.onclick = async () => {
      // 不是打包版（例如開發時）就退回用瀏覽器下載
      if (!inApp) { window.open(asset.browser_download_url); bar.remove(); return }
      if (busy) return
      busy = true
      primary.textContent = '下載中…'
      bar.querySelectorAll('.skip, .later').forEach((b) => { b.disabled = true })
      try {
        await window.updater.download(asset.browser_download_url, (p) => {
          status.textContent = p >= 0 ? `下載中 ${p}%` : '下載中…'
          if (p >= 100) status.textContent = '解壓縮中…'
        })
        status.textContent = '下載完成，程式會關閉並自動重新開啟'
        primary.textContent = '安裝中…'
        await window.updater.install()
      } catch (err) {
        busy = false
        primary.textContent = '重試'
        bar.querySelectorAll('.skip, .later').forEach((b) => { b.disabled = false })
        status.textContent = `更新失敗：${String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`
      }
    }
    bar.querySelector('.skip').onclick = () => { kv.setItem('skipped_version', String(code)); bar.remove() }
    bar.querySelector('.later').onclick = () => bar.remove()
    document.body.appendChild(bar)
  } catch {}
}
checkUpdate()
cloud.init()

window.addEventListener('beforeunload', () => route.cleanup && route.cleanup())
if (!location.hash) location.hash = '#/home'
else render()
