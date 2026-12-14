package com.rd.cameramodules.android

import android.os.SystemClock
import android.util.Log

/** Emits `BENCH event=<name> t=<elapsedRealtimeMs> [extras]` lines (docs/BENCHMARK_SPEC.md section 6). */
object BenchLog {
    const val TAG = "BENCH"

    fun event(name: String, vararg extras: Pair<String, Any>) {
        eventAt(name, SystemClock.elapsedRealtime(), *extras)
    }

    /** Use when the timestamp must be taken before extra work (e.g. reading image bounds). */
    fun eventAt(name: String, timeMs: Long, vararg extras: Pair<String, Any>) {
        Log.i(TAG, format(name, timeMs, *extras))
    }

    /** Pure function so it can be unit tested without Android. */
    fun format(name: String, timeMs: Long, vararg extras: Pair<String, Any>): String {
        val sb = StringBuilder("event=").append(name).append(" t=").append(timeMs)
        for ((k, v) in extras) sb.append(' ').append(k).append('=').append(v)
        return sb.toString()
    }
}
