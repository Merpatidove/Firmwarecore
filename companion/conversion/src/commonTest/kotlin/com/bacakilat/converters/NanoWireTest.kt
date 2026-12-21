package com.bacakilat.converters

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class NanoWireTest {
    @Test
    fun emitsSectionRowsWordChunksAndTerminator() {
        val source = """
            @rsvp 1
            @title Demo

            @chapter Eins

            Erster Satz hier

            @chapter Zwei

            Zweiter Satz
        """.trimIndent()

        val built = NanoWire.encode(source.encodeToByteArray())
        val stream = built.stream.decodeToString()

        assertEquals(2, built.sections)
        assertEquals(5, built.words)
        assertTrue(stream.startsWith("\u0001S 0\tEins\n"), stream.take(40))
        // "Erster\nSatz\nhier\n" == 17 bytes
        assertTrue(stream.contains("\u0001S 17\tZwei\n"), stream.substringBefore("\u0001E"))
        assertTrue(stream.endsWith("\u0001E\n"))

        val body = stream.substringAfter("\u0001S 17\tZwei\n").removeSuffix("\u0001E\n")
        assertEquals(listOf("Erster", "Satz", "hier", "Zweiter", "Satz"), body.trim().lines())
    }

    @Test
    fun passesThroughAnExistingSohStream() {
        val stream = "\u0001S 0\tT\nsatu\n\u0001E\n".encodeToByteArray()
        assertContentEquals(stream, NanoWire.encode(stream).stream)
    }
}
