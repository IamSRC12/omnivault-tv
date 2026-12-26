package app.omnivault.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONObject;

import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Native Android TV (Google TV / Mi TV) & Amazon Fire TV (Fire OS, API 21–35) host for OmniVault.
 * Exposes window.__OMNIVAULT_NATIVE__ = true and window.OmniVaultNative bridge for:
 *  - Real LAN HTTP Web Connect server (WebConnectServer)
 *  - Real in-app D-pad WebView browser with ad-blocker & download handoff (BrowserActivity)
 *  - System app uninstall intents & loopback OAuth
 *  - Full Android file chooser (<input type="file">) for imports, subtitles & wallpapers
 */
public class MainActivity extends Activity {

    private static final String TAG = "OmniVault";
    private static final String ENTRY_URL = "file:///android_asset/index.html";
    private static final int OBSIDIAN_BG = Color.parseColor("#090A0D");
    private static final long BACK_EXIT_WINDOW_MS = 2000L;
    private static final int FILE_CHOOSER_REQUEST = 1001;

    private static WeakReference<MainActivity> activeInstance = new WeakReference<>(null);

    private FrameLayout rootLayout;
    private WebView webView;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private ValueCallback<Uri[]> filePathCallback;
    private WebConnectServer webConnectServer;
    private long lastRootBackMs = 0L;

    @SuppressLint("SetJavaScriptEnabled")
    @SuppressWarnings("deprecation")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        activeInstance = new WeakReference<>(this);

