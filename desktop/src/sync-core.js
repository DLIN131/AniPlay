// 雲端同步的合併規則（電腦版用；Android 的 core/net/SyncCore.kt 是同一套規則，改這裡要一起改）
//
// 雲端和本機「上次同步結果」（shadow）都是這個格式，存成 JSON 字串：
//   { v: 1,
//     fav:   { "<id>": { a: 作品, t, o } },            收藏
//     later: { "<id>": { a: 作品, t, o } },            待看清單
//     hist:  { "<id>": { a: 作品, s, e, en, fin, dis, t, o } },  觀看紀錄（線路、集數、集名、已看完、已移除）
//     pos:   { "<id>_<線路>_<集>": { p: 秒, d: 片長秒, t } },     播放進度
//     del:   { "<分類>:<key>": 刪除時間 } }                       刪除紀錄（墓碑），90 天後清掉
// t＝這一筆最後修改時間（毫秒），合併時新的贏；o＝排序用時間（加入收藏／最後一次播放），大的排前面。
//
// 本機的資料不記時間，所以每次同步先跟 shadow 比對：跟上次一樣的沿用舊時間，有變的就是現在改的，
// shadow 有、本機沒有的就是在這台刪掉的（記墓碑）。這樣原本存資料的程式碼完全不用動。
;(function (root) {
  const CATS = ['fav', 'later', 'hist', 'pos']
  const MAX_HISTORY = 300
  const TOMBSTONE_DAYS = 90

  const empty = () => ({ v: 1, fav: {}, later: {}, hist: {}, pos: {}, del: {} })

  function parse(json) {
    try {
      const o = JSON.parse(json)
      if (!o || typeof o !== 'object') return empty()
      const out = empty()
      for (const c of [...CATS, 'del']) if (o[c] && typeof o[c] === 'object') out[c] = o[c]
      return out
    } catch {
      return empty()
    }
  }

  /** 內容一樣（不看時間）：收藏和待看只看有沒有，觀看紀錄看集數和狀態，進度看秒數 */
  function same(cat, x, y) {
    if (cat === 'hist') return x.s === y.s && x.e === y.e && x.en === y.en && !!x.fin === !!y.fin && !!x.dis === !!y.dis
    if (cat === 'pos') return x.p === y.p && x.d === y.d
    return true
  }

  /** 換了集數（或剛加入）才算「最近看的」，只是標記看完／移除不改排序 */
  function moved(cat, x, y) {
    if (!y) return true
    return cat === 'hist' && (x.s !== y.s || x.e !== y.e)
  }

  /**
   * 本機資料（每一筆帶 i＝在清單裡的位置，越前面越新）加上時間。
   * local: { fav: {key: item}, later, hist, pos }，shadow: 上次同步的結果
   */
  function stamp(local, shadow, now) {
    const out = empty()
    out.del = { ...shadow.del }
    for (const cat of CATS) {
      const L = local[cat] || {}
      const S = shadow[cat] || {}
      for (const k of Object.keys(L)) {
        const { i = 0, ...x } = L[k]
        const old = S[k]
        if (old && same(cat, x, old)) {
          out[cat][k] = { ...old } // 內容沒變：整筆沿用上次的（作品名稱等小差異不算修改）
        } else {
          const t = now - i
          out[cat][k] = { ...x, t, ...(cat === 'pos' ? {} : { o: moved(cat, x, old) ? t : old.o ?? t }) }
        }
      }
      for (const k of Object.keys(S)) {
        if (!(k in L)) out.del[`${cat}:${k}`] = Math.max(out.del[`${cat}:${k}`] || 0, now)
      }
    }
    return out
  }

  /** 兩份帶時間的資料合併：同一筆取 t 比較新的；刪除時間比最後修改還晚就刪掉 */
  function merge(a, b, now) {
    const out = empty()
    for (const src of [a.del, b.del]) {
      for (const [k, t] of Object.entries(src || {})) {
        if (now - t < TOMBSTONE_DAYS * 864e5 && t > (out.del[k] || 0)) out.del[k] = t
      }
    }
    for (const cat of CATS) {
      const A = a[cat] || {}
      const B = b[cat] || {}
      for (const k of new Set([...Object.keys(A), ...Object.keys(B)])) {
        const x = A[k] && B[k] ? (B[k].t > A[k].t ? B[k] : A[k]) : A[k] || B[k]
        if ((out.del[`${cat}:${k}`] || 0) >= x.t) continue
        out[cat][k] = x
      }
    }
    // 觀看紀錄最多 300 部；被擠掉的作品和不在紀錄裡的進度一起刪（跟各版本本機的規則一樣）
    const hist = Object.entries(out.hist).sort((x, y) => (y[1].o || 0) - (x[1].o || 0))
    for (const [k] of hist.slice(MAX_HISTORY)) delete out.hist[k]
    for (const k of Object.keys(out.pos)) if (!(k.split('_')[0] in out.hist)) delete out.pos[k]
    return out
  }

  /** 依排序時間由新到舊 */
  const ordered = (map) => Object.entries(map).sort((x, y) => (y[1].o || 0) - (x[1].o || 0))

  /** 比較兩份資料內容是否相同（決定要不要上傳／寫回本機） */
  function equal(a, b) {
    for (const c of [...CATS, 'del']) if (stable(a[c] || {}) !== stable(b[c] || {})) return false
    return true
  }
  /** 鍵排序後的 JSON：不同平台寫出來的欄位順序不一樣也能比 */
  function stable(v) {
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']'
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}'
    return JSON.stringify(v)
  }

  const api = { empty, parse, stamp, merge, ordered, equal, MAX_HISTORY }
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.syncCore = api
})(typeof window !== 'undefined' ? window : globalThis)
