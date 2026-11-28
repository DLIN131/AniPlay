package com.aniplay.core.net

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.SharedPreferences
import android.os.Bundle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.FormBody
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder
import java.security.SecureRandom

/** Firebase 專案設定。apiKey 不是秘密（本來就放在前端），資料安全靠 firestore.rules */
object SyncConfig {
    const val API_KEY = "AIzaSyBvA_iUvBXSXT48ezLfeLEwvvjMXYF-WU0"
    const val PROJECT_ID = "aniplay-fdb5c"
}

/**
 * 雲端同步：Firebase Authentication + Firestore，直接打 REST API（不用 Firebase SDK、不用 google-services.json）。
 * 手機用 Email 登入；電視用配對碼（電視先匿名登入建立配對碼，已登入的手機／電腦把登入憑證寫進去）。
 * 跟電腦版 desktop/src/sync.js 做的事一樣。
 */
object Cloud {
    data class User(val uid: String, val email: String, val refreshToken: String)

    var user by mutableStateOf<User?>(null)
        private set
    var syncing by mutableStateOf(false)
        private set
    var error by mutableStateOf("")
        private set
    var lastSync by mutableLongStateOf(0L)
        private set

    val configured get() = SyncConfig.API_KEY.isNotEmpty() && SyncConfig.PROJECT_ID.isNotEmpty()

    private lateinit var sp: SharedPreferences
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val mutex = Mutex()
    private var idToken = ""
    private var idExp = 0L
    private var timer: Job? = null
    private var timerAt = 0L
    private var again = false
    private var applying = false
    private var foreground = false

