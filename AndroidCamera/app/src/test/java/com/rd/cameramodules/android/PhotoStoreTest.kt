package com.rd.cameramodules.android

import org.junit.Assert.assertEquals
import org.junit.Test

class PhotoStoreTest {
    @Test
    fun thumbnailSampleKeepsBothSidesAtLeastTarget() {
        // 12 MP photo into a ~315 px square thumbnail: 4000/8 = 500, 3000/8 = 375; /16 would be too small.
        assertEquals(8, PhotoStore.sampleSize(4000, 3000, 315, 315, fit = false))
    }

    @Test
    fun fullScreenSampleKeepsFittedImageSharp() {
        // Portrait photo on a 1080x2340 screen is shown at 1080x1440, so 1500x2000 (sample 2) is enough.
        assertEquals(2, PhotoStore.sampleSize(3000, 4000, 1080, 2340, fit = true))
        // Same result if the decoder reports landscape dimensions.
        assertEquals(2, PhotoStore.sampleSize(4000, 3000, 1080, 2340, fit = true))
    }

    @Test
    fun noDownsamplingWhenImageIsSmallerThanTarget() {
        assertEquals(1, PhotoStore.sampleSize(640, 480, 1080, 2340, fit = true))
        assertEquals(1, PhotoStore.sampleSize(640, 480, 640, 480, fit = false))
    }

    @Test
    fun invalidSizesFallBackToOne() {
        assertEquals(1, PhotoStore.sampleSize(0, 0, 100, 100, fit = true))
        assertEquals(1, PhotoStore.sampleSize(4000, 3000, 0, 0, fit = false))
    }
}
