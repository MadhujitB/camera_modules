package com.rd.cameramodules.android

import org.junit.Assert.assertEquals
import org.junit.Test

class BenchLogTest {
    @Test
    fun formatsEventWithoutExtras() {
        assertEquals("event=app_start t=1234", BenchLog.format("app_start", 1234L))
    }

    @Test
    fun formatsEventWithExtrasInOrder() {
        val line = BenchLog.format("file_saved", 99L, "id" to 3, "w" to 3264, "h" to 2448)
        assertEquals("event=file_saved t=99 id=3 w=3264 h=2448", line)
    }
}
