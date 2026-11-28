package com.aniplay.core.net

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.mutableStateListOf
import org.json.JSONArray
import org.json.JSONObject

/**
 * 觀看紀錄裡的一筆：看到哪條線路的哪一集。
 * finished＝最後一集已經看完、dismissed＝使用者從「繼續觀看」移除，兩種都不再出現在「繼續觀看」（觀看紀錄保留）
 */
data class HistoryItem(
    val anime: Anime,
    val source: Int,
    val episode: Int,
    val episodeName: String,
    val finished: Boolean = false,
    val dismissed: Boolean = false,
)

/** 本機的收藏、待看清單、觀看紀錄、播放進度（不登入網站帳號，全部存在裝置上） */
object Store {
    private const val MAX_HISTORY = 300
    private lateinit var sp: SharedPreferences

    val favorites = mutableStateListOf<Anime>()
    /** 待看清單：想看但還沒開始看的作品，新加的在前面 */
    val watchLater = mutableStateListOf<Anime>()
    val history = mutableStateListOf<HistoryItem>()
    val searchWords = mutableStateListOf<String>()

    /** 收藏、待看、紀錄、進度有變時通知雲端同步（key：favorites / watch_later / history / pos_…） */
    var onChange: ((String) -> Unit)? = null
    private fun changed(key: String) = onChange?.invoke(key)

    fun init(context: Context) {
        if (::sp.isInitialized) return
        sp = context.getSharedPreferences("store", Context.MODE_PRIVATE)
        favorites.addAll(loadAnimes(sp.getString("favorites", "[]")!!))
        watchLater.addAll(loadAnimes(sp.getString("watch_later", "[]")!!))
        history.addAll(loadHistory())
        searchWords.addAll(sp.getString("search_words", "").orEmpty().split('\n').filter { it.isNotBlank() })
    }

    // ---------- 搜尋紀錄 ----------

    fun addSearchWord(word: String) {
        searchWords.remove(word)
        searchWords.add(0, word)
        while (searchWords.size > 20) searchWords.removeAt(searchWords.lastIndex)
        sp.edit().putString("search_words", searchWords.joinToString("\n")).apply()
    }

    fun clearSearchWords() {
        searchWords.clear()
        sp.edit().remove("search_words").apply()
    }

    // ---------- 收藏 ----------

    fun isFavorite(id: Int) = favorites.any { it.id == id }

    fun toggleFavorite(a: Anime) {
        if (!favorites.removeAll { it.id == a.id }) favorites.add(0, a)
        sp.edit().putString("favorites", saveAnimes(favorites)).apply()
        changed("favorites")
    }

    // ---------- 待看清單 ----------

    fun isWatchLater(id: Int) = watchLater.any { it.id == id }

    fun toggleWatchLater(a: Anime) {
        if (!watchLater.removeAll { it.id == a.id }) watchLater.add(0, a)
        sp.edit().putString("watch_later", saveAnimes(watchLater)).apply()
        changed("watch_later")
    }

    // ---------- 觀看紀錄 ----------

    fun lastWatched(id: Int) = history.firstOrNull { it.anime.id == id }

    fun addHistory(item: HistoryItem) {
        history.removeAll { it.anime.id == item.anime.id }
        history.add(0, item)
        while (history.size > MAX_HISTORY) history.removeAt(history.lastIndex)
        saveHistory()
        changed("history")
    }

    /** 看完最後一集時標記；重新播放任何一集（addHistory）就會變回未看完 */
    fun setFinished(id: Int, finished: Boolean) {
        val i = history.indexOfFirst { it.anime.id == id }
        if (i < 0 || history[i].finished == finished) return
        history[i] = history[i].copy(finished = finished)
        saveHistory()
        changed("history")
    }

    /** 從「繼續觀看」移除（觀看紀錄保留）；重新播放任何一集就會回來 */
    fun setDismissed(id: Int) {
        val i = history.indexOfFirst { it.anime.id == id }
        if (i < 0 || history[i].dismissed) return
        history[i] = history[i].copy(dismissed = true)
        saveHistory()
        changed("history")
    }