    fun init(context: Context) {
        sp = context.getSharedPreferences("sync", Context.MODE_PRIVATE)
        val uid = sp.getString("uid", null)
        val rt = sp.getString("refresh", null)
        if (uid != null && rt != null) user = User(uid, sp.getString("email", "").orEmpty(), rt)
        lastSync = sp.getLong("last", 0L)
        Store.onChange = ::changed
        // 有畫面在前景就算開著（主畫面、播放器都算）
        (context.applicationContext as Application).registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            private var started = 0
            override fun onActivityStarted(activity: Activity) {
                if (started++ == 0) onForeground()
            }
            override fun onActivityStopped(activity: Activity) {
                if (--started == 0) onBackground()
            }
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
            override fun onActivityResumed(activity: Activity) {}
            override fun onActivityPaused(activity: Activity) {}
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {}
        })
        // 開著 App 時每 2 分鐘拉一次（別台裝置的變更才會進來）
        scope.launch {
            while (isActive) {
                delay(60_000)
                if (foreground && System.currentTimeMillis() - lastSync > 110_000) syncNow()
            }
        }
    }

    /** App 回到前景：超過 20 秒沒同步就同步一次 */
    private fun onForeground() {
        foreground = true
        if (System.currentTimeMillis() - lastSync > 20_000) syncNow()
    }

    private fun onBackground() {
        foreground = false
        // 離開前把還沒上傳的變更送出去
        if (timer?.isActive == true) syncNow()
    }

    // ---------- HTTP ----------

    private class Resp(val ok: Boolean, val code: Int, val json: JSONObject) {
        val status: String get() = json.optJSONObject("error")?.optString("status").orEmpty()
        val message: String get() = json.optJSONObject("error")?.optString("message").orEmpty().substringBefore(' ')
    }

    private val JSON = "application/json; charset=utf-8".toMediaType()

    private suspend fun http(method: String, url: String, body: RequestBody? = null, auth: String? = null): Resp =
        withContext(Dispatchers.IO) {
            val req = Request.Builder().url(url).method(method, body)
                .apply { if (auth != null) header("Authorization", "Bearer $auth") }
                .build()
            try {
                Api.client.newCall(req).execute().use { r ->
                    val text = r.body?.string().orEmpty()
                    Resp(r.isSuccessful, r.code, runCatching { JSONObject(text) }.getOrDefault(JSONObject()))
                }
            } catch (e: IOException) {
                throw IOException("連不上伺服器，請檢查網路")
            }
        }

    private fun json(o: JSONObject) = o.toString().toRequestBody(JSON)

    private val AUTH_ERRORS = mapOf(
        "EMAIL_EXISTS" to "這個 Email 已經註冊過了，請直接登入",
        "INVALID_LOGIN_CREDENTIALS" to "Email 或密碼錯誤",
        "INVALID_PASSWORD" to "Email 或密碼錯誤",
        "EMAIL_NOT_FOUND" to "Email 或密碼錯誤",
        "INVALID_EMAIL" to "Email 格式不對",
        "MISSING_EMAIL" to "請輸入 Email",
        "MISSING_PASSWORD" to "請輸入密碼",
        "WEAK_PASSWORD" to "密碼至少要 6 個字元",
        "TOO_MANY_ATTEMPTS_TRY_LATER" to "嘗試太多次，請稍後再試",
        "USER_DISABLED" to "這個帳號已被停用",
        "OPERATION_NOT_ALLOWED" to "Firebase 還沒啟用這種登入方式",
    )

    private suspend fun authCall(method: String, body: JSONObject): JSONObject {
        val r = http("POST", "https://identitytoolkit.googleapis.com/v1/accounts:$method?key=${SyncConfig.API_KEY}", json(body))
        if (!r.ok) throw IOException(AUTH_ERRORS[r.message] ?: "登入失敗（${r.message.ifEmpty { r.code.toString() }}）")
        return r.json
    }

    private class Tokens(val idToken: String, val refreshToken: String, val uid: String, val expiresIn: Long)

    private suspend fun refresh(refreshToken: String): Tokens {
        val body = FormBody.Builder().add("grant_type", "refresh_token").add("refresh_token", refreshToken).build()
        val r = http("POST", "https://securetoken.googleapis.com/v1/token?key=${SyncConfig.API_KEY}", body)
        if (!r.ok) {
            if (Regex("TOKEN_EXPIRED|INVALID_REFRESH_TOKEN|USER_NOT_FOUND|USER_DISABLED|INVALID_GRANT").containsMatchIn(r.message)) {
                throw AuthExpired()
            }
            throw IOException("連不上伺服器，請檢查網路")
        }
        return Tokens(
            r.json.optString("id_token"),
            r.json.optString("refresh_token").ifEmpty { refreshToken },
            r.json.optString("user_id"),
            r.json.optString("expires_in", "3600").toLongOrNull() ?: 3600,
        )
    }

    private class AuthExpired : IOException("登入已失效，請重新登入")

    private suspend fun token(): String {
        val u = user ?: throw IOException("尚未登入")
        if (idToken.isNotEmpty() && System.currentTimeMillis() < idExp - 60_000) return idToken
        val t = try {
            refresh(u.refreshToken)
        } catch (e: AuthExpired) {
            signOut()
            throw e
        }
        idToken = t.idToken
        idExp = System.currentTimeMillis() + t.expiresIn * 1000
        if (t.refreshToken != u.refreshToken) saveUser(u.copy(refreshToken = t.refreshToken))
        return idToken
    }

    private fun docUrl(path: String) =
        "https://firestore.googleapis.com/v1/projects/${SyncConfig.PROJECT_ID}/databases/(default)/documents/$path"

    private fun httpError(r: Resp) =
        IOException(if (r.code == 403) "沒有權限：請確認 Firestore 規則已經發布" else "同步失敗（${r.code} ${r.status}）")

    // ---------- 登入 ----------

    private fun saveUser(u: User?) {
        user = u
        sp.edit().apply {
            if (u == null) remove("uid").remove("email").remove("refresh")
            else putString("uid", u.uid).putString("email", u.email).putString("refresh", u.refreshToken)
        }.apply()
    }

    private fun startSession(uid: String, email: String, refreshToken: String, id: String, expiresIn: Long) {
        // 換帳號：上次同步結果清掉，本機紀錄會和新帳號的合併
        sp.edit().remove("shadow").putLong("last", 0L).apply()
        lastSync = 0L
        idToken = id
        idExp = System.currentTimeMillis() + expiresIn * 1000
        error = ""
        saveUser(User(uid, email, refreshToken))
        syncNow()
    }

    private fun session(j: JSONObject) = startSession(
        j.optString("localId"),
        j.optString("email"),
        j.optString("refreshToken"),
        j.optString("idToken"),
        j.optString("expiresIn", "3600").toLongOrNull() ?: 3600,
    )

    suspend fun signIn(email: String, password: String) =
        session(authCall("signInWithPassword", JSONObject().put("email", email).put("password", password).put("returnSecureToken", true)))

    suspend fun signUp(email: String, password: String) =
        session(authCall("signUp", JSONObject().put("email", email).put("password", password).put("returnSecureToken", true)))

    suspend fun resetPassword(email: String) {
        authCall("sendOobCode", JSONObject().put("requestType", "PASSWORD_RESET").put("email", email))
    }

    /** 登出只清登入資訊，本機紀錄保留 */
    fun signOut() {
        idToken = ""
        error = ""
        sp.edit().remove("shadow").putLong("last", 0L).apply()
        lastSync = 0L
        saveUser(null)
    }

    // ---------- 同步 ----------

    fun syncNow() {
        timer?.cancel()
        timer = null
        timerAt = 0L
        if (!configured || user == null) return
        if (mutex.isLocked) {
            again = true
            return
        }
        scope.launch {
            mutex.withLock {
                syncing = true
                try {
                    runSync()
                    error = ""
                } catch (e: Exception) {
                    error = e.message ?: e.toString()
                } finally {
                    syncing = false
                }
            }
            if (again) {
                again = false
                schedule(2_000)
            }
        }
    }

    private fun schedule(delayMs: Long) {
        val at = System.currentTimeMillis() + delayMs
        if (timer?.isActive == true && timerAt <= at) return
        timer?.cancel()
        timerAt = at
        timer = scope.launch {
            delay(delayMs)
            timer = null
            syncNow()
        }
    }

    /** 本機資料有變：收藏、待看、紀錄 3 秒後同步；播放進度最多 30 秒上傳一次 */
    private fun changed(key: String) {
        if (applying || !configured || user == null) return
        if (key.startsWith("pos_")) schedule(maxOf(3_000L, 30_000L - (System.currentTimeMillis() - lastSync)))
        else schedule(3_000)
    }

    private suspend fun runSync() {
        val u = user ?: return
        val shadow = SyncCore.parse(sp.getString("shadow", ""))
        repeat(4) {
            val now = System.currentTimeMillis()
            val snap = Store.syncSnapshot()
            val before = snap.toJson()
            val local = SyncCore.stamp(snap, shadow, now)
            val r = http("GET", docUrl("users/${u.uid}"), auth = token())
            var remote = SyncCore.State()
            var updateTime: String? = null
            if (r.ok) {
                remote = SyncCore.parse(r.json.optJSONObject("fields")?.optJSONObject("json")?.optString("stringValue"))
                updateTime = r.json.optString("updateTime").ifEmpty { null }
            } else if (r.code != 404) {
                throw httpError(r)
            }
            val merged = SyncCore.merge(local, remote, now)
            if (updateTime == null || !SyncCore.equal(merged, remote)) {
                val query = if (updateTime != null) "?currentDocument.updateTime=" + URLEncoder.encode(updateTime, "UTF-8")
                else "?currentDocument.exists=false"
                val fields = JSONObject()
                    .put("json", JSONObject().put("stringValue", merged.toJson()))
                    .put("at", JSONObject().put("integerValue", now.toString()))
                val w = http("PATCH", docUrl("users/${u.uid}") + query, json(JSONObject().put("fields", fields)), token())
                // 別台裝置剛好同時寫入：重新讀一次再合併
                if (!w.ok && (w.status == "FAILED_PRECONDITION" || w.status == "ALREADY_EXISTS")) return@repeat
                if (!w.ok) throw httpError(w)
            }
            // 等網路的時候本機又改了（例如播放中存進度）：不要蓋掉，重來一次
            if (Store.syncSnapshot().toJson() != before) return@repeat
            if (user?.uid != u.uid) return
            applying = true
            try {
                Store.applySync(merged)
            } finally {
                applying = false
            }
            lastSync = System.currentTimeMillis()
            sp.edit().putString("shadow", merged.toJson()).putLong("last", lastSync).apply()
            return
        }
        throw IOException("同步衝突，稍後會再試")
    }

    // ---------- 電視配對 ----------

    /** 配對碼用的字（去掉容易看錯的 0 O 1 I） */
    private const val CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    const val PAIR_TTL_MS = 10 * 60_000L

    fun normalizeCode(s: String) = s.uppercase().filter { it in 'A'..'Z' || it in '0'..'9' }

    /** 顯示用：ABCD-2345 */
    fun prettyCode(code: String) = if (code.length == 8) code.substring(0, 4) + "-" + code.substring(4) else code

    /** 手機掃 QR Code 後打開的網址 */
    fun pairUri(code: String) = "aniplay://pair?c=$code"

    /** 手機／電腦端：把這個帳號的登入憑證交給電視（規則只允許寫一次、15 分鐘內有效） */
    suspend fun pairTv(input: String) {
        val code = normalizeCode(input)
        if (code.length != 8) throw IOException("配對碼是 8 個英數字")
        val u = user ?: throw IOException("請先登入")
        val auth = token()
        val fields = JSONObject()
            .put("token", JSONObject().put("stringValue", user?.refreshToken ?: u.refreshToken))
            .put("email", JSONObject().put("stringValue", u.email))
        val r = http(
            "PATCH",
            docUrl("pairings/$code") + "?currentDocument.exists=true&updateMask.fieldPaths=token&updateMask.fieldPaths=email",
            json(JSONObject().put("fields", fields)),
            auth,
        )
        if (!r.ok) throw IOException(if (r.code in listOf(400, 403, 404)) "配對碼錯誤、已經用過或已過期" else "配對失敗（${r.code}）")
    }

    class Pairing(val code: String, internal val anonId: String, val createdAt: Long)

    /** 電視端：匿名登入，建立一組配對碼 */
    suspend fun startPairing(): Pairing {
        val j = authCall("signUp", JSONObject().put("returnSecureToken", true))
        val anonId = j.optString("idToken")
        val anonUid = j.optString("localId")
        val rnd = SecureRandom()
        repeat(3) {
            val code = (1..8).map { CODE_CHARS[rnd.nextInt(CODE_CHARS.length)] }.joinToString("")
            val now = System.currentTimeMillis()
            val fields = JSONObject()
                .put("owner", JSONObject().put("stringValue", anonUid))
                .put("createdAt", JSONObject().put("integerValue", now.toString()))
            val r = http("PATCH", docUrl("pairings/$code") + "?currentDocument.exists=false", json(JSONObject().put("fields", fields)), anonId)
            if (r.ok) return Pairing(code, anonId, now)
            if (r.status != "ALREADY_EXISTS") throw httpError(r)
        }
        throw IOException("建立配對碼失敗，請重試")
    }

    /** 電視端：看手機送來了沒；送來了就登入那個帳號，回傳 true */
    suspend fun checkPairing(p: Pairing): Boolean {
        val r = http("GET", docUrl("pairings/${p.code}"), auth = p.anonId)
        if (!r.ok) return false
        val f = r.json.optJSONObject("fields") ?: return false
        val rt = f.optJSONObject("token")?.optString("stringValue").orEmpty()
        if (rt.isEmpty()) return false
        val email = f.optJSONObject("email")?.optString("stringValue").orEmpty()
        cancelPairing(p)
        val t = try {
            refresh(rt)
        } catch (e: AuthExpired) {
            throw IOException("對方的登入已失效，請在手機上重新登入後再配對")
        }
        startSession(t.uid, email, t.refreshToken, t.idToken, t.expiresIn)
        return true
    }

    /** 電視端：配對碼用完或過期，刪掉文件和匿名帳號 */
    suspend fun cancelPairing(p: Pairing) {
        runCatching { http("DELETE", docUrl("pairings/${p.code}"), auth = p.anonId) }
        runCatching { authCall("delete", JSONObject().put("idToken", p.anonId)) }
    }
}
