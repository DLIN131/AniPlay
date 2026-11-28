package com.aniplay.core.net

import org.json.JSONArray
import org.json.JSONObject

/**
 * 雲端同步的合併規則：跟電腦版 desktop/src/sync-core.js 是同一套，改一邊要一起改。
 *
 * 格式（雲端和本機「上次同步結果」都一樣，存成 JSON 字串）：
 *   fav / later：{ "<id>": { a: 作品, t, o } }
 *   hist：{ "<id>": { a, s: 線路, e: 集, en: 集名, fin: 已看完, dis: 已移除, t, o } }
 *   pos：{ "<id>_<線路>_<集>": { p: 秒, d: 片長秒, t } }
 *   del：{ "<分類>:<key>": 刪除時間 }（墓碑，90 天後清掉）
 * t＝最後修改時間（新的贏），o＝排序時間（大的排前面）。
 * 本機不記時間：每次同步跟上次結果比對，沒變的沿用舊時間，有變的算現在改的，不見的記墓碑。
 */
object SyncCore {
    val CATS = listOf("fav", "later", "hist", "pos")
    const val MAX_HISTORY = 300
    private const val TOMBSTONE_MS = 90L * 86_400_000L

    class State {
        val cats: Map<String, LinkedHashMap<String, JSONObject>> = CATS.associateWith { LinkedHashMap() }
        val del = LinkedHashMap<String, Long>()

        operator fun get(cat: String): LinkedHashMap<String, JSONObject> = cats.getValue(cat)

        fun toJson(): String {
            val o = JSONObject().put("v", 1)
            for (c in CATS) {
                val m = JSONObject()
                for ((k, v) in get(c)) m.put(k, v)
                o.put(c, m)
            }
            val d = JSONObject()
            for ((k, t) in del) d.put(k, t)
            o.put("del", d)
            return o.toString()
        }
    }

    fun parse(json: String?): State {
        val s = State()
        val o = runCatching { JSONObject(json.orEmpty()) }.getOrNull() ?: return s
        for (c in CATS) {
            val m = o.optJSONObject(c) ?: continue
            for (k in m.keys()) m.optJSONObject(k)?.let { s[c][k] = it }
        }
        o.optJSONObject("del")?.let { m -> for (k in m.keys()) s.del[k] = m.optLong(k) }
        return s
    }

    private fun copy(o: JSONObject) = JSONObject(o.toString())

    /** 內容一樣（不看時間）：收藏和待看只看有沒有，紀錄看集數和狀態，進度看秒數 */
    private fun same(cat: String, x: JSONObject, y: JSONObject): Boolean = when (cat) {
        "hist" -> x.optInt("s") == y.optInt("s") && x.optInt("e") == y.optInt("e") && x.optString("en") == y.optString("en") &&
            x.optBoolean("fin") == y.optBoolean("fin") && x.optBoolean("dis") == y.optBoolean("dis")
        "pos" -> x.optLong("p") == y.optLong("p") && x.optLong("d") == y.optLong("d")
        else -> true
    }

    /** 換了集數（或剛加入）才算「最近看的」，只是標記看完／移除不改排序 */
    private fun moved(cat: String, x: JSONObject, y: JSONObject?): Boolean =
        y == null || (cat == "hist" && (x.optInt("s") != y.optInt("s") || x.optInt("e") != y.optInt("e")))

    /** 本機資料（每一筆帶 i＝在清單裡的位置）加上時間 */
    fun stamp(local: State, shadow: State, now: Long): State {
        val out = State()
        out.del.putAll(shadow.del)
        for (cat in CATS) {
            val l = local[cat]
            val s = shadow[cat]
            for ((k, item) in l) {
                val i = item.optLong("i", 0L)
                val x = copy(item).apply { remove("i") }
                val old = s[k]
                if (old != null && same(cat, x, old)) {
                    out[cat][k] = copy(old)
                } else {
                    val t = now - i
                    x.put("t", t)
                    if (cat != "pos") x.put("o", if (moved(cat, x, old)) t else old!!.optLong("o", t))
                    out[cat][k] = x
                }
            }
            for (k in s.keys) {
                if (k !in l) {
                    val dk = "$cat:$k"
                    out.del[dk] = maxOf(out.del[dk] ?: 0L, now)
                }
            }
        }
        return out
    }

    /** 兩份帶時間的資料合併：同一筆取 t 比較新的；刪除時間比最後修改還晚就刪掉 */
    fun merge(a: State, b: State, now: Long): State {
        val out = State()
        for (src in listOf(a.del, b.del)) {
            for ((k, t) in src) if (now - t < TOMBSTONE_MS && t > (out.del[k] ?: 0L)) out.del[k] = t
        }
        for (cat in CATS) {
            val ma = a[cat]
            val mb = b[cat]
            for (k in LinkedHashSet(ma.keys + mb.keys)) {
                val xa = ma[k]
                val xb = mb[k]
                val x = if (xa != null && xb != null) (if (xb.optLong("t") > xa.optLong("t")) xb else xa) else xa ?: xb!!
                if ((out.del["$cat:$k"] ?: 0L) >= x.optLong("t")) continue
                out[cat][k] = x
            }
        }
        val hist = out["hist"]
        ordered(hist).drop(MAX_HISTORY).forEach { hist.remove(it.first) }
        out["pos"].keys.filter { it.substringBefore('_') !in hist }.forEach { out["pos"].remove(it) }
        return out
    }

    /** 依排序時間由新到舊 */
    fun ordered(map: Map<String, JSONObject>): List<Pair<String, JSONObject>> =
        map.entries.map { it.key to it.value }.sortedByDescending { it.second.optLong("o") }

    /** 內容是否相同（決定要不要上傳） */
    fun equal(a: State, b: State): Boolean {
        for (c in CATS) if (stable(a[c]) != stable(b[c])) return false
        return stable(a.del) == stable(b.del)
    }

    /** 鍵排序後的字串：欄位順序不同也能比 */
    private fun stable(v: Any?): String = when (v) {
        null, JSONObject.NULL -> "null"
        is JSONObject -> v.keys().asSequence().sorted().joinToString(",", "{", "}") { JSONObject.quote(it) + ":" + stable(v.opt(it)) }
        is Map<*, *> -> v.entries.map { it.key.toString() to it.value }.sortedBy { it.first }
            .joinToString(",", "{", "}") { (k, x) -> JSONObject.quote(k) + ":" + stable(x) }
        is JSONArray -> (0 until v.length()).joinToString(",", "[", "]") { stable(v.opt(it)) }
        is String -> JSONObject.quote(v)
        is Number -> v.toDouble().let { d -> if (d == Math.floor(d) && !d.isInfinite()) d.toLong().toString() else d.toString() }
        else -> v.toString()
    }
}
