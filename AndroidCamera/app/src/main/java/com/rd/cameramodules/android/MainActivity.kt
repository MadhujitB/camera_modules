package com.rd.cameramodules.android

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.SystemClock
import android.util.Range
import android.util.Size
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.AspectRatio
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import java.io.File
import java.util.concurrent.Executors

/** Single-screen camera: full-screen preview + bottom-centre shutter (docs/BENCHMARK_SPEC.md sections 4-5). */
class MainActivity : ComponentActivity() {

    private lateinit var previewView: PreviewView
    private var imageCapture: ImageCapture? = null
    private var previewReadyLogged = false
    private var captureId = 0
    private val ioExecutor = Executors.newSingleThreadExecutor()

    private val permissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (granted) startCamera()
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        buildUi()
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            startCamera()
        } else {
            permissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    override fun onStart() {
        super.onStart()
        BenchLog.event("activity_start")
    }

    override fun onStop() {
        super.onStop()
        // Camera is released with the lifecycle; log preview_ready again on the next start.
        previewReadyLogged = false
    }

    override fun onDestroy() {
        super.onDestroy()
        ioExecutor.shutdown()
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun buildUi() {
        val root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }

        previewView = PreviewView(this).apply {
            implementationMode = PreviewView.ImplementationMode.PERFORMANCE
            scaleType = PreviewView.ScaleType.FILL_CENTER
        }
        root.addView(previewView, FrameLayout.LayoutParams(-1, -1))

        val shutter = View(this).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.WHITE)
                setStroke(dp(4), Color.LTGRAY)
            }
            // The harness finds the shutter by this label (spec section 4.2).
            contentDescription = "Shutter"
            setOnClickListener { takePhoto() }
        }
        val size = dp(72)
        val lp = FrameLayout.LayoutParams(size, size, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL)
        lp.bottomMargin = dp(48)
        root.addView(shutter, lp)

        // Edge-to-edge is enforced at targetSdk 35+, so keep the shutter 48dp above the nav bar.
        root.setOnApplyWindowInsetsListener { _, insets ->
            val nav = insets.getInsets(WindowInsets.Type.navigationBars()).bottom
            lp.bottomMargin = dp(48) + nav
            shutter.layoutParams = lp
            insets
        }

        setContentView(root)

        previewView.previewStreamState.observe(this) { state ->
            if (state == PreviewView.StreamState.STREAMING && !previewReadyLogged) {
                previewReadyLogged = true
                BenchLog.event("preview_ready")
            }
        }
    }

    private fun resolutionSelector(): ResolutionSelector =
        ResolutionSelector.Builder()
            .setAspectRatioStrategy(AspectRatioStrategy(AspectRatio.RATIO_4_3, AspectRatioStrategy.FALLBACK_RULE_AUTO))
            .setResolutionStrategy(
                ResolutionStrategy(Size(4000, 3000), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)
            )
            .build()

    private fun startCamera() {
        val providerFuture = ProcessCameraProvider.getInstance(this)
        providerFuture.addListener({
            val provider = providerFuture.get()

            val preview = Preview.Builder()
                // Fixed 30 fps so auto-exposure cannot lower the frame rate in dim light (spec section 5).
                .setTargetFrameRate(TARGET_FPS)
                .setResolutionSelector(
                    ResolutionSelector.Builder()
                        .setAspectRatioStrategy(
                            AspectRatioStrategy(AspectRatio.RATIO_4_3, AspectRatioStrategy.FALLBACK_RULE_AUTO)
                        )
                        .build()
                )
                .build()
                .also { it.surfaceProvider = previewView.surfaceProvider }

            // Capture mode intentionally left at the CameraX default (spec section 5).
            val capture = ImageCapture.Builder()
                .setResolutionSelector(resolutionSelector())
                .setJpegQuality(95)
                .setFlashMode(ImageCapture.FLASH_MODE_OFF)
                .build()
            imageCapture = capture

            provider.unbindAll()
            provider.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, preview, capture)
        }, mainExecutor)
    }

    private fun takePhoto() {
        val capture = imageCapture ?: return
        val id = ++captureId
        BenchLog.event("shutter_tap", "id" to id)

        val file = File(PhotoStore.dir(this), "bench_${System.currentTimeMillis()}.jpg")
        val options = ImageCapture.OutputFileOptions.Builder(file).build()

        capture.takePicture(options, ioExecutor, object : ImageCapture.OnImageSavedCallback {
            override fun onImageSaved(result: ImageCapture.OutputFileResults) {
                // Take the timestamp first so reading the JPEG header is not part of the measurement.
                val t = SystemClock.elapsedRealtime()
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeFile(file.absolutePath, bounds)
                BenchLog.eventAt(
                    "file_saved", t,
                    "id" to id, "w" to bounds.outWidth, "h" to bounds.outHeight,
                    "bytes" to file.length(), "path" to file.absolutePath,
                )
            }

            override fun onError(exception: ImageCaptureException) {
                BenchLog.event("error", "msg" to exception.imageCaptureError)
            }
        })
    }

    private companion object {
        /** Supported as a fixed range on both test phones' back cameras. */
        val TARGET_FPS = Range(30, 30)
    }
}
