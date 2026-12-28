package ai.bdcoder.remote

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.NetworkInterface
import java.util.UUID
import kotlin.concurrent.thread

/**
 * The phone side of BDCoder's phone remote: one WebView with the app's own
 * pages (assets/) and, as window.BDNative, what a page cannot do itself:
 * scan the code, find the computer in the Wi-Fi, Bangla speech, notifications.
 */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private var ready = false
    private val waiting = ArrayList<Pair<String, JSONObject>>()
    private var speech: SpeechRecognizer? = null
    private var wantedLang = "bn-BD"
    private var picker: ValueCallback<Array<Uri>>? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var wakeLock: PowerManager.WakeLock? = null
    @Volatile private var looking = false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        web = WebView(this)
        web.setBackgroundColor(getColor(R.color.bg))
        web.settings.apply {
            javaScriptEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            setGeolocationEnabled(false)
            textZoom = (100 * resources.configuration.fontScale).toInt()
        }
        web.webViewClient = Pages()
        web.webChromeClient = Chooser()
        web.addJavascriptInterface(Bridge(), "BDNative")
        setContentView(web, ViewGroup.LayoutParams(-1, -1))
        web.loadUrl("$HOME/index.html")
        take(intent)
    }

    /** http://localhost is only a name here: every request is answered from the app's own files. */
    private inner class Pages : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val url = request.url
            if (url.scheme != "http" && url.scheme != "https") return null
            val path = url.path.orEmpty().trimStart('/')
            if (url.host == "localhost" && !path.contains("..")) {
                try {
                    val type = when (path.substringAfterLast('.')) { "html" -> "text/html"; "js" -> "text/javascript"; "css" -> "text/css"; "png" -> "image/png"; else -> "application/octet-stream" }
                    return WebResourceResponse(type, "utf-8", assets.open(path))
                } catch (_: Exception) {}
            }
            return WebResourceResponse("text/plain", "utf-8", 404, "Not found", emptyMap(), "".byteInputStream())
        }
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
            request.isForMainFrame || request.url.toString() != "$HOME/preview.html"
        override fun onPageFinished(view: WebView, url: String) {
            ready = true
            waiting.forEach { tell(it.first, it.second) }
            waiting.clear()
        }
        override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean { recreate(); return true }
    }

    private inner class Chooser : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, done: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            picker?.onReceiveValue(null)
            picker = done
            return try {
                @Suppress("DEPRECATION")
                startActivityForResult(Intent(Intent.ACTION_GET_CONTENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true), PICK)
                true
            } catch (_: Exception) { picker = null; false }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        if (request != PICK) return
        val clip = data?.clipData
        val list = if (result != RESULT_OK) null else if (clip != null) Array(clip.itemCount) { clip.getItemAt(it).uri } else data?.data?.let { arrayOf(it) }
        picker?.onReceiveValue(list)
        picker = null
    }

    /** Calls window.onNative(what, value) in the page. */
    private fun tell(what: String, value: JSONObject = JSONObject()) = runOnUiThread {
        if (!ready) waiting.add(what to value)
        else web.evaluateJavascript("window.onNative(${JSONObject.quote(what)}, JSON.parse(${JSONObject.quote(value.toString())}))", null)
    }

    private fun take(i: Intent?) {
        val link = i?.data?.takeIf { it.scheme == "bdcoder" }
        if (link != null) tell("link", JSONObject().put("text", link.toString()))
        i?.getStringExtra("chat")?.let { tell("open", JSONObject().put("data", it)) }
        i?.data = null
        i?.removeExtra("chat")
    }
    override fun onNewIntent(i: Intent) { super.onNewIntent(i); take(i) }
    override fun onResume() { super.onResume(); web.onResume(); if (ready) tell("resume") }
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() = tell("back")
    override fun onDestroy() {
        speech?.destroy()
        working(false, "", "")
        web.destroy()
        super.onDestroy()
    }

    // ---------- speech ----------
    private fun listen(lang: String) {
        wantedLang = lang
        if (!SpeechRecognizer.isRecognitionAvailable(this)) return tell("voice", JSONObject().put("state", "none"))
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MIC)
        speech?.destroy()
        val s = SpeechRecognizer.createSpeechRecognizer(this)
        speech = s
        fun say(state: String, text: String? = null) { if (speech === s) tell("voice", JSONObject().put("state", state).put("text", text ?: "")) }
        fun best(b: Bundle?) = b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
        s.setRecognitionListener(object : RecognitionListener {
            override fun onRmsChanged(level: Float) { if (speech === s) tell("voice", JSONObject().put("state", "level").put("level", level.toDouble())) }
            override fun onPartialResults(b: Bundle?) { best(b).let { if (it.isNotBlank()) say("partial", it) } }
            override fun onResults(b: Bundle?) = say("final", best(b))
            override fun onError(code: Int) = say(if (code == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) "denied" else "error")
            override fun onReadyForSpeech(b: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onBufferReceived(b: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(type: Int, b: Bundle?) {}
        })
        s.startListening(
            Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2500L),
        )
    }
    override fun onRequestPermissionsResult(code: Int, names: Array<out String>, results: IntArray) {
        if (code != MIC) return
        if (results.firstOrNull() == PackageManager.PERMISSION_GRANTED) listen(wantedLang)
        else tell("voice", JSONObject().put("state", "denied"))
    }

    // ---------- finding the computer ----------
    private fun look() {
        if (looking) return
        looking = true
        thread(name = "find-computer") {
            try {
                DatagramSocket().use { socket ->
                    socket.broadcast = true
                    socket.soTimeout = 1500
                    val ask = "bdcoder:where".toByteArray()
                    val everyone = NetworkInterface.getNetworkInterfaces().toList()
                        .filter { it.isUp && !it.isLoopback }
                        .flatMap { n -> n.interfaceAddresses.mapNotNull { it.broadcast } } + InetAddress.getByName("255.255.255.255")
                    for (to in everyone.distinct()) try { socket.send(DatagramPacket(ask, ask.size, to, PORT)) } catch (_: Exception) {}
                    val packet = DatagramPacket(ByteArray(600), 600)
                    while (true) {
                        socket.receive(packet)
                        val found = try { JSONObject(String(packet.data, 0, packet.length, Charsets.UTF_8)) } catch (_: Exception) { continue }
                        tell("found", found.put("address", packet.address.hostAddress))
                    }
                }
            } catch (_: Exception) {
                // the time to answer is over, or there is no Wi-Fi
            } finally { looking = false }
        }
    }

    // ---------- while BDCoder works ----------
    @SuppressLint("WakelockTimeout")
    private fun working(on: Boolean, title: String, text: String) {
        val service = Intent(this, WorkingService::class.java).putExtra("title", title).putExtra("text", text)
        if (on) {
            askForNotices()
            try { WorkingService.start(this, service) } catch (_: Exception) {}
            if (wifiLock == null) {
                @Suppress("DEPRECATION")
                wifiLock = applicationContext.getSystemService(WifiManager::class.java).createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "bdcoder:remote").apply { setReferenceCounted(false) }
                wakeLock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bdcoder:remote").apply { setReferenceCounted(false) }
            }
            wifiLock?.acquire()
            wakeLock?.acquire(3 * 60 * 60 * 1000L)
        } else {
            WorkingService.stop(this)
            if (wifiLock?.isHeld == true) wifiLock?.release()
            if (wakeLock?.isHeld == true) wakeLock?.release()
        }
    }
    private fun askForNotices() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED && !store.getBoolean("asked-notices", false)) {
            store.edit().putBoolean("asked-notices", true).apply()
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTICES)
        }
    }

    private val store by lazy { getSharedPreferences("remote", Context.MODE_PRIVATE) }

    /**
     * window.BDNative. Android shows it to every frame, also to a live preview
     * that a model wrote. So the app's own page takes the key first (it can be
     * taken once), and every call without it does nothing.
     */
    private inner class Bridge {
        private val secret = UUID.randomUUID().toString()
        private var given = false
        @JavascriptInterface @Synchronized fun key(): String = if (given) "" else { given = true; secret }
        private fun mine(key: String?) = key == secret

        @JavascriptInterface fun get(k: String, name: String): String? = if (mine(k)) store.getString("v.$name", null) else null
        @JavascriptInterface fun set(k: String, name: String, value: String) { if (mine(k)) store.edit().putString("v.$name", value).apply() }
        @JavascriptInterface fun version(k: String): String = if (!mine(k)) "" else packageManager.getPackageInfo(packageName, 0).versionName.orEmpty()
        @JavascriptInterface fun deviceName(k: String): String = if (!mine(k)) "" else
            Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() } ?: "${Build.MANUFACTURER} ${Build.MODEL}"

        @JavascriptInterface fun scan(k: String) = runOnUiThread {
            if (!mine(k)) return@runOnUiThread
            fun failed(why: String) = tell("scan", JSONObject().put("error", why))
            try {
                val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).enableAutoZoom().build()
                GmsBarcodeScanning.getClient(this@MainActivity, options).startScan()
                    .addOnSuccessListener { tell("scan", JSONObject().put("text", it.rawValue.orEmpty())) }
                    .addOnCanceledListener { failed("cancelled") }
                    .addOnFailureListener { failed("failed") }
            } catch (_: Exception) { failed("failed") }
            Unit
        }
        @JavascriptInterface fun discover(k: String) { if (mine(k)) look() }
        @JavascriptInterface fun listen(k: String, lang: String) = runOnUiThread { if (mine(k)) this@MainActivity.listen(lang) }
        @JavascriptInterface fun stopListening(k: String) = runOnUiThread { if (mine(k)) { speech?.destroy(); speech = null } }
        @JavascriptInterface fun working(k: String, on: Boolean, title: String, text: String) = runOnUiThread { if (mine(k)) this@MainActivity.working(on, title, text) }
        @JavascriptInterface fun notify(k: String, title: String, text: String, chat: String) {
            if (!mine(k)) return
            WorkingService.channel(this@MainActivity, WorkingService.NEWS, "Done and questions", NotificationManager.IMPORTANCE_HIGH)
            val note = Notification.Builder(this@MainActivity, WorkingService.NEWS)
                .setSmallIcon(R.drawable.ic_note).setColor(0xFFFF9D42.toInt())
                .setContentTitle(title).setContentText(text)
                .setContentIntent(WorkingService.open(this@MainActivity, chat)).setAutoCancel(true).build()
            try { getSystemService(NotificationManager::class.java).notify(chat.hashCode(), note) } catch (_: Exception) {}
        }
        @JavascriptInterface fun openUrl(k: String, url: String) {
            if (mine(k) && (url.startsWith("https://") || url.startsWith("http://"))) try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (_: Exception) {}
        }
        @JavascriptInterface fun leave(k: String) = runOnUiThread { if (mine(k)) moveTaskToBack(true) }
    }

    private companion object {
        const val HOME = "http://localhost"
        const val PORT = 41934
        const val PICK = 1
        const val MIC = 2
        const val NOTICES = 3
    }
}
