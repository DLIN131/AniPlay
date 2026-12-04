package com.aniplay.core.net

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 追番有新集：觀看紀錄裡「看完最後一集」（finished）的連載，網站之後出了新集，
 * 就回到首頁「繼續觀看」最前面並標出「有 N 集新的」（Store.continueList / newEpisodeCount）。
 *
 * 要查的作品：看完的、沒被移除的，而且是本季時間表上的，或當時的角標是「更新至…」（連載中）；
 * 最多查最近 30 部，同時 4 個請求，重新抓作品資料比對那條線路的集數。30 分鐘內查過就不再查。
 */
object NewEpisodes {
    private const val INTERVAL_MS = 30 * 60_000L
    private const val MAX_CHECK = 30
    private const val PARALLEL = 4

    @Volatile private var lastCheck = 0L
    private val running = AtomicBoolean(false)

    suspend fun check(force: Boolean = false) {
        if (!force && System.currentTimeMillis() - lastCheck < INTERVAL_MS) return
        if (!running.compareAndSet(false, true)) return
        try {
            val history = withContext(Dispatchers.Main) { Store.history.toList() }
            val airing = runCatching { Api.week(fresh = true) }.getOrNull()
                ?.flatMap { it.items }?.mapTo(HashSet()) { it.id }.orEmpty()
            val candidates = history
                .filter { it.finished && !it.dismissed && (it.anime.id in airing || "更新" in it.anime.remarks) }
                .take(MAX_CHECK)
            val gate = Semaphore(PARALLEL)
            val details = coroutineScope {
                candidates.map { h -> async { gate.withPermit { runCatching { Api.detail(h.anime.id, fresh = true) }.getOrNull() } } }
                    .awaitAll()
                    .filterNotNull()
            }
            withContext(Dispatchers.Main) { details.forEach(Store::noteEpisodes) }
            lastCheck = System.currentTimeMillis()
        } finally {
            running.set(false)
        }
    }
}
