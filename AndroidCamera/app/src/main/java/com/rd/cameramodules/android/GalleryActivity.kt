package com.rd.cameramodules.android

import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Bundle
import android.util.LruCache
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.widget.Button
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import java.io.File
import java.util.concurrent.Executors

/**
 * Landing screen: horizontal strip of photo thumbnails and an "Open Camera" button.
 * Not part of the benchmark; the harness launches [MainActivity] directly.
 */
class GalleryActivity : ComponentActivity() {

    private val decodeExecutor = Executors.newFixedThreadPool(2)
    private val thumbCache = object : LruCache<String, Bitmap>((Runtime.getRuntime().maxMemory() / 8).toInt()) {
        override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount
    }
    private val adapter = ThumbAdapter()
    private lateinit var countText: TextView
    private lateinit var emptyText: TextView

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
        }

        root.addView(TextView(this).apply {
            text = "Photos"
            textSize = 24f
            setTextColor(Color.BLACK)
            setPadding(dp(16), dp(16), dp(16), dp(4))
        })

        countText = TextView(this).apply {
            textSize = 14f
            setTextColor(Color.DKGRAY)
            setPadding(dp(16), 0, dp(16), dp(12))
        }
        root.addView(countText)

        val strip = RecyclerView(this).apply {
            layoutManager = LinearLayoutManager(this@GalleryActivity, LinearLayoutManager.HORIZONTAL, false)
            adapter = this@GalleryActivity.adapter
            setPadding(dp(16), 0, dp(8), 0)
            clipToPadding = false
        }
        root.addView(strip, LinearLayout.LayoutParams(-1, dp(THUMB_DP)))

        emptyText = TextView(this).apply {
            text = "No photos yet"
            textSize = 16f
            setTextColor(Color.GRAY)
            gravity = Gravity.CENTER
            setPadding(dp(16), dp(32), dp(16), dp(32))
        }
        root.addView(emptyText, LinearLayout.LayoutParams(-1, -2))

        // Spacer pushes the button to the bottom.
        root.addView(View(this), LinearLayout.LayoutParams(-1, 0, 1f))

        val openCamera = Button(this).apply {
            text = "Open Camera"
            setOnClickListener { startActivity(Intent(this@GalleryActivity, MainActivity::class.java)) }
        }
        val buttonLp = LinearLayout.LayoutParams(-1, dp(56)).apply {
            setMargins(dp(16), dp(8), dp(16), dp(16))
        }
        root.addView(openCamera, buttonLp)

        // Edge-to-edge is enforced at targetSdk 35+: keep content clear of the system bars.
        root.setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        setContentView(root)
    }

    override fun onResume() {
        super.onResume()
        // Picks up photos taken on the camera screen.
        val files = PhotoStore.list(this)
        adapter.submit(files)
        countText.text = if (files.size == 1) "1 photo" else "${files.size} photos"
        emptyText.visibility = if (files.isEmpty()) View.VISIBLE else View.GONE
    }

    override fun onDestroy() {
        super.onDestroy()
        decodeExecutor.shutdownNow()
    }

    private fun openViewer(file: File) {
        startActivity(
            Intent(this, PhotoViewerActivity::class.java).putExtra(PhotoViewerActivity.EXTRA_PATH, file.absolutePath)
        )
    }

    private inner class ThumbAdapter : RecyclerView.Adapter<ThumbHolder>() {
        private var files: List<File> = emptyList()

        @android.annotation.SuppressLint("NotifyDataSetChanged")
        fun submit(newFiles: List<File>) {
            files = newFiles
            notifyDataSetChanged()
        }

        override fun getItemCount() = files.size

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): ThumbHolder {
            val size = dp(THUMB_DP)
            val image = ImageView(parent.context).apply {
                layoutParams = RecyclerView.LayoutParams(size, size).apply { marginEnd = dp(8) }
                scaleType = ImageView.ScaleType.CENTER_CROP
                setBackgroundColor(Color.LTGRAY)
            }
            return ThumbHolder(image)
        }

        override fun onBindViewHolder(holder: ThumbHolder, position: Int) = holder.bind(files[position])
    }

    private inner class ThumbHolder(private val image: ImageView) : RecyclerView.ViewHolder(image) {
        fun bind(file: File) {
            val key = file.absolutePath
            image.tag = key
            image.contentDescription = file.name
            image.setOnClickListener { openViewer(file) }

            val cached = thumbCache.get(key)
            if (cached != null) {
                image.setImageBitmap(cached)
                return
            }
            image.setImageDrawable(null)
            val px = dp(THUMB_DP)
            decodeExecutor.execute {
                val decoded = PhotoStore.decode(file, px, px, fit = false) ?: return@execute
                thumbCache.put(key, decoded.bitmap)
                // The view may have been recycled for another photo meanwhile.
                image.post { if (image.tag == key) image.setImageBitmap(decoded.bitmap) }
            }
        }
    }

    private companion object {
        const val THUMB_DP = 120
    }
}
