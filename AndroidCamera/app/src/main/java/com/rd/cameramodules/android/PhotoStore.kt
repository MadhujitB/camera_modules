package com.rd.cameramodules.android

import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import java.io.File

/** Saved benchmark photos: where they live and how to decode them at a reduced size. */
object PhotoStore {

    /** App-specific storage (no permission needed, removed on uninstall). Spec section 5. */
    fun dir(context: Context): File = context.getExternalFilesDir(null) ?: context.filesDir

    /** Saved photos, newest first. */
    fun list(context: Context): List<File> =
        dir(context)
            .listFiles { f -> f.isFile && f.name.startsWith("bench_") && f.name.endsWith(".jpg") }
            ?.sortedByDescending { it.lastModified() }
            ?: emptyList()

    /**
     * Largest power-of-two sample size that keeps the decoded image at least as large as
     * the target. [fit] = true for "fit inside" display (full screen), false for "fill and crop"
     * display (square thumbnails).
     */
    fun sampleSize(width: Int, height: Int, reqWidth: Int, reqHeight: Int, fit: Boolean): Int {
        if (width <= 0 || height <= 0 || reqWidth <= 0 || reqHeight <= 0) return 1
        var s = 1
        while (true) {
            val w = width / (s * 2)
            val h = height / (s * 2)
            val bigEnough = if (fit) (w >= reqWidth || h >= reqHeight) else (w >= reqWidth && h >= reqHeight)
            if (!bigEnough) return s
            s *= 2
        }
    }

    class Decoded(val bitmap: Bitmap, val width: Int, val height: Int)

    /** Decodes off the main thread only. ImageDecoder applies the JPEG EXIF orientation. */
    fun decode(file: File, reqWidth: Int, reqHeight: Int, fit: Boolean): Decoded? = try {
        var w = 0
        var h = 0
        val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
            w = info.size.width
            h = info.size.height
            decoder.setTargetSampleSize(sampleSize(w, h, reqWidth, reqHeight, fit))
        }
        Decoded(bitmap, w, h)
    } catch (e: Exception) {
        null
    }
}
