package com.rd.cameramodules.android

import android.app.Application

class BenchApp : Application() {
    override fun onCreate() {
        super.onCreate()
        BenchLog.event("app_start")
    }
}
