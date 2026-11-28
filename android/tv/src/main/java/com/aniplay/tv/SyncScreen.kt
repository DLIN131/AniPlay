package com.aniplay.tv

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.Text
import com.aniplay.core.net.Cloud
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val ErrorColor = Color(0xFFFFB3C6)

/** QR Code 轉成圖片（一格一像素，顯示時放大、不模糊） */
private fun qrBitmap(text: String): ImageBitmap {
    val m = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 2))
    val w = m.width
    val h = m.height
    val px = IntArray(w * h) { if (m[it % w, it / w]) 0xFF000000.toInt() else 0xFFFFFFFF.toInt() }
    return Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888).asImageBitmap()
}

/** 帳號同步：沒登入顯示 QR Code 和配對碼，用已登入的手機（或電腦）配對；登入後顯示同步狀態 */
@Composable
fun SyncScreen() {
    Column(
        Modifier
            .fillMaxSize()
            .padding(horizontal = 48.dp, vertical = 32.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text("帳號同步", fontSize = 28.sp, fontWeight = FontWeight.Bold)
        val u = Cloud.user
        when {
            !Cloud.configured -> Text("這個版本還沒設定雲端同步。", color = Gray, fontSize = 18.sp)
            u == null -> PairingPanel()
            else -> SignedInPanel(u.email)
        }
    }
}

@Composable
private fun SignedInPanel(email: String) {
    var confirmOut by remember { mutableStateOf(false) }
    Text("已登入：$email", fontSize = 20.sp, fontWeight = FontWeight.Bold)
    Text(
        when {
            Cloud.syncing -> "同步中…"
            Cloud.error.isNotEmpty() -> "同步失敗：${Cloud.error}"
            Cloud.lastSync > 0 -> "上次同步：" + SimpleDateFormat("yyyy/MM/dd HH:mm:ss", Locale.TAIWAN).format(Date(Cloud.lastSync))
            else -> "尚未同步"
        },
        color = if (Cloud.error.isNotEmpty()) ErrorColor else Gray,
        fontSize = 16.sp,
    )
    Text("收藏、待看清單、觀看紀錄和播放進度會和手機、電腦自動同步。", color = Gray, fontSize = 16.sp)
    Spacer(Modifier.height(8.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        TvButton(onClick = { Cloud.syncNow() }) { Text("立即同步") }
        TvButton(onClick = {
            if (confirmOut) {
                confirmOut = false
                Cloud.signOut()
            } else {
                confirmOut = true
            }
        }) { Text(if (confirmOut) "再按一次確定登出" else "登出") }
    }
    if (confirmOut) Text("登出後這台電視的紀錄會保留，只是不再同步。", color = Gray, fontSize = 14.sp)
}

@Composable
private fun PairingPanel() {
    var pairing by remember { mutableStateOf<Cloud.Pairing?>(null) }
    var error by remember { mutableStateOf("") }
    var round by remember { mutableIntStateOf(0) }

    // 建立配對碼 → 每 2 秒看手機送來了沒；10 分鐘沒用就換一組。離開這頁時刪掉配對碼
    LaunchedEffect(round) {
        error = ""
        pairing = null
        var current: Cloud.Pairing? = null
        try {
            while (true) {
                val p = Cloud.startPairing()
                current = p
                pairing = p
                while (System.currentTimeMillis() - p.createdAt < Cloud.PAIR_TTL_MS) {
                    delay(2_000)
                    if (runCatching { Cloud.checkPairing(p) }.getOrElse { e -> error = e.message.orEmpty(); false }) {
                        current = null
                        return@LaunchedEffect
                    }
                }
                Cloud.cancelPairing(p)
                current = null
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.message ?: e.toString()
        } finally {
            current?.let { p -> withContext(NonCancellable) { Cloud.cancelPairing(p) } }
        }
    }

    Text("用已登入 AniPlay 的手機掃描 QR Code，或在手機／電腦版的「帳號同步」輸入配對碼。", color = Gray, fontSize = 18.sp)
    Row(horizontalArrangement = Arrangement.spacedBy(36.dp), verticalAlignment = Alignment.CenterVertically) {
        val p = pairing
        Box(
            Modifier
                .size(240.dp)
                .background(Color.White, RoundedCornerShape(12.dp))
                .padding(8.dp),
            contentAlignment = Alignment.Center,
        ) {
            if (p != null) {
                val qr = remember(p.code) { qrBitmap(Cloud.pairUri(p.code)) }
                Image(qr, contentDescription = "配對 QR Code", filterQuality = FilterQuality.None, modifier = Modifier.fillMaxSize())
            } else {
                Text(if (error.isEmpty()) "產生中…" else "", color = Color.Black)
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("配對碼", color = Gray, fontSize = 16.sp)
            Text(
                p?.let { Cloud.prettyCode(it.code) } ?: "────-────",
                fontSize = 44.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Monospace,
                letterSpacing = 4.sp,
                color = Accent,
            )
            Text("手機上按「允許」後，電視幾秒內就會登入同一個帳號。", color = Gray, fontSize = 15.sp)
            Text("手機還沒有帳號：在手機版「我的 → 雲端同步」用 Email 註冊。", color = Gray, fontSize = 15.sp)
            if (error.isNotEmpty()) Text(error, color = ErrorColor, fontSize = 15.sp)
            Spacer(Modifier.width(1.dp))
            TvButton(onClick = { round++ }) { Text(if (error.isNotEmpty()) "重試" else "換一組配對碼") }
        }
    }
}