        requestWindowFeature(Window.FEATURE_NO_TITLE);
        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        window.getDecorView().setBackgroundColor(OBSIDIAN_BG);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            window.setStatusBarColor(OBSIDIAN_BG);
            window.setNavigationBarColor(OBSIDIAN_BG);
        }

        webConnectServer = new WebConnectServer(this, new WebConnectServer.Callback() {
            @Override
            public void onFileUploaded(String filename, long size, String absolutePath) {
                notifyNativeUpload(filename, size, absolutePath);
                runOnUiThread(() -> Toast.makeText(
                        MainActivity.this,
                        "Received " + filename,
                        Toast.LENGTH_SHORT
                ).show());
            }

            @Override
            public void onOAuthCallback(String provider, String accessToken, String code) {
                if (accessToken != null && !accessToken.isEmpty()) {
                    notifyNativeOAuth(provider, accessToken);
                } else if (code != null && !code.isEmpty()) {
                    notifyNativeOAuth(provider, code);
                }
                runOnUiThread(() -> {
                    Intent bringFront = new Intent(MainActivity.this, MainActivity.class);
                    bringFront.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                    startActivity(bringFront);
                });
            }

            @Override
            public void onServerStopped(String reason) {
                Log.i(TAG, "WebConnectServer stopped: " + reason);
            }
        });

        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(OBSIDIAN_BG);
        rootLayout.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        webView = new WebView(this);
        webView.setBackgroundColor(OBSIDIAN_BG);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(true);
        settings.setAllowUniversalAccessFromFileURLs(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setTextZoom(100);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }

        // Expose native bridge synchronously before any app script executes.
        webView.addJavascriptInterface(new NativeBridge(), "OmniVaultNative");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleUrl(url);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleUrl(request != null && request.getUrl() != null ? request.getUrl().toString() : null);
            }

            private boolean handleUrl(String url) {
                if (url == null) return false;
                if (url.startsWith("file:///android_asset/") || url.startsWith("blob:") || url.startsWith("data:")) {
                    return false;
                }
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    launchBrowser(url, false);
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                injectNativeFlag(view);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                injectNativeFlag(view);
                view.requestFocus();
                applyImmersiveFullscreen();
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                Log.d(TAG, cm.messageLevel() + ": " + cm.message() + " (" + cm.sourceId() + ":" + cm.lineNumber() + ")");
                return true;
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                customView = view;
                customViewCallback = callback;
                webView.setVisibility(View.GONE);
                rootLayout.addView(view, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                ));
                applyImmersiveFullscreen();
            }

            @Override
            public void onHideCustomView() {
                if (customView == null) return;
                rootLayout.removeView(customView);
                customView = null;
                webView.setVisibility(View.VISIBLE);
                if (customViewCallback != null) {
                    customViewCallback.onCustomViewHidden();
                    customViewCallback = null;
                }
                webView.requestFocus();
                applyImmersiveFullscreen();
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;

                boolean allowMultiple = params != null
                        && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                String[] acceptTypes = params != null ? params.getAcceptTypes() : null;

                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, allowMultiple);

                // Resolve MIME types carefully; if custom extensions like .srt/.vtt/.ass are present,
                // keep "*/*" so Android TV file pickers don't grey out subtitle files.
                boolean hasExtensionOnly = false;
                List<String> mimeTypes = new ArrayList<>();
                if (acceptTypes != null) {
                    for (String raw : acceptTypes) {
                        if (raw == null) continue;
                        String trimmed = raw.trim().toLowerCase(Locale.US);
                        if (trimmed.isEmpty() || "*/*".equals(trimmed)) {
                            hasExtensionOnly = true;
                            continue;
                        }
                        if (trimmed.startsWith(".")) {
                            String ext = trimmed.substring(1);
                            String mapped = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
                            if (mapped != null && !mimeTypes.contains(mapped)) {
                                mimeTypes.add(mapped);
                            } else {
                                hasExtensionOnly = true;
                            }
                        } else if (trimmed.contains("/")) {
                            if (!mimeTypes.contains(trimmed)) {
                                mimeTypes.add(trimmed);
                            }
                        }
                    }
                }

                if (!hasExtensionOnly && mimeTypes.size() == 1) {
                    intent.setType(mimeTypes.get(0));
                } else {
                    intent.setType("*/*");
                    if (!hasExtensionOnly && mimeTypes.size() > 1) {
                        intent.putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toArray(new String[0]));
                    }
                }

                try {
                    startActivityForResult(Intent.createChooser(intent, "Select file"), FILE_CHOOSER_REQUEST);
                    return true;
                } catch (ActivityNotFoundException e) {
                    // Fallback to ACTION_GET_CONTENT on minimal Fire TV ROMs
                    try {
                        Intent fallback = new Intent(Intent.ACTION_GET_CONTENT);
                        fallback.addCategory(Intent.CATEGORY_OPENABLE);
                        fallback.setType("*/*");
                        fallback.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, allowMultiple);
                        startActivityForResult(Intent.createChooser(fallback, "Select file"), FILE_CHOOSER_REQUEST);
                        return true;
                    } catch (Exception ex) {
                        Log.w(TAG, "No file picker available on device", ex);
                        filePathCallback = null;
                        Toast.makeText(MainActivity.this, "No file picker app installed", Toast.LENGTH_SHORT).show();
                        return false;
                    }
                }
            }
        });

        rootLayout.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));
        setContentView(rootLayout);
        applyImmersiveFullscreen();

        webView.loadUrl(ENTRY_URL);
        webView.requestFocus();
    }

    private void injectNativeFlag(WebView view) {
        if (view != null) {
            view.evaluateJavascript("window.__OMNIVAULT_NATIVE__ = true;", null);
        }
    }

    /** JavaScript bridge exposed to the web app as `window.OmniVaultNative`. */
    public class NativeBridge {

        @JavascriptInterface
        public boolean isNative() {
            return true;
        }

        @JavascriptInterface
        public String getDeviceIp() {
            return WebConnectServer.detectLocalIpAddress();
        }

        @JavascriptInterface
        public String startWebConnect(String pin, int port, int idleSec) {
            if (webConnectServer == null) return "";
            int safePort = port > 0 ? port : 8080;
            return webConnectServer.start(pin, safePort, idleSec);
        }

        @JavascriptInterface
        public void stopWebConnect() {
            if (webConnectServer != null) {
                webConnectServer.stop();
            }
        }

        @JavascriptInterface
        public void openBrowser(String url) {
            runOnUiThread(() -> launchBrowser(url, false));
        }

        @JavascriptInterface
        public void openAuthUrl(String url) {
            runOnUiThread(() -> launchAuthUrl(url));
        }

        @JavascriptInterface
        public void uninstallApp(String pkg) {
            runOnUiThread(() -> triggerUninstall(pkg));
        }
    }

    private void launchBrowser(String rawUrl, boolean authMode) {
        String url = normalizeExternalUrl(rawUrl);
        if (url == null) return;
        Intent intent = new Intent(this, BrowserActivity.class);
        intent.putExtra(BrowserActivity.EXTRA_URL, url);
        intent.putExtra(BrowserActivity.EXTRA_AUTH_MODE, authMode);
        startActivity(intent);
    }

    private void launchAuthUrl(String rawUrl) {
        String url = normalizeExternalUrl(rawUrl);
        if (url == null) return;
        // Prefer an external system browser for OAuth (avoids Google's WebView disallowed_useragent),
        // falling back to our in-app BrowserActivity on TV devices without a separate browser.
        Intent viewIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        viewIntent.addCategory(Intent.CATEGORY_BROWSABLE);
        viewIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            if (viewIntent.resolveActivity(getPackageManager()) != null) {
                startActivity(viewIntent);
                return;
            }
        } catch (Exception ignored) {
        }
        launchBrowser(url, true);
    }

    private void triggerUninstall(String pkg) {
        if (pkg == null) return;
        String cleanPkg = pkg.trim();
        if (!cleanPkg.matches("^[a-zA-Z0-9._]+$")) {
            Log.w(TAG, "Refused uninstall for invalid package name: " + pkg);
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_DELETE, Uri.parse("package:" + cleanPkg));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException e) {
            Toast.makeText(this, "Cannot uninstall " + cleanPkg, Toast.LENGTH_SHORT).show();
        }
    }

    private static String normalizeExternalUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return null;
        String u = rawUrl.trim();
        String lower = u.toLowerCase(Locale.US);
        if (lower.startsWith("http://") || lower.startsWith("https://")) {
            return u;
        }
        if (u.contains(".") && !u.contains(" ")) {
            return "https://" + u;
        }
        return null;
    }

    static void notifyNativeUpload(final String filename, final long size, final String path) {
        final MainActivity activity = activeInstance.get();
        if (activity == null) return;
        activity.runOnUiThread(() -> {
            if (activity.webView == null) return;
            String js = "window.__OMNIVAULT_NATIVE__=true;"
                    + "if(typeof window.__onNativeUpload==='function'){"
                    + "window.__onNativeUpload("
                    + JSONObject.quote(filename != null ? filename : "") + ","
                    + Math.max(0L, size) + ","
                    + JSONObject.quote(path != null ? path : "")
                    + ");}";
            activity.webView.evaluateJavascript(js, null);
        });
    }

    static void notifyNativeOAuth(final String provider, final String accessToken) {
        final MainActivity activity = activeInstance.get();
        if (activity == null) return;
        activity.runOnUiThread(() -> {
            if (activity.webView == null) return;
            String js = "window.__OMNIVAULT_NATIVE__=true;"
                    + "if(typeof window.__onNativeOAuth==='function'){"
                    + "window.__onNativeOAuth("
                    + JSONObject.quote(provider != null ? provider : "") + ","
                    + JSONObject.quote(accessToken != null ? accessToken : "")
                    + ");}";
            activity.webView.evaluateJavascript(js, null);
        });
    }

    static void notifyNativeDownload(final String filename, final long size, final String url) {
        final MainActivity activity = activeInstance.get();
        if (activity == null) return;
        activity.runOnUiThread(() -> {
            if (activity.webView == null) return;
            String js = "window.__OMNIVAULT_NATIVE__=true;"
                    + "if(typeof window.__onNativeDownload==='function'){"
                    + "window.__onNativeDownload("
                    + JSONObject.quote(filename != null ? filename : "") + ","
                    + Math.max(0L, size) + ","
                    + JSONObject.quote(url != null ? url : "")
                    + ");}";
            activity.webView.evaluateJavascript(js, null);
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (filePathCallback != null) {
                Uri[] results = null;
                if (resultCode == RESULT_OK && data != null) {
                    ClipData clip = data.getClipData();
                    if (clip != null && clip.getItemCount() > 0) {
                        results = new Uri[clip.getItemCount()];
                        for (int i = 0; i < clip.getItemCount(); i++) {
                            results[i] = clip.getItemAt(i).getUri();
                        }
                    } else if (data.getData() != null) {
                        results = new Uri[]{data.getData()};
                    }
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (webView == null) {
            return super.dispatchKeyEvent(event);
        }

        final int keyCode = event.getKeyCode();
        final int action = event.getAction();

        // Map Fire TV / Android TV DPAD_CENTER & Gamepad A -> standard ENTER
        // preserving downTime/repeatCount for both short clicks and >=450ms long-press holds.
        if (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_BUTTON_A) {
            KeyEvent enterEvent = new KeyEvent(
                    event.getDownTime(),
                    event.getEventTime(),
                    action,
                    KeyEvent.KEYCODE_ENTER,
                    event.getRepeatCount(),
                    event.getMetaState(),
                    event.getDeviceId(),
                    event.getScanCode(),
                    event.getFlags(),
                    event.getSource()
            );
            return super.dispatchKeyEvent(enterEvent);
        }

        // Route Back & Gamepad B through OmniVault's JS Escape stack; double-Back at Home nav exits.
        if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_BUTTON_B) {
            if (customView != null) {
                if (action == KeyEvent.ACTION_UP) {
                    rootLayout.removeView(customView);
                    customView = null;
                    webView.setVisibility(View.VISIBLE);
                    if (customViewCallback != null) {
                        customViewCallback.onCustomViewHidden();
                        customViewCallback = null;
                    }
                }
                return true;
            }
            if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                handleTvBack();
            }
            return true;
        }

        // Fire TV / Android TV Menu button -> ContextMenu
        if (keyCode == KeyEvent.KEYCODE_MENU) {
            if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                dispatchJsKey("ContextMenu");
            }
            return true;
        }

        // Hardware search button -> focus search input if visible, otherwise ContextMenu
        if (keyCode == KeyEvent.KEYCODE_SEARCH) {
            if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                handleTvSearch();
            }
            return true;
        }

        // Hardware media transport keys
        if (keyCode == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
                || keyCode == KeyEvent.KEYCODE_MEDIA_PLAY
                || keyCode == KeyEvent.KEYCODE_MEDIA_PAUSE) {
            if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                dispatchJsKey("MediaPlayPause");
            }
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_MEDIA_REWIND) {
            if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                dispatchJsKey("MediaRewind");
            }
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD) {
            if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                dispatchJsKey("MediaFastForward");
            }
            return true;
        }

        return super.dispatchKeyEvent(event);
    }

    private void handleTvBack() {
        final String js = "(function(){"
                + "var el=document.activeElement||document.body;"
                + "var atHome=!!document.querySelector('[data-nav=\"Home\"][aria-current=\"page\"]');"
                + "var onHomeNav=!!(el&&el.getAttribute&&el.getAttribute('data-nav')==='Home');"
                + "var modal=!!document.querySelector('[role=\"dialog\"],[data-osd-hidden],.z-\\\\[60\\\\],.z-\\\\[70\\\\],.z-\\\\[80\\\\]');"
                + "if(atHome&&onHomeNav&&!modal){return 'root';}"
                + "var ev=new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true});"
                + "el.dispatchEvent(ev);"
                + "return 'handled';"
                + "})();";

        webView.evaluateJavascript(js, value -> {
            if ("\"root\"".equals(value)) {
                long now = SystemClock.elapsedRealtime();
                if (now - lastRootBackMs <= BACK_EXIT_WINDOW_MS) {
                    finish();
                } else {
                    lastRootBackMs = now;
                    Toast.makeText(MainActivity.this, "Press Back again to exit OmniVault", Toast.LENGTH_SHORT).show();
                }
            } else {
                lastRootBackMs = 0L;
            }
        });
    }

    private void handleTvSearch() {
        final String js = "(function(){"
                + "var inp=document.querySelector('input[type=\"search\"],input[placeholder*=\"Search\" i],input[placeholder*=\"Filter\" i]');"
                + "if(inp&&inp.offsetParent!==null){inp.focus();return 'focused';}"
                + "var el=document.activeElement||document.body;"
                + "el.dispatchEvent(new KeyboardEvent('keydown',{key:'ContextMenu',code:'ContextMenu',bubbles:true,cancelable:true}));"
                + "return 'menu';"
                + "})();";
        webView.evaluateJavascript(js, null);
    }

    private void dispatchJsKey(String key) {
        final String js = "(function(){"
                + "var el=document.activeElement||document.body;"
                + "el.dispatchEvent(new KeyboardEvent('keydown',{key:'" + key + "',code:'" + key + "',bubbles:true,cancelable:true}));"
                + "})();";
        webView.evaluateJavascript(js, null);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyImmersiveFullscreen();
            if (webView != null) {
                webView.requestFocus();
            }
        }
    }

    @SuppressWarnings("deprecation")
    private void applyImmersiveFullscreen() {
        Window window = getWindow();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false);
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            window.getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
            );
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        activeInstance = new WeakReference<>(this);
        if (webView != null) {
            webView.onResume();
            webView.requestFocus();
        }
        applyImmersiveFullscreen();
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (webConnectServer != null) {
            webConnectServer.stop();
            webConnectServer = null;
        }
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
        if (activeInstance.get() == this) {
            activeInstance.clear();
        }
        if (webView != null) {
            rootLayout.removeView(webView);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
