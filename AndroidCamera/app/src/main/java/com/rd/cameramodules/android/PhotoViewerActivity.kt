package com.rd.cameramodules.android

import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.WindowInsets
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.TextView
import androidx.activity.ComponentActivity
import java.io.File
import java.text.DateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

/** Full-screen view of one saved photo with its resolution, size and time. Back returns to the strip. */
class PhotoViewerActivity : ComponentActivity() {

    private val decodeExecutor = Executors.newSingleThreadExecutor()

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val file = intent.getStringExtra(EXTRA_PATH)?.let(::File)
        // Only show files from this app's photo folder.
        if (file == null || !file.isFile || file.parentFile != PhotoStore.dir(this)) {
            finish()
            return
        }

        val root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }
        val image = ImageView(this).apply {
            scaleType = ImageView.ScaleType.FIT_CENTER
            contentDescription = file.name
        }
        root.addView(image, FrameLayout.LayoutParams(-1, -1))

        val info = TextView(this).apply {
            setTextColor(Color.WHITE)
            setBackgroundColor(0x99000000.toInt())
            textSize = 14f
            // Base padding. Insets are only dispatched when the window is edge-to-edge (Android 15+).
            setPadding(dp(16), dp(12), dp(16), dp(12))
        }
        root.addView(info, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))

        root.setOnApplyWindowInsetsListener { _, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars())
            info.setPadding(dp(16), dp(12), dp(16), dp(12) + bars.bottom)
            insets
        }
        setContentView(root)

        info.text = describe(file, null)
        val dm = resources.displayMetrics
        decodeExecutor.execute {
            val decoded = PhotoStore.decode(file, dm.widthPixels, dm.heightPixels, fit = true)
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                if (decoded == null) {
                    info.text = "Could not open ${file.name}"
                } else {
                    image.setImageBitmap(decoded.bitmap)
                    info.text = describe(file, decoded)
                }
            }
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        decodeExecutor.shutdownNow()
    }

    private fun describe(file: File, decoded: PhotoStore.Decoded?): String {
        val size = String.format(Locale.US, "%.1f MB", file.length() / (1024.0 * 1024.0))
        val time = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(file.lastModified()))
        val resolution = decoded?.let { "${it.width} x ${it.height}" } ?: "…"
        return "$resolution  ·  $size  ·  $time"
    }

    companion object {
        const val EXTRA_PATH = "path"
    }
}