    /** 首頁「繼續觀看」要顯示的 */
    fun continueList() = history.filter { !it.finished && !it.dismissed }

    fun removeHistory(id: Int) {
        history.removeAll { it.anime.id == id }
        saveHistory()
        changed("history")
    }

    // ---------- 批量管理（收藏／待看／觀看紀錄的「多選」） ----------

    /** 一次加很多部到收藏（從待看、觀看紀錄），已經收藏的略過；回傳實際加了幾部 */
    fun addFavorites(list: List<Anime>): Int {
        val have = favorites.map { it.id }.toMutableSet()
        val add = list.filter { have.add(it.id) }
        if (add.isEmpty()) return 0
        favorites.addAll(0, add)
        sp.edit().putString("favorites", saveAnimes(favorites)).apply()
        changed("favorites")
        return add.size
    }

    fun removeFavorites(ids: Set<Int>) {
        if (!favorites.removeAll { it.id in ids }) return
        sp.edit().putString("favorites", saveAnimes(favorites)).apply()
        changed("favorites")
    }

    fun removeWatchLater(ids: Set<Int>) {
        if (!watchLater.removeAll { it.id in ids }) return
        sp.edit().putString("watch_later", saveAnimes(watchLater)).apply()
        changed("watch_later")
    }

    /** 觀看紀錄連播放進度一起刪 */
    fun removeHistory(ids: Set<Int>) {
        if (!history.removeAll { it.anime.id in ids }) return
        saveHistory()
        sp.edit().apply {
            sp.all.keys
                .filter { (it.startsWith("pos_") || it.startsWith("posd_")) && it.substringAfter('_').substringBefore('_').toIntOrNull() in ids }
                .forEach(::remove)
        }.apply()
        changed("history")
    }

    fun clearHistory() {
        history.clear()
        sp.edit().apply {
            sp.all.keys.filter { it.startsWith("pos_") || it.startsWith("posd_") }.forEach(::remove)
            remove("history")
        }.apply()
        changed("history")
    }

    // ---------- 播放進度（毫秒，看完就清掉；posd_ 是片長，同步給電腦版顯示進度條） ----------

    private fun posKey(id: Int, source: Int, episode: Int) = "pos_${id}_${source}_$episode"

    fun position(id: Int, source: Int, episode: Int) = sp.getLong(posKey(id, source, episode), 0L)

    fun savePosition(id: Int, source: Int, episode: Int, ms: Long, durationMs: Long = 0L) {
        val k = posKey(id, source, episode)
        val d = "posd_" + k.removePrefix("pos_")
        val old = sp.getLong(k, 0L)
        sp.edit().apply {
            if (ms > 0) putLong(k, ms) else remove(k).remove(d)
            if (ms > 0 && durationMs > 0) putLong(d, durationMs)
        }.apply()
        if (old / 1000 != ms / 1000) changed(k)
    }

    // ---------- 雲端同步（合併規則見 SyncCore） ----------

    /** 本機資料轉成同步格式（每一筆帶 i＝在清單裡的位置，越前面越新） */
    fun syncSnapshot(): SyncCore.State {
        val s = SyncCore.State()
        favorites.forEachIndexed { i, a -> s["fav"].getOrPut(a.id.toString()) { JSONObject().put("a", animeJson(a)).put("i", i) } }
        watchLater.forEachIndexed { i, a -> s["later"].getOrPut(a.id.toString()) { JSONObject().put("a", animeJson(a)).put("i", i) } }
        history.forEachIndexed { i, h ->
            s["hist"].getOrPut(h.anime.id.toString()) {
                JSONObject().put("a", animeJson(h.anime)).put("s", h.source).put("e", h.episode).put("en", h.episodeName)
                    .put("fin", h.finished).put("dis", h.dismissed).put("i", i)
            }
        }
        for ((k, v) in sp.all) {
            if (!k.startsWith("pos_")) continue
            val ms = (v as? Long) ?: continue
            if (ms < 1000) continue
            val key = k.removePrefix("pos_")
            s["pos"][key] = JSONObject().put("p", ms / 1000).put("d", sp.getLong("posd_$key", 0L) / 1000)
        }
        return s
    }

