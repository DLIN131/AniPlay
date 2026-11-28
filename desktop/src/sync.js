// 雲端同步：Firebase（Authentication + Firestore），直接打 REST API，不用 SDK。
// apiKey 不是秘密（Firebase 的設計就是放在前端），資料安全靠 firestore.rules：每個帳號只能讀寫自己的文件。
// 合併規則在 sync-core.js；這裡負責登入、上傳下載、把結果寫回本機，以及什麼時候同步。
const FIREBASE = { apiKey: 'AIzaSyBvA_iUvBXSXT48ezLfeLEwvvjMXYF-WU0', projectId: 'aniplay-fdb5c' }

const cloud = (() => {
  const core = window.syncCore
  const native = window.appData
  const LOCAL_KEY = 'aniplay_sync'
  // 登入資訊和「上次同步結果」存在 data/sync.json，不放進收藏紀錄的資料檔，備份檔裡就不會有登入憑證
  let file = null
  const getFile = () => {
    if (file) return file
    try {
      file = native?.syncLoad ? native.syncLoad() || {} : JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}')
    } catch {
      file = {}
    }
    return file
  }
  const saveFile = () => {
    try {
      native?.syncSave ? native.syncSave(file) : localStorage.setItem(LOCAL_KEY, JSON.stringify(file))
    } catch {}
  }

  let idToken = ''
  let idExp = 0
  let busy = null
  let again = false
  let timer = 0
  let timerAt = 0
  let lastRun = 0
  let applying = false
  const status = { syncing: false, error: '' }
  const subs = new Set()
  const notify = () => subs.forEach((f) => { try { f() } catch {} })

  const configured = () => !!(FIREBASE.apiKey && FIREBASE.projectId)
  const user = () => getFile().auth || null

  // ---------- 登入 ----------

  const AUTH_ERRORS = {
    EMAIL_EXISTS: '這個 Email 已經註冊過了，請直接登入',
    INVALID_LOGIN_CREDENTIALS: 'Email 或密碼錯誤',
    INVALID_PASSWORD: 'Email 或密碼錯誤',
    EMAIL_NOT_FOUND: 'Email 或密碼錯誤',
    INVALID_EMAIL: 'Email 格式不對',
    MISSING_EMAIL: '請輸入 Email',
    MISSING_PASSWORD: '請輸入密碼',
    WEAK_PASSWORD: '密碼至少要 6 個字元',
    TOO_MANY_ATTEMPTS_TRY_LATER: '嘗試太多次，請稍後再試',
    USER_DISABLED: '這個帳號已被停用',
    OPERATION_NOT_ALLOWED: 'Firebase 還沒啟用這種登入方式',
  }
  const offline = () => new Error('連不上伺服器，請檢查網路')

  async function post(url, body, form) {
    let r
    try {
      r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
        body: form ? new URLSearchParams(body) : JSON.stringify(body),
      })
    } catch {
      throw offline()
    }
    const j = await r.json().catch(() => ({}))
    return { ok: r.ok, code: String(j?.error?.message || '').split(' ')[0], j }
  }

  async function authCall(method, body) {
    const r = await post(`https://identitytoolkit.googleapis.com/v1/accounts:${method}?key=${FIREBASE.apiKey}`, body)
    if (!r.ok) throw new Error(AUTH_ERRORS[r.code] || `登入失敗（${r.code || '未知錯誤'}）`)
    return r.j
  }

  async function token() {
    const u = user()
    if (!u) throw new Error('尚未登入')
    if (idToken && Date.now() < idExp - 60000) return idToken
    const r = await post(`https://securetoken.googleapis.com/v1/token?key=${FIREBASE.apiKey}`,
      { grant_type: 'refresh_token', refresh_token: u.refreshToken }, true)
    if (!r.ok) {
      if (/TOKEN_EXPIRED|INVALID_REFRESH_TOKEN|USER_NOT_FOUND|USER_DISABLED|INVALID_GRANT/.test(r.code)) {
        signOut()
        throw new Error('登入已失效，請重新登入')
      }
      throw offline()
    }
    idToken = r.j.id_token
    idExp = Date.now() + Number(r.j.expires_in || 3600) * 1000
    if (r.j.refresh_token && r.j.refresh_token !== u.refreshToken) {
      u.refreshToken = r.j.refresh_token
      saveFile()
    }
    return idToken
  }

  function setSession(j) {
    file = { ...getFile(), auth: { uid: j.localId, email: j.email || '', refreshToken: j.refreshToken }, shadow: '', last: 0 }
    idToken = j.idToken
    idExp = Date.now() + Number(j.expiresIn || 3600) * 1000
    saveFile()
    status.error = ''
    notify()
    syncNow()
  }

  const signIn = async (email, password) => setSession(await authCall('signInWithPassword', { email, password, returnSecureToken: true }))
  const signUp = async (email, password) => setSession(await authCall('signUp', { email, password, returnSecureToken: true }))
  const resetPassword = (email) => authCall('sendOobCode', { requestType: 'PASSWORD_RESET', email })

  /** 登出只清登入資訊，本機紀錄保留 */
  function signOut() {
    file = { ...getFile(), auth: null, shadow: '', last: 0 }
    idToken = ''
    saveFile()
    status.error = ''
    notify()
  }

  // ---------- Firestore ----------

  const docUrl = (path) => `https://firestore.googleapis.com/v1/projects/${FIREBASE.projectId}/databases/(default)/documents/${path}`

  async function firestore(method, path, { query = '', body } = {}) {
    const auth = await token()
    let r
    try {
      r = await fetch(docUrl(path) + query, {
        method,
        headers: { Authorization: `Bearer ${auth}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      })
    } catch {
      throw offline()
    }
    const j = await r.json().catch(() => ({}))
    return { ok: r.ok, status: r.status, j, code: j?.error?.status || '' }
  }

  const httpError = (r) => new Error(r.status === 403 ? '沒有權限：請確認 Firestore 規則已經發布' : `同步失敗（${r.status} ${r.code}）`)

  // ---------- 本機資料 ↔ 同步格式 ----------

  const pick = (a) => ({
    id: Number(a.id),
    name: String(a.name || ''),
    cover: String(a.cover || ''),
    remarks: String(a.remarks || ''),
    year: String(a.year || ''),
    score: String(a.score || ''),
  })

  function snapshot() {
    const s = { fav: {}, later: {}, hist: {}, pos: {} }
    store.favorites().forEach((a, i) => { if (!(a.id in s.fav)) s.fav[a.id] = { a: pick(a), i } })
    store.later().forEach((a, i) => { if (!(a.id in s.later)) s.later[a.id] = { a: pick(a), i } })
    store.history().forEach((h, i) => {
      if (h?.anime?.id in s.hist) return
      s.hist[h.anime.id] = {
        a: pick(h.anime),
        s: Number(h.source) || 0,
        e: Number(h.episode) || 0,
        en: String(h.episodeName || ''),
        fin: !!h.finished,
        dis: !!h.dismissed,
        i,
      }
    })
    for (const k of kv.keys()) {
      if (!k.startsWith('pos_')) continue
      const [p, d] = String(kv.getItem(k) || '').split('/').map(Number)
      if (p > 0) s.pos[k.slice(4)] = { p: Math.floor(p), d: Math.floor(d) || 0 }
    }
    return s
  }

  const setIfChanged = (k, v) => {
    const json = JSON.stringify(v)
    if (kv.getItem(k) === json) return false
    kv.setItem(k, json)
    return true
  }

  /** 合併結果寫回本機；本機已經有的作品沿用本機的完整資料。回傳有沒有改到東西 */
  function apply(m) {
    applying = true
    try {
      const byId = (list) => new Map(list.map((a) => [Number(a.id), a]))
      const favOld = byId(store.favorites())
      const laterOld = byId(store.later())
      const histOld = new Map(store.history().map((h) => [Number(h.anime.id), h]))
      let changed = false
      changed = setIfChanged('favorites', core.ordered(m.fav).map(([k, x]) => favOld.get(Number(k)) || x.a)) || changed
      changed = setIfChanged('watch_later', core.ordered(m.later).map(([k, x]) => laterOld.get(Number(k)) || x.a)) || changed
      changed = setIfChanged('history', core.ordered(m.hist).map(([k, x]) => {
        const old = histOld.get(Number(k))
        return { ...(old || {}), anime: old?.anime || x.a, source: x.s, episode: x.e, episodeName: x.en, finished: !!x.fin, dismissed: !!x.dis }
      })) || changed
      for (const k of kv.keys()) {
        if (k.startsWith('pos_') && !(k.slice(4) in m.pos)) { kv.removeItem(k); changed = true }
      }
      for (const [k, x] of Object.entries(m.pos)) {
        const v = x.d > 0 ? `${x.p}/${x.d}` : String(x.p)
        if (kv.getItem('pos_' + k) !== v) { kv.setItem('pos_' + k, v); changed = true }
      }
      return changed
    } finally {
      applying = false
    }
  }

  // ---------- 同步 ----------

  async function runSync() {
    const f = getFile()
    const uid = f.auth.uid
    const shadow = core.parse(f.shadow || '')
    for (let attempt = 0; attempt < 4; attempt++) {
      const now = Date.now()
      const snap = snapshot()
      const before = JSON.stringify(snap)
      const local = core.stamp(snap, shadow, now)
      const r = await firestore('GET', `users/${uid}`)
      let remote = core.empty()
      let updateTime = null
      if (r.ok) {
        remote = core.parse(r.j.fields?.json?.stringValue || '')
        updateTime = r.j.updateTime
      } else if (r.status !== 404) {
        throw httpError(r)
      }
      const merged = core.merge(local, remote, now)
      if (!updateTime || !core.equal(merged, remote)) {
        const query = updateTime ? `?currentDocument.updateTime=${encodeURIComponent(updateTime)}` : '?currentDocument.exists=false'
        const w = await firestore('PATCH', `users/${uid}`, {
          query,
          body: { fields: { json: { stringValue: JSON.stringify(merged) }, at: { integerValue: String(now) } } },
        })
        // 別台裝置剛好同時寫入：重新讀一次再合併
        if (!w.ok && (w.code === 'FAILED_PRECONDITION' || w.code === 'ALREADY_EXISTS')) continue
        if (!w.ok) throw httpError(w)
      }
      // 等網路的時候本機又改了（例如播放中存進度）：不要蓋掉，重來一次
      if (JSON.stringify(snapshot()) !== before) continue
      const changed = apply(merged)
      f.shadow = JSON.stringify(merged)
      f.last = Date.now()
      saveFile()
      return changed
    }
    throw new Error('同步衝突，稍後會再試')
  }

  /** 雲端有新資料：重畫用得到這些資料的頁面（播放中、詳情頁不打擾） */
  function refreshView() {
    const tab = location.hash.slice(2).split(/[/?]/)[0] || 'home'
    if (['home', 'favorites', 'later', 'history'].includes(tab)) render()
  }

  function syncNow() {
    clearTimeout(timer)
    timer = 0
    timerAt = 0
    if (!configured() || !user()) return Promise.resolve()
    if (busy) {
      again = true
      return busy
    }
    status.syncing = true
    notify()
    busy = (async () => {
      try {
        if (await runSync()) refreshView()
        status.error = ''
      } catch (e) {
        status.error = e.message || String(e)
      } finally {
        status.syncing = false
        busy = null
        lastRun = Date.now()
        notify()
        if (again) {
          again = false
          schedule(2000)
        }
      }
    })()
    return busy
  }

  /** 已經排了更早的同步就不動（連續變動不會一直往後延） */
  function schedule(delay) {
    const at = Date.now() + delay
    if (timer && timerAt <= at) return
    clearTimeout(timer)
    timerAt = at
    timer = setTimeout(syncNow, delay)
  }

  /** 本機資料有變：收藏、待看、紀錄 3 秒後同步；播放進度每 5 秒存一次，最多 30 秒上傳一次 */
  function changed(k) {
    if (applying || !configured() || !user()) return
    if (k.startsWith('pos_')) schedule(Math.max(3000, 30000 - (Date.now() - lastRun)))
    else if (/^(favorites|watch_later|history)$/.test(k)) schedule(3000)
  }

  // ---------- 幫電視登入 ----------

  const normalizeCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')

  /** 電視上顯示的配對碼：把這個帳號的登入憑證交給電視（規則只允許寫一次、15 分鐘內有效） */
  async function pairTv(input) {
    const code = normalizeCode(input)
    if (code.length !== 8) throw new Error('配對碼是 8 個英數字')
    const u = user()
    if (!u) throw new Error('請先登入')
    const r = await firestore('PATCH', `pairings/${code}`, {
      query: '?currentDocument.exists=true&updateMask.fieldPaths=token&updateMask.fieldPaths=email',
      body: { fields: { token: { stringValue: user().refreshToken }, email: { stringValue: u.email } } },
    })
    if (!r.ok) {
      throw new Error([400, 403, 404].includes(r.status) ? '配對碼錯誤、已經用過或已過期' : `配對失敗（${r.status}）`)
    }
  }

  function init() {
    if (!configured()) return
    if (user()) syncNow()
    // 開著程式時每 2 分鐘拉一次，切回視窗時也拉一次（別台裝置的變更才會進來）
    setInterval(() => { if (!document.hidden && Date.now() - lastRun > 110000) syncNow() }, 60000)
    window.addEventListener('focus', () => { if (Date.now() - lastRun > 20000) syncNow() })
  }

  return {
    configured,
    user,
    status,
    lastSync: () => getFile().last || 0,
    subscribe: (f) => { subs.add(f); return () => subs.delete(f) },
    signIn,
    signUp,
    signOut,
    resetPassword,
    syncNow,
    pairTv,
    changed,
    init,
  }
})()
