@file:OptIn(ExperimentalWasmJsInterop::class, kotlin.io.encoding.ExperimentalEncodingApi::class)

package com.bacakilat.web

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.io.encoding.Base64

internal class SerialError(message: String) : Exception(message)

/**
 * Web Serial bridge for the SOH firmware. No handshake and no RSV2 frames:
 * open 115200, pulse RTS to reset into the menu, wait for "[rsvp] ready",
 * send the W frame, then the paced byte stream.
 */
internal class NanoSerial(
    private val scope: CoroutineScope,
    private val onLog: (String) -> Unit,
) {
    private val log = StringBuilder()
    private var reader: Job? = null

    suspend fun connect() {
        openPort()
        reader = scope.launch {
            while (isActive) {
                val chunk = runCatching { readPort() }.getOrNull() ?: break
                if (chunk.isEmpty()) {
                    delay(25)
                    continue
                }
                log.append(chunk)
                if (log.length > 16384) log.deleteRange(0, log.length - 16384)
                onLog(log.toString())
            }
        }
        // RTS pulse == EN reset, so the board leaves playback and prints ready.
        signals(dataTerminalReady = true, requestToSend = true)
        delay(200)
        signals(dataTerminalReady = true, requestToSend = false)
        if (!waitFor("[rsvp] ready", 12_000)) {
            throw SerialError(
                "Board tidak mengirim \"[rsvp] ready\". Tekan RESET di board lalu coba lagi.",
            )
        }
    }

    suspend fun send(stream: ByteArray, fileName: String, onProgress: (Long, Long) -> Unit) {
        val from = log.length
        write(("\u0001W /" + sdName(fileName) + "\n").encodeToByteArray())
        if (!waitFor("[sd] writing", 5_000, from)) {
            throw SerialError(errorText(from) ?: "Board tidak menjawab perintah transfer.")
        }

        var at = 0
        while (at < stream.size) {
            val end = minOf(at + 256, stream.size)
            write(stream.copyOfRange(at, end))
            at = end
            onProgress(at.toLong(), stream.size.toLong())
            delay(20) // board has no flow control; keep the SD flush ahead of us
        }

        if (!waitFor("[sd] wrote", 180_000, from)) {
            throw SerialError(errorText(from) ?: "Tidak ada konfirmasi \"[sd] wrote\". Cek kartu SD.")
        }
    }

    suspend fun close() {
        reader?.cancel()
        reader = null
        runCatching { closePort() }
    }

    private suspend fun waitFor(marker: String, timeoutMs: Long, from: Int = 0): Boolean =
        withTimeoutOrNull(timeoutMs) {
            while (isActive) {
                if (log.indexOf(marker, from.coerceAtMost(log.length)) >= 0) return@withTimeoutOrNull true
                delay(50)
            }
            false
        } ?: false

    private fun errorText(from: Int): String? {
        val at = log.indexOf("[sd] ERROR", from.coerceAtMost(log.length))
        if (at < 0) return null
        val end = log.indexOf("\n", at).let { if (it < 0) log.length else it }
        return log.substring(at, end).trim().takeIf { it.isNotEmpty() }
    }

    private suspend fun write(bytes: ByteArray) {
        val encoded = Base64.encode(bytes)
        suspendCancellableCoroutine { continuation ->
            serialWrite(
                encoded,
                { if (continuation.isActive) continuation.resume(Unit) },
                { message -> if (continuation.isActive) continuation.resumeWithException(SerialError(message)) },
            )
        }
    }

    private suspend fun readPort(): String = suspendCancellableCoroutine { continuation ->
        serialRead(
            { encoded ->
                if (!continuation.isActive) return@serialRead
                continuation.resume(if (encoded.isEmpty()) "" else Base64.decode(encoded).decodeToString())
            },
            { message -> if (continuation.isActive) continuation.resumeWithException(SerialError(message)) },
        )
    }

    private suspend fun signals(dataTerminalReady: Boolean, requestToSend: Boolean) =
        suspendCancellableCoroutine { continuation ->
            serialSignals(
                dataTerminalReady,
                requestToSend,
                { if (continuation.isActive) continuation.resume(Unit) },
                { message -> if (continuation.isActive) continuation.resumeWithException(SerialError(message)) },
            )
        }

    private suspend fun openPort() = suspendCancellableCoroutine { continuation ->
        serialOpen(
            { if (continuation.isActive) continuation.resume(Unit) },
            { message -> if (continuation.isActive) continuation.resumeWithException(SerialError(message)) },
        )
    }

    private suspend fun closePort() = suspendCancellableCoroutine { continuation ->
        serialClose { if (continuation.isActive) continuation.resume(Unit) }
    }

    private fun sdName(fileName: String): String {
        val base = fileName.substringAfterLast('/').substringAfterLast('\\').ifBlank { "book" }
        val named = if (base.endsWith(".rsvp", ignoreCase = true)) base else "$base.rsvp"
        return named.replace('\t', ' ').replace('\n', ' ').replace('\u0001', '_').take(96)
    }
}

