plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// The phone app has the same version as BDCoder itself (package.json).
val appVersion: String = Regex("\"version\":\\s*\"([^\"]+)\"").find(file("../../package.json").readText())!!.groupValues[1]
val parts = appVersion.split(".").map { it.toInt() }

// Files the phone shares with the app and the VS Code panel: copied at build time, never kept twice.
val shared = layout.buildDirectory.dir("shared-assets")
val copyShared by tasks.registering(Copy::class) {
    from("../../renderer/vendor") { include("marked.min.js", "purify.min.js") }
    from("../../renderer") { include("markdown.js", "icons.js", "long-text.js", "thought-line.js", "visual-card.js") }
    from("../../ide/vscode/lib") { include("render.js") }
    from("../../ide/vscode/media") { include("parts.css") }
    into(shared.map { it.dir("lib") })
}

android {
    namespace = "ai.bdcoder.remote"
    compileSdk = 34
    defaultConfig {
        applicationId = "ai.bdcoder.remote"
        minSdk = 26
        targetSdk = 34
        versionCode = parts[0] * 1000000 + parts[1] * 1000 + parts[2]
        versionName = appVersion
    }
    sourceSets["main"].assets.srcDir(shared)

    // The signing key never lives in the repository: CI writes it from GitHub
    // Secrets into a temporary file. Without it only a debug build is possible.
    val key = System.getenv("SIGNING_STORE_FILE")
    if (!key.isNullOrBlank()) signingConfigs.create("release") {
        storeFile = file(key)
        storeType = "pkcs12"
        storePassword = System.getenv("SIGNING_STORE_PASSWORD")
        keyAlias = System.getenv("SIGNING_KEY_ALIAS")
        keyPassword = System.getenv("SIGNING_STORE_PASSWORD")
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (!key.isNullOrBlank()) signingConfig = signingConfigs.getByName("release")
        }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
tasks.named("preBuild") { dependsOn(copyShared) }

dependencies {
    // Google's own scanner screen: no camera permission is needed
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
}
