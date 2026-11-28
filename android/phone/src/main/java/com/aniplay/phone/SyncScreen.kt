package com.aniplay.phone

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.aniplay.core.net.Cloud
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val ErrorColor = Color(0xFFFFB3C6)

/** 「我的」頁上方的帳號同步入口 */
@Composable
fun SyncBanner(onClick: () -> Unit) {
    val u = Cloud.user
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp)
            .background(CardBg, RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text("雲端同步", fontWeight = FontWeight.Bold, fontSize = 15.sp)
            Text(
                when {
                    !Cloud.configured -> "這個版本還沒設定雲端同步"
                    u == null -> "登入後收藏和紀錄會在手機、電視、電腦之間同步"
                    Cloud.error.isNotEmpty() -> "同步失敗：${Cloud.error}"
                    else -> "已登入 ${u.email}"
                },
                color = if (u != null && Cloud.error.isNotEmpty()) ErrorColor else Gray,
                fontSize = 13.sp,
            )
        }
        Text("›", color = Gray, fontSize = 22.sp)
    }
}

/** 帳號同步：登入／註冊、同步狀態、讓電視登入（pairCode：從電視的 QR Code 打開時帶進來的配對碼） */
@Composable
fun SyncScreen(pairCode: String?) {
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    var email by rememberSaveable { mutableStateOf("") }
    var password by rememberSaveable { mutableStateOf("") }
    var code by rememberSaveable { mutableStateOf(pairCode?.let { Cloud.prettyCode(Cloud.normalizeCode(it)) }.orEmpty()) }
    var msg by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var confirmPair by remember { mutableStateOf(pairCode != null) }
    var confirmOut by remember { mutableStateOf(false) }

    fun run(label: String, block: suspend () -> String) {
        if (busy) return
        busy = true
        msg = label
        scope.launch {
            msg = runCatching { block() }.getOrElse { it.message ?: it.toString() }
            busy = false
        }
    }

    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedBorderColor = Accent,
        cursorColor = Accent,
        focusedLabelColor = Accent,
    )

    Surface(Modifier.fillMaxSize(), color = Bg) {
        Column(Modifier.fillMaxSize()) {
            TopTitle("帳號同步", onBack = nav.back)
            Column(
                Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .imePadding()
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                val u = Cloud.user
                when {
                    !Cloud.configured -> Text("這個版本還沒設定雲端同步。", color = Gray)
                    u == null -> {
                        Text("登入後，收藏、待看清單、觀看紀錄和播放進度會在手機、電視、電腦之間自動同步。")
                        Text("第一次登入時，這支手機現有的紀錄會和帳號裡的合併，不會被蓋掉。", color = Gray, fontSize = 13.sp)
                        if (pairCode != null) Text("要讓電視登入，請先在這裡登入帳號。", color = ErrorColor, fontSize = 13.sp)
                        OutlinedTextField(
                            value = email,
                            onValueChange = { email = it },
                            label = { Text("Email") },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                            colors = fieldColors,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        OutlinedTextField(
                            value = password,
                            onValueChange = { password = it },
                            label = { Text("密碼（至少 6 個字元）") },
                            singleLine = true,
                            visualTransformation = PasswordVisualTransformation(),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                            colors = fieldColors,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Button(
                                onClick = { run("登入中…") { Cloud.signIn(email.trim(), password); password = ""; "" } },
                                enabled = !busy,
                                colors = ButtonDefaults.buttonColors(containerColor = Accent),
                            ) { Text("登入") }
                            OutlinedButton(onClick = { run("註冊中…") { Cloud.signUp(email.trim(), password); password = ""; "" } }, enabled = !busy) {
                                Text("註冊新帳號")
                            }
                        }
                        TextButton(onClick = {
                            if (email.isBlank()) msg = "先在上面填 Email，再按忘記密碼"
                            else run("寄送中…") { Cloud.resetPassword(email.trim()); "重設密碼的信已寄到 ${email.trim()}" }
                        }) { Text("忘記密碼", color = Gray) }
                    }
                    else -> {
                        Text("已登入：${u.email}", fontWeight = FontWeight.Bold)
                        Text(
                            when {
                                Cloud.syncing -> "同步中…"
                                Cloud.error.isNotEmpty() -> "同步失敗：${Cloud.error}"
                                Cloud.lastSync > 0 -> "上次同步：" + SimpleDateFormat("yyyy/MM/dd HH:mm:ss", Locale.TAIWAN).format(Date(Cloud.lastSync))
                                else -> "尚未同步"
                            },
                            color = if (Cloud.error.isNotEmpty()) ErrorColor else Gray,
                            fontSize = 13.sp,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Button(
                                onClick = { Cloud.syncNow() },
                                enabled = !Cloud.syncing,
                                colors = ButtonDefaults.buttonColors(containerColor = Accent),
                            ) { Text("立即同步") }
                            OutlinedButton(onClick = { confirmOut = true }) { Text("登出") }
                        }
                        Text("讓電視登入", fontWeight = FontWeight.Bold, fontSize = 16.sp, modifier = Modifier.padding(top = 12.dp))
                        Text("電視版 AniPlay 的「帳號同步」頁會顯示 QR Code 和 8 碼配對碼。用手機相機掃 QR Code，或在這裡輸入配對碼。", color = Gray, fontSize = 13.sp)
                        OutlinedTextField(
                            value = code,
                            onValueChange = { code = it.uppercase().take(9) },
                            label = { Text("配對碼，例如 ABCD-2345") },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, keyboardType = KeyboardType.Ascii),
                            colors = fieldColors,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Button(
                            onClick = { run("配對中…") { Cloud.pairTv(code); code = ""; "已送出，電視幾秒內就會登入" } },
                            enabled = !busy && code.isNotBlank(),
                            colors = ButtonDefaults.buttonColors(containerColor = Accent),
                        ) { Text("讓電視登入") }
                    }
                }
                if (msg.isNotEmpty()) Text(msg, color = if (busy || msg.startsWith("已") || msg.startsWith("重設")) Gray else ErrorColor, fontSize = 13.sp)
            }
        }
    }

    val u = Cloud.user
    if (confirmPair && u != null && code.isNotBlank()) {
        AlertDialog(
            onDismissRequest = { confirmPair = false },
            title = { Text("讓電視登入？") },
            text = { Text("電視會登入「${u.email}」，之後收藏和紀錄會跟這支手機同步。配對碼 ${code}") },
            confirmButton = {
                TextButton(onClick = {
                    confirmPair = false
                    run("配對中…") { Cloud.pairTv(code); code = ""; "已送出，電視幾秒內就會登入" }
                }) { Text("允許", color = Accent) }
            },
            dismissButton = { TextButton(onClick = { confirmPair = false }) { Text("取消", color = Gray) } },
        )
    }
    if (confirmOut) {
        AlertDialog(
            onDismissRequest = { confirmOut = false },
            title = { Text("要登出嗎？") },
            text = { Text("這支手機的紀錄會保留，只是不再同步。") },
            confirmButton = {
                TextButton(onClick = {
                    confirmOut = false
                    msg = ""
                    Cloud.signOut()
                }) { Text("登出", color = Accent) }
            },
            dismissButton = { TextButton(onClick = { confirmOut = false }) { Text("取消", color = Gray) } },
        )
    }
}