@JsFun("() => window.isSecureContext && ('serial' in navigator)")
internal external fun serialSupported(): Boolean

@JsFun(
    """(ok, fail) => { (async () => {
  try {
    const key = 'bacakilat.web.usbDevice';
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { localStorage.removeItem(key); }
    const ports = await navigator.serial.getPorts();
    const matches = saved ? ports.filter(port => {
      const info = port.getInfo();
      return info.usbVendorId === saved.usbVendorId && info.usbProductId === saved.usbProductId;
    }) : [];
    const port = matches.length === 1 ? matches[0] : ports.length === 1 ? ports[0] : await navigator.serial.requestPort();
    await port.open({ baudRate: 115200 });
    const info = port.getInfo();
    if (info.usbVendorId || info.usbProductId) {
      localStorage.setItem(key, JSON.stringify({ usbVendorId: info.usbVendorId || 0, usbProductId: info.usbProductId || 0 }));
    }
    globalThis.bacakilatSerial = { port, reader: port.readable.getReader(), writer: port.writable.getWriter() };
    ok('');
  } catch (error) { fail(error?.message || String(error)); }
})(); }""",
)
private external fun serialOpen(ok: (String) -> Unit, fail: (String) -> Unit)

@JsFun(
    """(dtr, rts, ok, fail) => { const serial = globalThis.bacakilatSerial;
if (!serial) { fail('Port USB belum terbuka.'); return; }
serial.port.setSignals({ dataTerminalReady: dtr, requestToSend: rts })
  .then(() => ok(''))
  .catch(error => fail(error?.message || String(error))); }""",
)
private external fun serialSignals(
    dataTerminalReady: Boolean,
    requestToSend: Boolean,
    ok: (String) -> Unit,
    fail: (String) -> Unit,
)

@JsFun(
    """(ok, fail) => { const serial = globalThis.bacakilatSerial;
if (!serial) { fail('Port USB belum terbuka.'); return; }
serial.reader.read().then(({ value, done }) => {
  if (done || !value) { ok(''); return; }
  let text = '';
  for (let i = 0; i < value.length; i++) text += String.fromCharCode(value[i]);
  ok(btoa(text));
}).catch(error => fail(error?.message || String(error))); }""",
)
private external fun serialRead(ok: (String) -> Unit, fail: (String) -> Unit)

@JsFun(
    """(encoded, ok, fail) => { const serial = globalThis.bacakilatSerial;
if (!serial) { fail('Port USB belum terbuka.'); return; }
const text = atob(encoded);
const bytes = new Uint8Array(text.length);
for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
serial.writer.write(bytes).then(() => ok('')).catch(error => fail(error?.message || String(error))); }""",
)
private external fun serialWrite(encoded: String, ok: (String) -> Unit, fail: (String) -> Unit)

@JsFun(
    """(done) => { (async () => {
  const serial = globalThis.bacakilatSerial;
  globalThis.bacakilatSerial = null;
  if (!serial) { done(''); return; }
  try { await serial.reader.cancel(); } catch (_) {}
  try { serial.reader.releaseLock(); } catch (_) {}
  try { await serial.writer.abort(); } catch (_) {}
  try { serial.writer.releaseLock(); } catch (_) {}
  try { await serial.port.close(); } catch (_) {}
  done('');
})(); }""",
)
private external fun serialClose(done: (String) -> Unit)
