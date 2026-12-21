package com.bacakilat.web

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.ComposeViewport
import com.bacakilat.converters.NanoWire
import com.bacakilat.converters.RsvpSupportedFileTypes
import io.github.vinceglb.filekit.dialogs.FileKitType
import io.github.vinceglb.filekit.dialogs.compose.rememberFilePickerLauncher
import io.github.vinceglb.filekit.name
import io.github.vinceglb.filekit.readBytes
import kotlinx.coroutines.launch

private enum class Stage { Idle, Converting, Sending, Done, Failed }

@OptIn(ExperimentalComposeUiApi::class)
fun main() {
    ComposeViewport(viewportContainerId = "webApp") {
        MaterialTheme {
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                Sender()
            }
        }
    }
}

@Composable
private fun Sender() {
    val scope = rememberCoroutineScope()
    var fileName by remember { mutableStateOf<String?>(null) }
    var built by remember { mutableStateOf<NanoWire.Built?>(null) }
    var stage by remember { mutableStateOf(Stage.Idle) }
    var message by remember { mutableStateOf("") }
    var progress by remember { mutableStateOf(0f) }
    var logText by remember { mutableStateOf("") }
    val supported = remember { serialSupported() }
    val busy = stage == Stage.Converting || stage == Stage.Sending

    val picker = rememberFilePickerLauncher(
        type = FileKitType.File(extensions = RsvpSupportedFileTypes.importExtensions),
    ) { file ->
        if (file != null) scope.launch {
            stage = Stage.Converting
            message = "Mengonversi ${file.name}…"
            logText = ""
            built = null
            runCatching { NanoWire.build(file.readBytes(), file.name) }
                .onSuccess {
                    fileName = file.name
                    built = it
                    stage = Stage.Idle
                    message = if (it.words > 0) {
                        "${it.words} kata, ${it.sections} bagian siap dikirim."
                    } else {
                        "Stream .rsvp siap dikirim."
                    }
                }
                .onFailure {
                    stage = Stage.Failed
                    message = it.message ?: "Konversi gagal."
                }
        }
    }

    fun send() {
        val book = built ?: return
        scope.launch {
            stage = Stage.Sending
            progress = 0f
            logText = ""
            message = "Membuka port USB…"
            val serial = NanoSerial(scope) { logText = it }
            runCatching {
                serial.connect()
                message = "Mengirim ${book.stream.size / 1024} KB…"
                serial.send(book.stream, fileName ?: "book.rsvp") { done, total ->
                    progress = if (total == 0L) 1f else done.toFloat() / total
                }
            }.onSuccess {
                stage = Stage.Done
                message = "Terkirim. Di board: tekan lama tombol untuk membuka buku."
            }.onFailure {
                stage = Stage.Failed
                message = it.message ?: "Pengiriman gagal."
            }
            serial.close()
        }
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(
            Modifier.widthIn(max = 720.dp).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                "Bacakilat — Kirim buku",
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.Bold,
            )
            Text(
                "Pilih buku (PDF, EPUB, TXT, MD, HTML, atau .rsvp), lalu kirim lewat kabel USB. " +
                    "Board harus di menu, bukan sedang membaca. Butuh Chrome/Edge desktop: " +
                    "Web Serial tidak tersedia di Android.",
                style = MaterialTheme.typography.bodySmall,
            )
            if (!supported) {
                Text(
                    "Browser ini tidak mendukung Web Serial. Buka halaman ini di Chrome atau Edge desktop.",
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodySmall,
                )
            }

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = { picker.launch() }, enabled = !busy) {
                    Text("Pilih buku")
                }
                Button(
                    onClick = { send() },
                    enabled = supported && built != null && !busy,
                ) {
                    Text(if (stage == Stage.Sending) "Mengirim…" else "Kirim ke board")
                }
            }

            Text(fileName ?: "Belum ada file dipilih", fontWeight = FontWeight.Medium)

            if (message.isNotEmpty()) {
                Text(
                    message,
                    color = if (stage == Stage.Failed) {
                        MaterialTheme.colorScheme.error
                    } else {
                        MaterialTheme.colorScheme.onSurface
                    },
                    style = MaterialTheme.typography.bodyMedium,
                )
            }

            if (stage == Stage.Sending) {
                LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth())
            }

            if (logText.isNotEmpty()) {
                Box(
                    Modifier.fillMaxWidth()
                        .height(220.dp)
                        .border(
                            1.dp,
                            MaterialTheme.colorScheme.outline.copy(alpha = 0.4f),
                            RoundedCornerShape(8.dp),
                        )
                        .verticalScroll(rememberScrollState())
                        .padding(8.dp),
                ) {
                    Text(logText, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
    }
}
