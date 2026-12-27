"use strict"
// Written for very old phones: when app.js could not even start, say why.
if (!window.onNative) {
  document.body.innerHTML = '<main id="old"><h1>BDCoder Remote</h1><p>এই ফোনের Android System WebView অনেক পুরোনো। Play Store-এ "Android System WebView" আর "Chrome" আপডেট করে অ্যাপটা আবার খুলুন।</p><p>This phone\'s Android System WebView is too old. Update "Android System WebView" and "Chrome" in the Play Store, then open the app again.</p></main>'
}
