package com.bacakilat.converters

/**
 * Converts a book into the firmware's SOH wire stream:
 *   \x01S <byte-offset>\t<title>   section row, before the body
 *   <one word per line>            chunks
 *   \x01E\n                        end of transmission
 *
 * Mirrors send_book.py: same 190KB text cap, 120 sections, one word per chunk.
 * A stream that already starts with SOH is passed through untouched.
 */
object NanoWire {
    private const val MAX_SECTIONS = 120
    private const val MAX_BYTES = 190 * 1024

    data class Built(val stream: ByteArray, val sections: Int, val words: Int)

    suspend fun build(data: ByteArray, filename: String): Built {
        val book = RsvpConverter.bookFile(data, filename)
        return encode(book.data)
    }

    fun encode(text: ByteArray): Built {
        if (text.isNotEmpty() && text[0] == 0x01.toByte()) {
            return Built(text, countSections(text), 0)
        }

        val pieces = ArrayList<ByteArray>()
        val rows = ArrayList<Pair<Int, String>>()
        var total = 0
        var words = 0

        for ((title, body) in sections(text.decodeToString())) {
            if (rows.size >= MAX_SECTIONS || total >= MAX_BYTES) break
            val piece = buildString {
                for (word in body.split(Regex("\\s+"))) {
                    if (word.isEmpty()) continue
                    append(word).append('\n')
                    words++
                }
            }.encodeToByteArray()
            if (total + piece.size > MAX_BYTES) break
            rows += total to title
            pieces += piece
            total += piece.size
        }

        val header = buildString {
            for ((offset, title) in rows) {
                append('\u0001').append("S ").append(offset).append('\t').append(title).append('\n')
            }
        }.encodeToByteArray()

        val stream = ByteArray(header.size + total + 3)
        header.copyInto(stream)
        var at = header.size
        for (piece in pieces) {
            piece.copyInto(stream, at)
            at += piece.size
        }
        stream[at] = 0x01
        stream[at + 1] = 'E'.code.toByte()
        stream[at + 2] = '\n'.code.toByte()
        return Built(stream, rows.size, words)
    }

    private fun sections(source: String): List<Pair<String, String>> {
        val out = ArrayList<Pair<String, String>>()
        var title: String? = null
        val body = StringBuilder()

        fun flush() {
            val text = body.toString().trim()
            if (text.isNotEmpty()) {
                out += (title?.let(::cleanTitle) ?: if (out.isEmpty()) "awal" else "") to text
            }
            body.clear()
            title = null
        }

        for (raw in source.split('\n')) {
            val line = raw.trim()
            when {
                line.isEmpty() -> body.append(' ')
                line.startsWith("@chapter ") -> {
                    flush()
                    title = line.removePrefix("@chapter ").trim()
                }
                // RsvpWriter escapes a literal leading '@' by doubling it.
                line.startsWith("@@") -> body.append(line.substring(1)).append(' ')
                line.startsWith("@") -> Unit
                else -> body.append(line).append(' ')
            }
        }
        flush()

        return out.ifEmpty { listOf("awal" to source.trim()) }
    }

    private fun cleanTitle(value: String): String =
        value.replace('\t', ' ').replace('\n', ' ').take(48)

    private fun countSections(stream: ByteArray): Int =
        stream.decodeToString().split('\n').count { it.startsWith("\u0001S ") }
}
