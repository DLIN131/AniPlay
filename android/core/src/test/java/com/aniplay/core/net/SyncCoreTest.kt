package com.aniplay.core.net

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 合併規則要跟電腦版 sync-core.js 一樣（情境同 desktop 的測試） */
class SyncCoreTest {
    private fun anime(id: Int) = JSONObject().put("id", id).put("name", "名稱/$id").put("cover", "https://x/y.jpg")
        .put("remarks", "更新至03集").put("year", "2024").put("score", "8.5")

    private fun item(id: Int, i: Int) = JSONObject().put("a", anime(id)).put("i", i)
    private fun hist(id: Int, e: Int, i: Int, fin: Boolean = false, dis: Boolean = false) =
        JSONObject().put("a", anime(id)).put("s", 0).put("e", e).put("en", "%02d".format(e + 1)).put("fin", fin).put("dis", dis).put("i", i)

    private fun state(build: SyncCore.State.() -> Unit) = SyncCore.State().apply(build)

    /** 電腦版（JS）寫出來的雲端資料 */
    private val fromDesktop = """{"v":1,"fav":{"1":{"a":{"id":1,"name":"名稱/1","cover":"https://x/y.jpg","remarks":"更新至03集","year":"2024","score":"8.5"},"t":1795800000000,"o":1795800000000},"2":{"a":{"id":2,"name":"名稱/2","cover":"https://x/y.jpg","remarks":"更新至03集","year":"2024","score":"8.5"},"t":1795799999999,"o":1795799999999}},"later":{"5":{"a":{"id":5,"name":"名稱/5","cover":"https://x/y.jpg","remarks":"更新至03集","year":"2024","score":"8.5"},"t":1795800000000,"o":1795800000000}},"hist":{"10":{"a":{"id":10,"name":"名稱/10","cover":"https://x/y.jpg","remarks":"更新至03集","year":"2024","score":"8.5"},"s":0,"e":3,"en":"04","fin":false,"dis":true,"t":1795800000000,"o":1795800000000}},"pos":{"10_0_3":{"p":754,"d":1420,"t":1795800000000}},"del":{"fav:7":1795799999000}}"""

    @Test
    fun readsDesktopDataWithoutRewriting() {
        val remote = SyncCore.parse(fromDesktop)
        val now = 1795800100000L
        // 本機跟雲端一樣（剛同步完）
        val local = state {
            this["fav"]["1"] = item(1, 0)
            this["fav"]["2"] = item(2, 1)
            this["later"]["5"] = item(5, 0)
            this["hist"]["10"] = hist(10, 3, 0, dis = true)
            this["pos"]["10_0_3"] = JSONObject().put("p", 754).put("d", 1420)
        }
        val stamped = SyncCore.stamp(local, remote, now)
        assertEquals(1795799999999L, stamped["fav"]["2"]!!.getLong("t"))
        assertTrue(stamped.del.isEmpty() || stamped.del.keys == setOf("fav:7"))
        val merged = SyncCore.merge(stamped, remote, now)
        assertTrue("沒有改東西就不該上傳", SyncCore.equal(merged, remote))
        assertEquals(listOf("1", "2"), SyncCore.ordered(merged["fav"]).map { it.first })
        // 存成字串再讀回來一樣
        assertTrue(SyncCore.equal(SyncCore.parse(merged.toJson()), remote))
    }

    @Test
    fun twoDevices() {
        var now = 1_000_000L
        val d1 = state {
            this["fav"]["1"] = item(1, 0)
            this["fav"]["2"] = item(2, 1)
            this["hist"]["10"] = hist(10, 3, 0)
            this["pos"]["10_0_3"] = JSONObject().put("p", 100).put("d", 1400)
        }
        var cloud = SyncCore.merge(SyncCore.stamp(d1, SyncCore.State(), now), SyncCore.State(), now)
        var shadow1 = cloud

        now += 1000
        val d2 = state {
            this["fav"]["3"] = item(3, 0)
            this["later"]["5"] = item(5, 0)
            this["hist"]["10"] = hist(10, 5, 0)
        }
        cloud = SyncCore.merge(SyncCore.stamp(d2, SyncCore.State(), now), cloud, now)
        var shadow2 = cloud
        assertEquals(setOf("1", "2", "3"), cloud["fav"].keys)
        assertEquals(5, cloud["hist"]["10"]!!.getInt("e"))
        assertNotNull(cloud["pos"]["10_0_3"])

        // 裝置 1 刪掉收藏 2
        now += 1000
        val d1b = state {
            this["fav"]["1"] = item(1, 0)
            this["hist"]["10"] = hist(10, 3, 0)
            this["pos"]["10_0_3"] = JSONObject().put("p", 100).put("d", 1400)
        }
        val s1 = SyncCore.stamp(d1b, shadow1, now)
        assertEquals(now, s1.del["fav:2"])
        cloud = SyncCore.merge(s1, cloud, now)
        assertNull(cloud["fav"]["2"])
        assertEquals("沒改過的舊紀錄不能蓋掉別台比較新的", 5, cloud["hist"]["10"]!!.getInt("e"))
        shadow1 = cloud

        // 裝置 2 還有收藏 2（沒看到刪除）：不能復活
        now += 1000
        val d2b = state {
            this["fav"]["2"] = item(2, 0)
            this["fav"]["3"] = item(3, 1)
            this["fav"]["1"] = item(1, 2)
            this["later"]["5"] = item(5, 0)
            this["hist"]["10"] = hist(10, 5, 0)
        }
        cloud = SyncCore.merge(SyncCore.stamp(d2b, shadow2, now), cloud, now)
        assertNull(cloud["fav"]["2"])
        shadow2 = cloud

        // 收到刪除之後再加回來：會回來
        now += 1000
        cloud = SyncCore.merge(SyncCore.stamp(d2b, shadow2, now), cloud, now)
        assertNotNull(cloud["fav"]["2"])

        // 標記看完：改 t 不改排序
        now += 1000
        val o = cloud["hist"]["10"]!!.getLong("o")
        val fin = SyncCore.stamp(state { this["hist"]["10"] = hist(10, 5, 0, fin = true) }, cloud, now)
        assertEquals(o, fin["hist"]["10"]!!.getLong("o"))
        assertEquals(now, fin["hist"]["10"]!!.getLong("t"))

        // 清除紀錄：進度一起清
        val cleared = SyncCore.merge(
            SyncCore.stamp(state { this["pos"]["10_0_3"] = JSONObject().put("p", 5).put("d", 0) }, cloud, now), cloud, now,
        )
        assertNull(cleared["hist"]["10"])
        assertNull(cleared["pos"]["10_0_3"])
        assertFalse(SyncCore.equal(cleared, cloud))
    }

    @Test
    fun historyCapAndTombstonePrune() {
        val now = 5_000_000_000L
        val big = state { for (i in 0 until 320) this["hist"][(i + 1).toString()] = hist(i + 1, 0, i) }
        val m = SyncCore.merge(SyncCore.stamp(big, SyncCore.State(), now), SyncCore.State(), now)
        assertEquals(300, m["hist"].size)
        assertNotNull(m["hist"]["1"])
        assertNull(m["hist"]["320"])

        val old = SyncCore.State().apply { del["fav:9"] = now - 91L * 86_400_000L }
        assertNull(SyncCore.merge(old, SyncCore.State(), now).del["fav:9"])
    }
}