    /** 合併結果寫回本機（本機已經有的作品沿用本機的資料）。要在主執行緒呼叫；回傳有沒有改到東西 */
    fun applySync(m: SyncCore.State): Boolean {
        fun animeOf(x: JSONObject): Anime? = x.optJSONObject("a")?.let { runCatching { parseAnime(it) }.getOrNull() }
        fun animeList(cat: String, current: List<Anime>): List<Anime> {
            val old = current.associateBy { it.id }
            return SyncCore.ordered(m[cat]).mapNotNull { (k, x) ->
                val id = k.toIntOrNull() ?: return@mapNotNull null
                old[id] ?: animeOf(x)
            }
        }
        var changed = false
        val fav = animeList("fav", favorites)
        if (fav != favorites.toList()) {
            favorites.clear()
            favorites.addAll(fav)
            sp.edit().putString("favorites", saveAnimes(favorites)).apply()
            changed = true
        }
        val later = animeList("later", watchLater)
        if (later != watchLater.toList()) {
            watchLater.clear()
            watchLater.addAll(later)
            sp.edit().putString("watch_later", saveAnimes(watchLater)).apply()
            changed = true
        }
        val oldHist = history.associateBy { it.anime.id }
        val hist = SyncCore.ordered(m["hist"]).mapNotNull { (k, x) ->
            val id = k.toIntOrNull() ?: return@mapNotNull null
            val anime = oldHist[id]?.anime ?: animeOf(x) ?: return@mapNotNull null
            HistoryItem(anime, x.optInt("s"), x.optInt("e"), x.optString("en"), x.optBoolean("fin"), x.optBoolean("dis"))
        }
        if (hist != history.toList()) {
            history.clear()
            history.addAll(hist)
            saveHistory()
            changed = true
        }
        val pos = m["pos"]
        val e = sp.edit()
        for (k in sp.all.keys) {
            val key = k.removePrefix("pos_")
            if (k.startsWith("pos_") && key !in pos) {
                e.remove(k).remove("posd_$key")
                changed = true
            }
        }
        for ((key, x) in pos) {
            val ms = x.optLong("p") * 1000
            if (sp.getLong("pos_$key", -1L) / 1000 != ms / 1000) {
                e.putLong("pos_$key", ms)
                changed = true
            }
            val d = x.optLong("d") * 1000
            if (d > 0) e.putLong("posd_$key", d)
        }
        e.apply()
        return changed
    }

    // ---------- JSON ----------

    private fun animeJson(a: Anime) = JSONObject()
        .put("id", a.id).put("name", a.name).put("cover", a.cover)
        .put("remarks", a.remarks).put("year", a.year).put("score", a.score)

    private fun parseAnime(o: JSONObject) = Anime(
        id = o.getInt("id"),
        name = o.optString("name"),
        cover = o.optString("cover"),
        remarks = o.optString("remarks"),
        year = o.optString("year"),
        score = o.optString("score"),
    )

    private fun loadAnimes(s: String): List<Anime> = runCatching {
        val arr = JSONArray(s)
        List(arr.length()) { parseAnime(arr.getJSONObject(it)) }
    }.getOrDefault(emptyList())

    private fun saveAnimes(list: List<Anime>) = JSONArray().apply { list.forEach { put(animeJson(it)) } }.toString()

    private fun loadHistory(): List<HistoryItem> = runCatching {
        val arr = JSONArray(sp.getString("history", "[]"))
        List(arr.length()) {
            val o = arr.getJSONObject(it)
            HistoryItem(parseAnime(o), o.optInt("source"), o.optInt("episode"), o.optString("episodeName"), o.optBoolean("finished"), o.optBoolean("dismissed"))
        }
    }.getOrDefault(emptyList())

    private fun saveHistory() {
        val arr = JSONArray()
        history.forEach {
            arr.put(
                animeJson(it.anime)
                    .put("source", it.source)
                    .put("episode", it.episode)
                    .put("episodeName", it.episodeName)
                    .put("finished", it.finished)
                    .put("dismissed", it.dismissed)
            )
        }
        sp.edit().putString("history", arr.toString()).apply()
    }
}
