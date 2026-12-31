package app.omnivault.tv;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ComponentCallbacks2;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.media.MediaMetadata;
import android.media.MediaScannerConnection;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.StatFs;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.provider.Settings;
import android.text.InputType;
import android.util.Base64;
import android.util.Log;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLConnection;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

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
    private static final String APP_ORIGIN = "https://appassets.omnivault.local";
    private static final String ENTRY_URL = APP_ORIGIN + "/index.html";
    private static final int OBSIDIAN_BG = Color.parseColor("#090A0D");
    private static final long BACK_EXIT_WINDOW_MS = 2000L;
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int PERMISSION_REQUEST = 1002;

    private static WeakReference<MainActivity> activeInstance = new WeakReference<>(null);

    private final ExecutorService ioPool = Executors.newFixedThreadPool(4);

    private FrameLayout rootLayout;
    private WebView webView;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private ValueCallback<Uri[]> filePathCallback;
    private WebConnectServer webConnectServer;
    private FtpServer ftpServer;
    private PowerManager.WakeLock ftpWakeLock;
    private WifiManager.WifiLock ftpWifiLock;
    private MediaSession mediaSession;
    private long lastRootBackMs = 0L;
    private final Handler centerHandler = new Handler(Looper.getMainLooper());
    private volatile boolean nativeEnterPassthrough = false;
    private volatile boolean appLocked = false;
    private boolean centerDownActive = false;
    private boolean centerLongFired = false;
    private final Runnable centerLongPressRunnable = () -> {
        if (!centerDownActive || webView == null) return;
        centerLongFired = true;
        webView.evaluateJavascript("window.__ovNativeMenu && window.__ovNativeMenu();", null);
    };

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
                scanMediaFile(absolutePath);
                notifyNativeUpload(filename, size, absolutePath);
                runOnUiThread(() -> Toast.makeText(
                        MainActivity.this,
                        "Received " + filename,
                        Toast.LENGTH_SHORT
                ).show());
            }

            @Override
            public void onOAuthCallback(String provider, String accountId, String accessToken, String code) {
                final String cleanProvider = provider != null && provider.contains("|") ? provider.split("\\|")[0]
                        : (provider != null && provider.contains(":") ? provider.split(":")[0] : (provider != null ? provider : ""));
                runOnUiThread(() -> {
                    BrowserActivity.finishActiveAuthBrowser();
                    if (webView != null) {
                        String js = "window.__OMNIVAULT_NATIVE__=true;"
                                + "window.__onNativeOAuth && window.__onNativeOAuth("
                                + JSONObject.quote(cleanProvider) + ","
                                + JSONObject.quote(accountId != null ? accountId : "") + ","
                                + JSONObject.quote(accessToken != null ? accessToken : "") + ","
                                + JSONObject.quote(code != null ? code : "") + ");";
                        webView.evaluateJavascript(js, null);
                    }
                    Intent bringFront = new Intent(MainActivity.this, MainActivity.class);
                    bringFront.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                    startActivity(bringFront);
                });
            }

            @Override
            public void onCloudClientIdReceived(String provider, String clientId, String clientSecret, String label, String clientType) {
                runOnUiThread(() -> {
                    if (webView != null) {
                        String js = "window.__onNativeCloudClientId && window.__onNativeCloudClientId("
                                + JSONObject.quote(provider) + ","
                                + JSONObject.quote(clientId) + ","
                                + JSONObject.quote(clientSecret != null ? clientSecret : "") + ","
                                + JSONObject.quote(label != null ? label : "") + ","
                                + JSONObject.quote(clientType != null ? clientType : "") + ");";
                        webView.evaluateJavascript(js, null);
                    }
                    Toast.makeText(MainActivity.this, "Account added from phone!", Toast.LENGTH_SHORT).show();
                });
            }

            @Override
            public void onSendToTv(String id, String url, String requestedType, String resolvedType, String title) {
                runOnUiThread(() -> {
                    try {
                        JSONObject payload = new JSONObject();
                        payload.put("id", id);
                        payload.put("url", url);
                        payload.put("type", requestedType);
                        payload.put("resolvedType", resolvedType);
                        payload.put("title", title);
                        if (webView != null) {
                            String js = "window.__OMNIVAULT_NATIVE__=true;"
                                    + "window.__onNativeSendToTv && window.__onNativeSendToTv("
                                    + JSONObject.quote(payload.toString()) + ");";
                            webView.evaluateJavascript(js, null);
                        }
                    } catch (Exception e) {
                        Log.w(TAG, "onSendToTv dispatch failed", e);
                    }
                });
                if ("pdf".equals(resolvedType) || "apk".equals(resolvedType) || "download".equals(resolvedType)) {
                    downloadSendToTvAsync(id, url, title, resolvedType);
                }
            }

            @Override
            public void onServerStopped(String reason) {
                Log.i(TAG, "WebConnectServer stopped: " + reason);
                runOnUiThread(() -> {
                    if (webView != null) {
                        webView.evaluateJavascript(
                                "window.__onNativeServerStopped && window.__onNativeServerStopped("
                                        + JSONObject.quote(reason != null ? reason : "manual") + ");",
                                null
                        );
                    }
                });
            }
        });
        String savedLanPin = getSharedPreferences("ov_lan_pairing", MODE_PRIVATE).getString("pin", "");
        if (!savedLanPin.isEmpty()) {
            webConnectServer.setPin(savedLanPin);
        }

        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(OBSIDIAN_BG);
        rootLayout.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        webView = new WebView(this);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            WebView.setWebContentsDebuggingEnabled(debuggable);
        }
        webView.setBackgroundColor(OBSIDIAN_BG);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        // Leave layer type default (LAYER_TYPE_NONE) so Chromium avoids a duplicate 50MB GL backing layer on 1GB TVs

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
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request != null ? request.getUrl() : null;
                if (uri == null || !"appassets.omnivault.local".equals(uri.getHost())) {
                    return super.shouldInterceptRequest(view, request);
                }
                String path = uri.getPath();
                if (path == null || "/".equals(path)) path = "/index.html";

                // 1. Stream local device files directly with HTTP Range support (replaces Base64 & file://)
                if ("/__local".equals(path)) {
                    String filePath = uri.getQueryParameter("path");
                    if (filePath == null || filePath.isEmpty()) return null;
                    File f = new File(filePath);
                    if (!f.exists() || !f.isFile() || !f.canRead()) return null;
                    return buildLocalFileResponse(f, request.getRequestHeaders());
                }

                // 2. Serve code-split Vite assets from android_asset/
                try {
                    String assetPath = path.startsWith("/") ? path.substring(1) : path;
                    InputStream is = getAssets().open(assetPath);
                    String mime = guessAssetMime(assetPath);
                    String encoding = isBinaryAsset(assetPath) ? null : "UTF-8";
                    return new WebResourceResponse(mime, encoding, is);
                } catch (Exception e) {
                    return null;
                }
            }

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
                if (url.startsWith(APP_ORIGIN) || url.startsWith("file:///android_asset/") || url.startsWith("blob:") || url.startsWith("data:")) {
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

            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                Log.e(TAG, "WebView error " + errorCode + ": " + description + " (" + failingUrl + ")");
            }

            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                Log.e(TAG, "WebView render process gone (didCrash=" + (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && detail != null && detail.didCrash()) + ")");
                return false;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                String msg = cm.messageLevel() + ": " + cm.message() + " (" + cm.sourceId() + ":" + cm.lineNumber() + ")";
                if (cm.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    Log.e(TAG, msg);
                } else if (cm.messageLevel() == ConsoleMessage.MessageLevel.WARNING) {
                    Log.w(TAG, msg);
                } else {
                    Log.i(TAG, msg);
                }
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

    private void runAsync(final int reqId, final Callable<String> task) {
        ioPool.execute(() -> {
            try {
                final String json = task.call();
                runOnUiThread(() -> {
                    if (webView != null) {
                        webView.evaluateJavascript(
                                "window.__ovResolve && window.__ovResolve(" + reqId + "," + JSONObject.quote(json) + ");",
                                null
                        );
                    }
                });
            } catch (final Exception e) {
                final String msg = e.getMessage() != null ? e.getMessage() : e.toString();
                runOnUiThread(() -> {
                    if (webView != null) {
                        webView.evaluateJavascript(
                                "window.__ovReject && window.__ovReject(" + reqId + "," + JSONObject.quote(msg) + ");",
                                null
                        );
                    }
                });
            }
        });
    }

    private WebResourceResponse buildLocalFileResponse(File f, Map<String, String> reqHeaders) {
        try {
            String mime = guessLocalMime(f.getName());
            String encoding = (mime.startsWith("text/") || "application/javascript".equals(mime) || "application/json".equals(mime) || "application/xml".equals(mime)) ? "UTF-8" : null;
            long totalLen = f.length();
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", APP_ORIGIN);
            headers.put("Cache-Control", "no-store");
            headers.put("Accept-Ranges", "bytes");

            String rangeHeader = null;
            if (reqHeaders != null) {
                for (Map.Entry<String, String> entry : reqHeaders.entrySet()) {
                    if ("range".equalsIgnoreCase(entry.getKey())) {
                        rangeHeader = entry.getValue();
                        break;
                    }
                }
            }

            if (rangeHeader != null && rangeHeader.startsWith("bytes=") && totalLen > 0) {
                String spec = rangeHeader.substring(6).trim();
                int dash = spec.indexOf('-');
                if (dash >= 0) {
                    String startStr = spec.substring(0, dash).trim();
                    String endStr = spec.substring(dash + 1).trim();
                    long start = startStr.isEmpty() ? 0 : Long.parseLong(startStr);
                    long end = endStr.isEmpty() ? totalLen - 1 : Math.min(totalLen - 1, Long.parseLong(endStr));
                    if (startStr.isEmpty() && !endStr.isEmpty()) {
                        long suffix = Long.parseLong(endStr);
                        start = Math.max(0, totalLen - suffix);
                        end = totalLen - 1;
                    }
                    if (start >= 0 && start <= end && end < totalLen) {
                        final long rangeLen = end - start + 1;
                        final RandomAccessFile raf = new RandomAccessFile(f, "r");
                        raf.seek(start);
                        InputStream rangeStream = new InputStream() {
                            private long remaining = rangeLen;
                            @Override
                            public int read() throws IOException {
                                if (remaining <= 0) return -1;
                                int b = raf.read();
                                if (b >= 0) remaining--;
                                return b;
                            }
                            @Override
                            public int read(byte[] b, int off, int len) throws IOException {
                                if (remaining <= 0) return -1;
                                int toRead = (int) Math.min(len, remaining);
                                int n = raf.read(b, off, toRead);
                                if (n > 0) remaining -= n;
                                return n;
                            }
                            @Override
                            public void close() throws IOException {
                                raf.close();
                            }
                        };
                        headers.put("Content-Range", "bytes " + start + "-" + end + "/" + totalLen);
                        headers.put("Content-Length", String.valueOf(rangeLen));
                        return new WebResourceResponse(mime, encoding, 206, "Partial Content", headers, rangeStream);
                    }
                }
            }

            headers.put("Content-Length", String.valueOf(totalLen));
            return new WebResourceResponse(mime, encoding, 200, "OK", headers, new FileInputStream(f));
        } catch (Exception e) {
            Log.w(TAG, "buildLocalFileResponse failed: " + f.getAbsolutePath(), e);
            return null;
        }
    }

    static String guessLocalMime(String name) {
        String lower = name.toLowerCase(Locale.US);
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".xml")) return "application/xml";
        if (lower.endsWith(".mp4") || lower.endsWith(".m4v")) return "video/mp4";
        if (lower.endsWith(".mkv")) return "video/x-matroska";
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".mov")) return "video/quicktime";
        if (lower.endsWith(".avi")) return "video/x-msvideo";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".flac")) return "audio/flac";
        if (lower.endsWith(".wav")) return "audio/wav";
        if (lower.endsWith(".m4a") || lower.endsWith(".m4b")) return "audio/mp4";
        if (lower.endsWith(".ogg") || lower.endsWith(".opus")) return "audio/ogg";
        if (lower.endsWith(".pdf")) return "application/pdf";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".txt") || lower.endsWith(".srt") || lower.endsWith(".vtt") || lower.endsWith(".lrc")) return "text/plain";
        String guessed = URLConnection.guessContentTypeFromName(name);
        return guessed != null ? guessed : "application/octet-stream";
    }

    private static String guessAssetMime(String p) {
        String lower = p.toLowerCase(Locale.US);
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".wasm")) return "application/wasm";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".json")) return "application/json";
        return "application/octet-stream";
    }

    private static boolean isBinaryAsset(String p) {
        String lower = p.toLowerCase(Locale.US);
        return lower.endsWith(".wasm") || lower.endsWith(".png") || lower.endsWith(".jpg")
                || lower.endsWith(".jpeg") || lower.endsWith(".webp") || lower.endsWith(".woff2")
                || lower.endsWith(".woff") || lower.endsWith(".gif");
    }

    private String listDirFast(String path) throws Exception {
        File dir = new File(path == null || path.isEmpty()
                ? Environment.getExternalStorageDirectory().getAbsolutePath() : path);
        File[] entries = dir.listFiles();
        JSONArray arr = new JSONArray();
        if (entries != null) {
            Arrays.sort(entries, (a, b) -> {
                if (a.isDirectory() != b.isDirectory()) return a.isDirectory() ? -1 : 1;
                return a.getName().compareToIgnoreCase(b.getName());
            });
            for (File f : entries) {
                boolean isDir = f.isDirectory();
                JSONObject o = new JSONObject();
                o.put("name", f.getName());
                o.put("path", f.getAbsolutePath());
                o.put("isDir", isDir);
                o.put("size", isDir ? 0L : f.length());
                // Omit f.list() childCount scan — biggest source of folder-open lag
                o.put("mtime", f.lastModified());
                o.put("hidden", f.isHidden() || f.getName().startsWith("."));
                o.put("readable", f.canRead());
                arr.put(o);
            }
        }
        return arr.toString();
    }

    private String queryMediaStore(String kind) throws Exception {
        JSONArray out = new JSONArray();
        Set<String> seenPaths = new HashSet<>();
        ContentResolver cr = getContentResolver();
        Uri uri = "video".equals(kind) ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                : "audio".equals(kind) ? MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
                : MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
        boolean isAudio = "audio".equals(kind);
        boolean isVideo = "video".equals(kind);
        List<String> colList = new ArrayList<>(Arrays.asList(
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.DATA,
                MediaStore.MediaColumns.SIZE,
                MediaStore.MediaColumns.DATE_MODIFIED
        ));
        if (isAudio || isVideo) colList.add("duration");
        if (isAudio) {
            colList.add("artist");
            colList.add("album");
        }
        String[] cols = colList.toArray(new String[0]);
        List<JSONObject> found = new ArrayList<>();
        try (Cursor c = cr.query(uri, cols, null, null, MediaStore.MediaColumns.DATE_MODIFIED + " DESC")) {
            if (c != null) {
                int iName = c.getColumnIndex(MediaStore.MediaColumns.DISPLAY_NAME);
                int iData = c.getColumnIndex(MediaStore.MediaColumns.DATA);
                int iSize = c.getColumnIndex(MediaStore.MediaColumns.SIZE);
                int iMod = c.getColumnIndex(MediaStore.MediaColumns.DATE_MODIFIED);
                int iDur = c.getColumnIndex("duration");
                int iArtist = c.getColumnIndex("artist");
                int iAlbum = c.getColumnIndex("album");
                while (c.moveToNext() && found.size() < 800) {
                    String fullPath = iData >= 0 ? c.getString(iData) : null;
                    if (fullPath == null) continue;
                    File f = new File(fullPath);
                    if (!f.exists() || !f.isFile()) continue;
                    String canon;
                    try { canon = f.getCanonicalPath(); } catch (Exception e) { canon = fullPath; }
                    if (!seenPaths.add(canon)) continue;
                    JSONObject o = new JSONObject();
                    o.put("name", iName >= 0 && c.getString(iName) != null ? c.getString(iName) : f.getName());
                    o.put("path", fullPath);
                    o.put("parentPath", f.getParent() != null ? f.getParent() : "");
                    o.put("size", iSize >= 0 ? c.getLong(iSize) : f.length());
                    o.put("mtime", iMod >= 0 ? c.getLong(iMod) * 1000L : f.lastModified());
                    if (iDur >= 0 && c.getLong(iDur) > 0) o.put("duration", c.getLong(iDur));
                    if (iArtist >= 0 && c.getString(iArtist) != null && !"<unknown>".equals(c.getString(iArtist))) {
                        o.put("artist", c.getString(iArtist));
                    }
                    if (iAlbum >= 0 && c.getString(iAlbum) != null && !"<unknown>".equals(c.getString(iAlbum))) {
                        o.put("album", c.getString(iAlbum));
                    }
                    found.add(o);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "MediaStore query fallback to filesystem walk: " + e.getMessage());
        }

        // Hybrid fast filesystem walk over common Internal roots + mounted USB/SD roots
        List<File> roots = new ArrayList<>();
        File internal = Environment.getExternalStorageDirectory();
        if (internal != null && internal.isDirectory()) {
            // Root-level media files (depth 0)
            File[] rootFiles = internal.listFiles();
            if (rootFiles != null) {
                for (File rf : rootFiles) {
                    if (rf.isFile() && matchesKind(rf.getName(), kind) && found.size() < 1200) {
                        addMediaFileIfNew(rf, seenPaths, found);
                    }
                }
            }
            String[] commonDirs = {
                    "Movies", "Download", "Music", "Audiobooks", "Podcasts",
                    "DCIM", "Documents", "Video", "Notifications", "Ringtones", "Pictures"
            };
            for (String d : commonDirs) {
                File sub = new File(internal, d);
                if (sub.isDirectory()) roots.add(sub);
            }
        }
        File storageDir = new File("/storage");
        File[] mounts = storageDir.listFiles();
        if (mounts != null) {
            for (File m : mounts) {
                String mn = m.getName();
                if ("emulated".equals(mn) || "self".equals(mn) || !m.isDirectory() || !m.canRead()) continue;
                roots.add(m);
            }
        }
        for (File root : roots) {
            if (found.size() >= 1200) break;
            scanMediaHybrid(root, kind, seenPaths, found, 0, 1200);
        }

        found.sort((a, b) -> Long.compare(b.optLong("mtime", 0L), a.optLong("mtime", 0L)));
        int limit = Math.min(found.size(), 800);
        for (int i = 0; i < limit; i++) out.put(found.get(i));
        return out.toString();
    }

    private void addMediaFileIfNew(File f, Set<String> seenPaths, List<JSONObject> found) {
        String canon;
        try { canon = f.getCanonicalPath(); } catch (Exception e) { canon = f.getAbsolutePath(); }
        if (!seenPaths.add(canon)) return;
        try {
            JSONObject o = new JSONObject();
            o.put("name", f.getName());
            o.put("path", f.getAbsolutePath());
            o.put("parentPath", f.getParent() != null ? f.getParent() : "");
            o.put("size", f.length());
            o.put("mtime", f.lastModified());
            found.add(o);
        } catch (Exception ignored) {
        }
    }

    private void scanMediaHybrid(File dir, String kind, Set<String> seenPaths, List<JSONObject> found, int depth, int max) {
        if (dir == null || !dir.isDirectory() || depth > 5 || found.size() >= max) return;
        String dn = dir.getName();
        String dp = dir.getAbsolutePath();
        if (dn.startsWith(".") || ".thumbnails".equals(dn) || ".cache".equals(dn)
                || dp.contains("/Android/data") || dp.contains("/Android/obb")) {
            return;
        }
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File f : files) {
            if (found.size() >= max) return;
            String fn = f.getName();
            if (fn.startsWith(".")) continue;
            if (f.isDirectory()) {
                if ("Android".equals(fn) || ".thumbnails".equals(fn) || ".cache".equals(fn)) continue;
                scanMediaHybrid(f, kind, seenPaths, found, depth + 1, max);
            } else if (matchesKind(fn, kind)) {
                addMediaFileIfNew(f, seenPaths, found);
            }
        }
    }

    private void scanMediaFile(String path) {
        if (path == null || path.isEmpty()) return;
        try {
            MediaScannerConnection.scanFile(this, new String[]{path}, null, null);
        } catch (Exception ignored) {
        }
    }

    private String listInstalledAppsFast() throws Exception {
        JSONArray arr = new JSONArray();
        PackageManager pm = getPackageManager();
        List<PackageInfo> pkgs = pm.getInstalledPackages(0);
        for (PackageInfo pi : pkgs) {
            ApplicationInfo ai = pi.applicationInfo;
            if (ai == null) continue;
            JSONObject o = new JSONObject();
            o.put("pkg", pi.packageName);
            CharSequence label = pm.getApplicationLabel(ai);
            o.put("name", label != null ? label.toString() : pi.packageName);
            o.put("ver", pi.versionName != null ? pi.versionName : "1.0");
            long size = (ai.sourceDir != null) ? new File(ai.sourceDir).length() : 0L;
            o.put("size", size);
            boolean isSystem = (ai.flags & (ApplicationInfo.FLAG_SYSTEM | ApplicationInfo.FLAG_UPDATED_SYSTEM_APP)) != 0;
            o.put("system", isSystem);
            o.put("sideload", !isSystem);
            o.put("disabled", !ai.enabled);
            o.put("perms", new JSONArray());
            arr.put(o);
        }
        return arr.toString();
    }

    /** JavaScript bridge exposed to the web app as `window.OmniVaultNative`. */
    public class NativeBridge {

        @JavascriptInterface
        public boolean isNative() {
            return true;
        }

        @JavascriptInterface
        public void logError(String message) {
            Log.e(TAG, "JS: " + (message != null ? message : ""));
        }

        @JavascriptInterface
        public void promptText(final int reqId, final String title, final String initialValue, final String hint) {
            runOnUiThread(() -> {
                final EditText input = new EditText(MainActivity.this);
                input.setSingleLine(true);
                input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
                input.setText(initialValue != null ? initialValue : "");
                if (hint != null) input.setHint(hint);
                input.setSelection(input.getText().length());
                int pad = (int) (18 * getResources().getDisplayMetrics().density);
                FrameLayout wrap = new FrameLayout(MainActivity.this);
                wrap.setPadding(pad, pad / 2, pad, 0);
                wrap.addView(input, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                ));
                AlertDialog dialog = new AlertDialog.Builder(MainActivity.this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                        .setTitle(title != null ? title : "Edit")
                        .setView(wrap)
                        .setPositiveButton("Save", (d, w) -> {
                            String val = input.getText().toString();
                            if (webView != null) {
                                webView.evaluateJavascript(
                                        "window.__ovResolve && window.__ovResolve(" + reqId + "," + JSONObject.quote(JSONObject.quote(val)) + ");",
                                        null
                                );
                            }
                        })
                        .setNegativeButton("Cancel", (d, w) -> {
                            if (webView != null) {
                                webView.evaluateJavascript(
                                        "window.__ovReject && window.__ovReject(" + reqId + ",'cancelled');",
                                        null
                                );
                            }
                        })
                        .setOnCancelListener(d -> {
                            if (webView != null) {
                                webView.evaluateJavascript(
                                        "window.__ovReject && window.__ovReject(" + reqId + ",'cancelled');",
                                        null
                                );
                            }
                        })
                        .create();
                if (dialog.getWindow() != null) {
                    dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE);
                }
                dialog.show();
                input.requestFocus();
                input.postDelayed(() -> {
                    InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                    if (imm != null) imm.showSoftInput(input, InputMethodManager.SHOW_IMPLICIT);
                }, 120);
            });
        }

        @JavascriptInterface
        public void setNativeEnterPassthrough(boolean passthrough) {
            nativeEnterPassthrough = passthrough;
        }

        @JavascriptInterface
        public String getDeviceIp() {
            return WebConnectServer.detectLocalIpAddress();
        }

        @JavascriptInterface
        public String startWebConnect(String pin, int port, int idleSec) {
            if (webConnectServer == null) return "";
            int safePort = port > 0 ? port : 8088;
            return webConnectServer.start(pin, safePort, idleSec);
        }

        @JavascriptInterface
        public void stopWebConnect() {
            if (webConnectServer != null) {
                webConnectServer.stop();
            }
        }

        @JavascriptInterface
        public void setWebConnectPin(String pin) {
            String safe = pin != null ? pin.trim() : "";
            getSharedPreferences("ov_lan_pairing", MODE_PRIVATE).edit().putString("pin", safe).apply();
            if (webConnectServer != null) {
                webConnectServer.setPin(safe);
            }
        }

        @JavascriptInterface
        public void setAppLocked(boolean locked) {
            appLocked = locked;
        }

        @JavascriptInterface
        public String getWebConnectStatus() {
            try {
                JSONObject o = new JSONObject();
                boolean running = webConnectServer != null && webConnectServer.isRunning();
                int port = webConnectServer != null ? webConnectServer.getPort() : 8088;
                String ip = WebConnectServer.detectLocalIpAddress();
                o.put("running", running);
                o.put("ip", ip);
                o.put("port", port);
                o.put("pinRequired", webConnectServer != null && webConnectServer.isPinRequired());
                o.put("url", running ? "http://" + ip + ":" + port : "");
                return o.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public boolean openPdfFile(String path) {
            return launchExternalPdfViewer(path);
        }

        @JavascriptInterface
        public void downloadSendToTvUrl(String id, String url, String title, String resolvedType) {
            downloadSendToTvAsync(id, url, title, resolvedType);
        }

        @JavascriptInterface
        public String startFtpServer(int port, String username, String password, boolean anonymous) {
            if (ftpServer == null) {
                ftpServer = new FtpServer(new FtpServer.Callback() {
                    @Override
                    public void onFileUploaded(String filename, long size, String absolutePath) {
                        scanMediaFile(absolutePath);
                        notifyNativeUpload(filename, size, absolutePath);
                        runOnUiThread(() -> Toast.makeText(MainActivity.this, "FTP received " + filename, Toast.LENGTH_SHORT).show());
                    }

                    @Override
                    public void onFtpEvent(String message) {
                        runOnUiThread(() -> {
                            if (webView != null) {
                                webView.evaluateJavascript(
                                        "window.__onFtpEvent && window.__onFtpEvent(" + JSONObject.quote(message) + ");",
                                        null
                                );
                            }
                        });
                    }

                    @Override
                    public void onFsChanged(String action, String absolutePath) {
                        if ("upload".equals(action) || "rename".equals(action)) {
                            scanMediaFile(absolutePath);
                        }
                        runOnUiThread(() -> {
                            if (webView != null) {
                                webView.evaluateJavascript(
                                        "window.__onNativeFsChanged && window.__onNativeFsChanged("
                                                + JSONObject.quote(action != null ? action : "change") + ","
                                                + JSONObject.quote(absolutePath != null ? absolutePath : "") + ");",
                                        null
                                );
                            }
                        });
                    }
                });
            }
            String url = ftpServer.start(port > 0 ? port : 2121, username, password, anonymous);
            if (url != null && !url.isEmpty()) {
                acquireFtpLocks();
            }
            return url;
        }

        @JavascriptInterface
        public void stopFtpServer() {
            if (ftpServer != null) {
                ftpServer.stop();
            }
            releaseFtpLocks();
        }

        @JavascriptInterface
        public String getFtpStatus() {
            try {
                JSONObject o = new JSONObject();
                boolean running = ftpServer != null && ftpServer.isRunning();
                int port = ftpServer != null ? ftpServer.getPort() : 2121;
                o.put("running", running);
                o.put("port", port);
                o.put("clients", ftpServer != null ? ftpServer.getActiveClients() : 0);
                o.put("writable", ftpServer != null ? ftpServer.isWritable() : Environment.getExternalStorageDirectory().canWrite());
                o.put("url", running ? "ftp://" + WebConnectServer.detectLocalIpAddress() + ":" + port : "");
                o.put("ip", WebConnectServer.detectLocalIpAddress());
                return o.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public int getOAuthLoopbackPort() {
            if (webConnectServer == null) return 8088;
            if (!webConnectServer.isRunning()) {
                webConnectServer.startPreservingPin(8088, 900);
            }
            int p = webConnectServer.getPort();
            return p > 0 ? p : 8088;
        }

        @JavascriptInterface
        public String getCloudGuideUrl(String provider) {
            if (webConnectServer == null) return "";
            if (!webConnectServer.isRunning()) {
                webConnectServer.startPreservingPin(8088, 900); // auto-stops after 15 min idle
            }
            String ip = WebConnectServer.detectLocalIpAddress();
            int port = webConnectServer.getPort();
            String safe = ("onedrive".equals(provider) || "dropbox".equals(provider)) ? provider : "gdrive";
            return "http://" + ip + ":" + port + "/cloud-guide?provider=" + safe;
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

        @JavascriptInterface
        public String getDeviceInfo() {
            try {
                JSONObject o = new JSONObject();
                o.put("manufacturer", Build.MANUFACTURER);
                o.put("model", Build.MODEL);
                o.put("device", Build.DEVICE);
                o.put("release", Build.VERSION.RELEASE);
                o.put("sdk", Build.VERSION.SDK_INT);
                o.put("ip", WebConnectServer.detectLocalIpAddress());
                o.put("isFireTv", "amazon".equalsIgnoreCase(Build.MANUFACTURER)
                        || getPackageManager().hasSystemFeature("amazon.hardware.fire_tv"));
                o.put("internalPath", Environment.getExternalStorageDirectory().getAbsolutePath());
                File dl = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                o.put("downloadPath", dl != null ? dl.getAbsolutePath() : "/storage/emulated/0/Download");
                return o.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public String getPermissionsStatus() {
            return buildPermissionsJson();
        }

        @JavascriptInterface
        public void requestPermissions() {
            runOnUiThread(() -> triggerPermissionRequest());
        }

        @JavascriptInterface
        public void openAppSettings() {
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()));
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(i);
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Open Settings -> Applications -> OmniVault", Toast.LENGTH_LONG).show();
                }
            });
        }

        @JavascriptInterface
        public void openInstallUnknownAppsSettings() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    try {
                        Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()));
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(i);
                        return;
                    } catch (Exception ignored) {
                    }
                }
                openAppSettings();
            });
        }

        @JavascriptInterface
        public String getStorageStats() {
            try {
                JSONObject o = new JSONObject();
                File internal = Environment.getExternalStorageDirectory();
                StatFs sf = new StatFs(internal.getAbsolutePath());
                long iTotal = sf.getTotalBytes();
                long iFree = sf.getAvailableBytes();
                o.put("internalPath", internal.getAbsolutePath());
                o.put("internalTotal", iTotal);
                o.put("internalFree", iFree);
                o.put("internalUsed", Math.max(0L, iTotal - iFree));

                // Detect real mounted USB / removable SD drives under /storage
                String usbPath = "";
                long usbTotal = 0L, usbFree = 0L, usbUsed = 0L;
                File storageDir = new File("/storage");
                File[] mounts = storageDir.listFiles();
                if (mounts != null) {
                    for (File m : mounts) {
                        String n = m.getName();
                        if ("emulated".equals(n) || "self".equals(n) || !m.isDirectory()) continue;
                        try {
                            StatFs usf = new StatFs(m.getAbsolutePath());
                            long t = usf.getTotalBytes();
                            if (t > 0) {
                                usbPath = m.getAbsolutePath();
                                usbTotal = t;
                                usbFree = usf.getAvailableBytes();
                                usbUsed = Math.max(0L, t - usbFree);
                                break;
                            }
                        } catch (Exception ignored) {
                        }
                    }
                }
                o.put("hasUsb", !usbPath.isEmpty());
                o.put("usbPath", usbPath);
                o.put("usbTotal", usbTotal);
                o.put("usbFree", usbFree);
                o.put("usbUsed", usbUsed);
                return o.toString();
            } catch (Exception e) {
                Log.w(TAG, "getStorageStats failed", e);
                return "{}";
            }
        }

        @JavascriptInterface
        public String listDir(String path) {
            try {
                return listDirFast(path);
            } catch (Exception e) {
                Log.w(TAG, "listDir failed: " + path, e);
                return "[]";
            }
        }

        @JavascriptInterface
        public void listDirAsync(int reqId, String path) {
            runAsync(reqId, () -> listDirFast(path));
        }

        @JavascriptInterface
        public void getMediaFilesAsync(int reqId, String kind) {
            runAsync(reqId, () -> queryMediaStore(kind));
        }

        @JavascriptInterface
        public void getInstalledAppsAsync(int reqId) {
            runAsync(reqId, () -> listInstalledAppsFast());
        }

        @JavascriptInterface
        public void saveCloudTokens(String json) {
            getSharedPreferences("ov_cloud_tokens", MODE_PRIVATE)
                    .edit()
                    .putString("tokens", json != null ? json : "{}")
                    .apply();
        }

        @JavascriptInterface
        public String loadCloudTokens() {
            return getSharedPreferences("ov_cloud_tokens", MODE_PRIVATE)
                    .getString("tokens", "{}");
        }

        @JavascriptInterface
        public void httpFormPostAsync(int reqId, String urlStr, String formBody) {
            runAsync(reqId, () -> {
                HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(20000);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
                byte[] payload = (formBody != null ? formBody : "").getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(payload);
                }
                int code = conn.getResponseCode();
                InputStream is = (code >= 200 && code < 400) ? conn.getInputStream() : conn.getErrorStream();
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                int n;
                while (is != null && (n = is.read(buf)) > 0) bos.write(buf, 0, n);
                conn.disconnect();
                JSONObject res = new JSONObject();
                res.put("status", code);
                res.put("body", new String(bos.toByteArray(), StandardCharsets.UTF_8));
                return res.toString();
            });
        }

        @JavascriptInterface
        public void downloadCloudToDisk(int reqId, String jobId, String urlStr, String headersJson, String fileName) {
            runAsync(reqId, () -> {
                File dlDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                if (dlDir == null || (!dlDir.exists() && !dlDir.mkdirs())) {
                    dlDir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                }
                if (dlDir != null && !dlDir.exists()) dlDir.mkdirs();
                String safeName = (fileName != null ? fileName : "download.bin").replaceAll("[\\\\/:*?\"<>|]", "_");
                File outFile = new File(dlDir, safeName);
                int dup = 1;
                while (outFile.exists()) {
                    int dot = safeName.lastIndexOf('.');
                    String base = dot > 0 ? safeName.substring(0, dot) : safeName;
                    String ext = dot > 0 ? safeName.substring(dot) : "";
                    outFile = new File(dlDir, base + " (" + dup++ + ")" + ext);
                }
                HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                if (headersJson != null && !headersJson.isEmpty()) {
                    JSONObject hdrs = new JSONObject(headersJson);
                    Iterator<String> it = hdrs.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        conn.setRequestProperty(k, hdrs.optString(k, ""));
                    }
                }
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    conn.disconnect();
                    throw new IOException("HTTP " + status);
                }
                long total = conn.getContentLengthLong();
                long done = 0;
                long lastEmit = 0;
                byte[] buf = new byte[65536];
                try (InputStream is = conn.getInputStream(); FileOutputStream fos = new FileOutputStream(outFile)) {
                    int n;
                    while ((n = is.read(buf)) > 0) {
                        fos.write(buf, 0, n);
                        done += n;
                        long now = System.currentTimeMillis();
                        if (now - lastEmit > 250) {
                            lastEmit = now;
                            final long d = done, t = total;
                            runOnUiThread(() -> {
                                if (webView != null) {
                                    webView.evaluateJavascript(
                                            "window.__onCloudProgress && window.__onCloudProgress("
                                                    + JSONObject.quote(jobId != null ? jobId : "") + "," + d + "," + t + ");",
                                            null
                                    );
                                }
                            });
                        }
                    }
                } finally {
                    conn.disconnect();
                }
                JSONObject res = new JSONObject();
                res.put("path", outFile.getAbsolutePath());
                res.put("name", outFile.getName());
                res.put("size", done);
                scanMediaFile(outFile.getAbsolutePath());
                return res.toString();
            });
        }

        @JavascriptInterface
        public String registerCloudStream(String upstreamUrl, String authHeader) {
            if (webConnectServer == null) return "";
            if (!webConnectServer.isRunning()) {
                webConnectServer.startPreservingPin(8088, 600);
            }
            return webConnectServer.registerCloudStream(upstreamUrl, authHeader);
        }

        @JavascriptInterface
        public String getMediaFiles(String pathsJson, String kind) {
            JSONArray out = new JSONArray();
            try {
                JSONArray roots = new JSONArray(pathsJson);
                for (int i = 0; i < roots.length(); i++) {
                    String rp = roots.optString(i, "");
                    if (rp.isEmpty()) continue;
                    scanMediaRecursive(new File(rp), kind, out, 0, 500);
                }
            } catch (Exception e) {
                Log.w(TAG, "getMediaFiles failed", e);
            }
            return out.toString();
        }

        @JavascriptInterface
        public String readTextFile(String path, int maxBytes) {
            int limit = maxBytes > 0 ? maxBytes : 512 * 1024;
            try (FileInputStream fis = new FileInputStream(new File(path))) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n, total = 0;
                while ((n = fis.read(buf)) > 0 && total < limit) {
                    int take = Math.min(n, limit - total);
                    bos.write(buf, 0, take);
                    total += take;
                }
                return new String(bos.toByteArray(), StandardCharsets.UTF_8);
            } catch (Exception e) {
                Log.w(TAG, "readTextFile failed: " + path, e);
                return "";
            }
        }

        @JavascriptInterface
        public String readFileBase64(String path, int maxBytes) {
            int limit = maxBytes > 0 ? maxBytes : 24 * 1024 * 1024;
            File f = new File(path);
            if (!f.exists() || !f.isFile() || f.length() > limit) return "";
            try (FileInputStream fis = new FileInputStream(f);
                 ByteArrayOutputStream bos = new ByteArrayOutputStream((int) f.length())) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = fis.read(buf)) > 0) {
                    bos.write(buf, 0, n);
                }
                return Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
            } catch (Exception e) {
                Log.w(TAG, "readFileBase64 failed: " + path, e);
                return "";
            }
        }

        @JavascriptInterface
        public boolean writeTextFile(String path, String content) {
            try {
                File f = new File(path);
                File p = f.getParentFile();
                if (p != null && !p.exists()) p.mkdirs();
                try (FileOutputStream fos = new FileOutputStream(f)) {
                    fos.write((content != null ? content : "").getBytes(StandardCharsets.UTF_8));
                }
                return true;
            } catch (Exception e) {
                Log.w(TAG, "writeTextFile failed: " + path, e);
                return false;
            }
        }

        @JavascriptInterface
        public boolean makeDir(String parentPath, String name) {
            if (parentPath == null || name == null || name.contains("/") || name.contains("\\") || "..".equals(name)) {
                return false;
            }
            try {
                return new File(parentPath, name.trim()).mkdirs();
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean renamePath(String path, String newName) {
            if (path == null || newName == null || newName.contains("/") || newName.contains("\\") || "..".equals(newName)) {
                return false;
            }
            try {
                File src = new File(path);
                File dst = new File(src.getParentFile(), newName.trim());
                return src.renameTo(dst);
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean deletePath(String path) {
            try {
                return deleteRecursive(new File(path));
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean copyPath(String srcPath, String destDir) {
            try {
                File src = new File(srcPath);
                File dst = new File(destDir, src.getName());
                boolean ok = copyRecursive(src, dst);
                if (ok) scanMediaFile(dst.getAbsolutePath());
                return ok;
            } catch (Exception e) {
                Log.w(TAG, "copyPath failed", e);
                return false;
            }
        }

        @JavascriptInterface
        public boolean movePath(String srcPath, String destDir) {
            try {
                File src = new File(srcPath);
                File dst = new File(destDir, src.getName());
                if (src.renameTo(dst)) {
                    scanMediaFile(dst.getAbsolutePath());
                    return true;
                }
                if (copyRecursive(src, dst)) {
                    boolean del = deleteRecursive(src);
                    scanMediaFile(dst.getAbsolutePath());
                    return del;
                }
                return false;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean openWith(String path, String mimeOverride) {
            try {
                if (path == null || path.isEmpty()) return false;
                if (path.startsWith("http://") || path.startsWith("https://")) {
                    Intent viewIntent = new Intent(Intent.ACTION_VIEW);
                    String mime = (mimeOverride != null && !mimeOverride.isEmpty()) ? mimeOverride : "video/*";
                    viewIntent.setDataAndType(Uri.parse(path), mime);
                    viewIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    Intent chooser = Intent.createChooser(viewIntent, "Open with");
                    chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(chooser);
                    return true;
                }
                File f = new File(path);
                if (!f.exists()) return false;
                Uri uri = OmniFileProvider.uriForFile(f);
                String mime = (mimeOverride != null && !mimeOverride.isEmpty()) ? mimeOverride : guessLocalMime(f.getName());
                if (mime == null || mime.isEmpty()) mime = "*/*";
                Intent viewIntent = new Intent(Intent.ACTION_VIEW);
                viewIntent.setDataAndType(uri, mime);
                viewIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(viewIntent, "Open with");
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivity(chooser);
                return true;
            } catch (Exception e) {
                Log.w(TAG, "openWith failed: " + path, e);
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "No compatible app found to open this file", Toast.LENGTH_SHORT).show());
                return false;
            }
        }

        @JavascriptInterface
        public boolean shareFile(String path) {
            try {
                if (path == null || path.isEmpty()) return false;
                File f = new File(path);
                if (!f.exists()) return false;
                Uri uri = OmniFileProvider.uriForFile(f);
                String mime = guessLocalMime(f.getName());
                if (mime == null || mime.isEmpty()) mime = "*/*";
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType(mime);
                send.putExtra(Intent.EXTRA_STREAM, uri);
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(send, "Share file");
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivity(chooser);
                return true;
            } catch (Exception e) {
                Log.w(TAG, "shareFile failed: " + path, e);
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "Could not share file", Toast.LENGTH_SHORT).show());
                return false;
            }
        }

        @JavascriptInterface
        public void updateMediaPlaybackState(String title, String artist, boolean playing, long posMs, long durMs) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return;
            runOnUiThread(() -> {
                try {
                    if (mediaSession == null) {
                        mediaSession = new MediaSession(MainActivity.this, "OmniVaultTV");
                        mediaSession.setCallback(new MediaSession.Callback() {
                            @Override
                            public void onPlay() { dispatchJsKey("MediaPlayPause"); }
                            @Override
                            public void onPause() { dispatchJsKey("MediaPlayPause"); }
                            @Override
                            public void onSkipToNext() { dispatchJsKey("MediaTrackNext"); }
                            @Override
                            public void onSkipToPrevious() { dispatchJsKey("MediaTrackPrevious"); }
                            @Override
                            public void onRewind() { dispatchJsKey("MediaRewind"); }
                            @Override
                            public void onFastForward() { dispatchJsKey("MediaFastForward"); }
                        });
                        mediaSession.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
                    }
                    MediaMetadata.Builder mb = new MediaMetadata.Builder()
                            .putString(MediaMetadata.METADATA_KEY_TITLE, title != null ? title : "OmniVault")
                            .putString(MediaMetadata.METADATA_KEY_ARTIST, artist != null ? artist : "");
                    if (durMs > 0) mb.putLong(MediaMetadata.METADATA_KEY_DURATION, durMs);
                    mediaSession.setMetadata(mb.build());
                    long actions = PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                            | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                            | PlaybackState.ACTION_REWIND | PlaybackState.ACTION_FAST_FORWARD;
                    PlaybackState ps = new PlaybackState.Builder()
                            .setActions(actions)
                            .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, Math.max(0L, posMs), 1.0f)
                            .build();
                    mediaSession.setPlaybackState(ps);
                    mediaSession.setActive(true);
                } catch (Exception e) {
                    Log.w(TAG, "updateMediaPlaybackState failed", e);
                }
            });
        }

        @JavascriptInterface
        public String getInstalledApps() {
            JSONArray arr = new JSONArray();
            try {
                PackageManager pm = getPackageManager();
                List<PackageInfo> pkgs = pm.getInstalledPackages(PackageManager.GET_PERMISSIONS);
                for (PackageInfo pi : pkgs) {
                    ApplicationInfo ai = pi.applicationInfo;
                    if (ai == null) continue;
                    JSONObject o = new JSONObject();
                    o.put("pkg", pi.packageName);
                    CharSequence label = pm.getApplicationLabel(ai);
                    o.put("name", label != null ? label.toString() : pi.packageName);
                    o.put("ver", pi.versionName != null ? pi.versionName : "1.0");
                    long size = 0L;
                    if (ai.sourceDir != null) {
                        File apk = new File(ai.sourceDir);
                        if (apk.exists()) size = apk.length();
                    }
                    o.put("size", size);
                    boolean isSystem = (ai.flags & (ApplicationInfo.FLAG_SYSTEM | ApplicationInfo.FLAG_UPDATED_SYSTEM_APP)) != 0;
                    o.put("system", isSystem);
                    o.put("sideload", !isSystem);
                    o.put("disabled", !ai.enabled);
                    JSONArray perms = new JSONArray();
                    if (pi.requestedPermissions != null) {
                        for (String p : pi.requestedPermissions) perms.put(p);
                    }
                    o.put("perms", perms);
                    arr.put(o);
                }
            } catch (Exception e) {
                Log.w(TAG, "getInstalledApps failed", e);
            }
            return arr.toString();
        }

        @JavascriptInterface
        public boolean openApp(String pkg) {
            try {
                PackageManager pm = getPackageManager();
                Intent i = pm.getLeanbackLaunchIntentForPackage(pkg);
                if (i == null) i = pm.getLaunchIntentForPackage(pkg);
                if (i != null) {
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(i);
                    return true;
                }
            } catch (Exception e) {
                Log.w(TAG, "openApp failed: " + pkg, e);
            }
            return false;
        }

        @JavascriptInterface
        public String backupApk(String pkg) {
            try {
                PackageManager pm = getPackageManager();
                ApplicationInfo ai = pm.getApplicationInfo(pkg, 0);
                PackageInfo pi = pm.getPackageInfo(pkg, 0);
                File src = new File(ai.sourceDir);
                File dl = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                if (dl == null || (!dl.exists() && !dl.mkdirs())) {
                    dl = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                }
                String safeName = pm.getApplicationLabel(ai).toString().replaceAll("[^a-zA-Z0-9._-]", "_");
                File out = new File(dl, safeName + "_" + (pi.versionName != null ? pi.versionName : "1") + ".apk");
                copyFileBytes(src, out);
                return out.getAbsolutePath();
            } catch (Exception e) {
                Log.w(TAG, "backupApk failed: " + pkg, e);
                return "";
            }
        }

        @JavascriptInterface
        public boolean installApk(String path) {
            try {
                File f = new File(path);
                if (!f.exists()) return false;
                Uri uri = OmniFileProvider.uriForFile(f);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivity(i);
                return true;
            } catch (Exception e) {
                Log.w(TAG, "installApk failed: " + path, e);
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "Enable Install Unknown Apps for OmniVault", Toast.LENGTH_LONG).show());
                return false;
            }
        }
    }

    private String buildPermissionsJson() {
        try {
            JSONObject o = new JSONObject();
            boolean storage = false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                storage = Environment.isExternalStorageManager();
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                storage = checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
                        && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
            } else {
                storage = true;
            }
            boolean installApps = Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getPackageManager().canRequestPackageInstalls();
            boolean mediaVideo = Build.VERSION.SDK_INT < 33 || checkSelfPermission("android.permission.READ_MEDIA_VIDEO") == PackageManager.PERMISSION_GRANTED;
            boolean mediaAudio = Build.VERSION.SDK_INT < 33 || checkSelfPermission("android.permission.READ_MEDIA_AUDIO") == PackageManager.PERMISSION_GRANTED;
            boolean mediaImages = Build.VERSION.SDK_INT < 33 || checkSelfPermission("android.permission.READ_MEDIA_IMAGES") == PackageManager.PERMISSION_GRANTED;
            boolean notifications = Build.VERSION.SDK_INT < 33 || checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED;
            o.put("storage", storage);
            o.put("installPackages", installApps);
            o.put("media", mediaVideo && mediaAudio && mediaImages);
            o.put("notifications", notifications);
            o.put("sdk", Build.VERSION.SDK_INT);
            return o.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    private void triggerPermissionRequest() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && !Environment.isExternalStorageManager()) {
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:" + getPackageName()));
                startActivity(i);
                return;
            } catch (Exception ignored) {
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            List<String> req = new ArrayList<>();
            if (Build.VERSION.SDK_INT < 33) {
                if (checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
                    req.add(Manifest.permission.READ_EXTERNAL_STORAGE);
                }
                if (checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
                    req.add(Manifest.permission.WRITE_EXTERNAL_STORAGE);
                }
            } else {
                for (String p : new String[]{"android.permission.READ_MEDIA_VIDEO", "android.permission.READ_MEDIA_AUDIO", "android.permission.READ_MEDIA_IMAGES", "android.permission.POST_NOTIFICATIONS"}) {
                    if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) req.add(p);
                }
            }
            if (!req.isEmpty()) {
                requestPermissions(req.toArray(new String[0]), PERMISSION_REQUEST);
            } else {
                notifyPermissionsUpdated();
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode == PERMISSION_REQUEST) {
            notifyPermissionsUpdated();
            return;
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    private void notifyPermissionsUpdated() {
        if (webView == null) return;
        String json = buildPermissionsJson();
        webView.evaluateJavascript("if(typeof window.__onPermissionsUpdated==='function'){window.__onPermissionsUpdated(" + JSONObject.quote(json) + ");}", null);
    }

    private void scanMediaRecursive(File dir, String kind, JSONArray out, int depth, int max) {
        if (dir == null || !dir.isDirectory() || depth > 5 || out.length() >= max) return;
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File f : files) {
            if (out.length() >= max) return;
            if (f.getName().startsWith(".") || "Android".equals(f.getName())) continue;
            if (f.isDirectory()) {
                scanMediaRecursive(f, kind, out, depth + 1, max);
            } else if (matchesKind(f.getName(), kind)) {
                try {
                    JSONObject o = new JSONObject();
                    o.put("name", f.getName());
                    o.put("path", f.getAbsolutePath());
                    o.put("parentPath", f.getParent() != null ? f.getParent() : "");
                    o.put("size", f.length());
                    o.put("mtime", f.lastModified());
                    out.put(o);
                } catch (Exception ignored) {
                }
            }
        }
    }

    private boolean matchesKind(String name, String kind) {
        String lower = name.toLowerCase(Locale.US);
        if ("video".equals(kind)) return lower.matches(".*\\.(mp4|mkv|webm|avi|mov|m4v|ts|m2ts|flv|wmv|m3u8|mpd)$");
        if ("audio".equals(kind)) return lower.matches(".*\\.(mp3|flac|wav|ogg|m4a|m4b|aac|opus|wma)$");
        if ("image".equals(kind)) return lower.matches(".*\\.(jpg|jpeg|png|gif|webp|bmp)$");
        return true;
    }

    private boolean deleteRecursive(File f) {
        if (f == null || !f.exists()) return false;
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) {
                for (File k : kids) deleteRecursive(k);
            }
        }
        return f.delete();
    }

    private boolean copyRecursive(File src, File dst) throws Exception {
        if (src.isDirectory()) {
            if (!dst.exists() && !dst.mkdirs()) return false;
            File[] kids = src.listFiles();
            if (kids != null) {
                for (File k : kids) copyRecursive(k, new File(dst, k.getName()));
            }
            return true;
        }
        copyFileBytes(src, dst);
        return true;
    }

    private void copyFileBytes(File src, File dst) throws Exception {
        File p = dst.getParentFile();
        if (p != null && !p.exists()) p.mkdirs();
        try (InputStream in = new FileInputStream(src); FileOutputStream out = new FileOutputStream(dst)) {
            byte[] buf = new byte[32768];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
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

    private void acquireFtpLocks() {
        try {
            if (ftpWakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    ftpWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OmniVault:FtpWakeLock");
                    ftpWakeLock.setReferenceCounted(false);
                }
            }
            if (ftpWakeLock != null && !ftpWakeLock.isHeld()) {
                ftpWakeLock.acquire();
            }
        } catch (Exception e) {
            Log.w(TAG, "FTP WakeLock acquire failed", e);
        }
        try {
            if (ftpWifiLock == null) {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    ftpWifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "OmniVault:FtpWifiLock");
                    ftpWifiLock.setReferenceCounted(false);
                }
            }
            if (ftpWifiLock != null && !ftpWifiLock.isHeld()) {
                ftpWifiLock.acquire();
            }
        } catch (Exception e) {
            Log.w(TAG, "FTP WifiLock acquire failed", e);
        }
    }

    private void releaseFtpLocks() {
        try {
            if (ftpWakeLock != null && ftpWakeLock.isHeld()) {
                ftpWakeLock.release();
            }
        } catch (Exception ignored) {
        }
        try {
            if (ftpWifiLock != null && ftpWifiLock.isHeld()) {
                ftpWifiLock.release();
            }
        } catch (Exception ignored) {
        }
    }

    private void launchAuthUrl(String rawUrl) {
        String url = normalizeExternalUrl(rawUrl);
        if (url == null) return;
        // Ensure loopback server is listening on 127.0.0.1:8088 for the OAuth callback
        if (webConnectServer != null && !webConnectServer.isRunning()) {
            webConnectServer.startPreservingPin(8088, 600);
        }
        String lower = url.toLowerCase(Locale.US);
        boolean isMicrosoft = lower.contains("login.microsoftonline.com") || lower.contains("login.live.com");
        boolean isDropbox = lower.contains("www.dropbox.com/oauth2/authorize") || lower.contains("dropbox.com/oauth2/authorize");
        // Microsoft & Dropbox open cleanly inside OmniVault's in-app BrowserActivity (with D-pad cursor + soft keyboard)
        // and auto-close back to MainActivity as soon as WebConnectServer receives /oauth-callback/.
        if (isMicrosoft || isDropbox) {
            launchBrowser(url, true);
            return;
        }
        // Google (accounts.google.com) must launch in external browser / Custom Tab to avoid 403 disallowed_useragent.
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

    private boolean launchExternalPdfViewer(String path) {
        try {
            if (path == null || path.isEmpty()) return false;
            File f = new File(path);
            if (!f.exists()) return false;
            Uri uri = OmniFileProvider.uriForFile(f);
            Intent viewIntent = new Intent(Intent.ACTION_VIEW);
            viewIntent.setDataAndType(uri, "application/pdf");
            viewIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (viewIntent.resolveActivity(getPackageManager()) == null) {
                return false;
            }
            startActivity(viewIntent);
            return true;
        } catch (Exception e) {
            Log.w(TAG, "launchExternalPdfViewer failed: " + path, e);
            return false;
        }
    }

    private void emitSendToTvProgress(String id, String status, long downloaded, long total, String path, String error) {
        runOnUiThread(() -> {
            if (webView == null) return;
            try {
                JSONObject o = new JSONObject();
                o.put("id", id != null ? id : "");
                o.put("status", status != null ? status : "downloading");
                o.put("downloadedBytes", Math.max(0L, downloaded));
                o.put("totalBytes", Math.max(0L, total));
                if (path != null && !path.isEmpty()) o.put("path", path);
                if (error != null && !error.isEmpty()) o.put("error", error);
                webView.evaluateJavascript(
                        "window.__onNativeSendToTvProgress && window.__onNativeSendToTvProgress("
                                + JSONObject.quote(o.toString()) + ");",
                        null
                );
            } catch (Exception ignored) {
            }
        });
    }

    private static final long MAX_DOWNLOAD_BYTES = 2L * 1024L * 1024L * 1024L;
    private static final int MAX_REDIRECT_HOPS = 5;

    private static final class RangeNotSupportedException extends IOException {
        RangeNotSupportedException(String msg) { super(msg); }
    }

    private static boolean isLoopbackHost(String host) {
        if (host == null) return true;
        String h = host.toLowerCase(Locale.US);
        if ("localhost".equals(h) || "::1".equals(h) || "[::1]".equals(h) || "0.0.0.0".equals(h)) {
            return true;
        }
        return h.startsWith("127.");
    }

    private HttpURLConnection openFollowedConnection(String urlStr, String method, String rangeHeader) throws IOException {
        String current = urlStr;
        for (int hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
            URL u = new URL(current);
            String proto = u.getProtocol().toLowerCase(Locale.US);
            if (!"http".equals(proto) && !"https".equals(proto)) {
                throw new IOException("Blocked redirect to unsupported scheme: " + proto);
            }
            if (hop > 0 && isLoopbackHost(u.getHost())) {
                throw new IOException("Blocked redirect to loopback host");
            }
            HttpURLConnection conn = (HttpURLConnection) u.openConnection();
            conn.setRequestMethod(method);
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            if (rangeHeader != null && !rangeHeader.isEmpty()) {
                conn.setRequestProperty("Range", rangeHeader);
            }
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.trim().isEmpty()) {
                    throw new IOException("Redirect without Location header");
                }
                current = new URL(u, loc.trim()).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("Too many redirects");
    }

    private void downloadSendToTvAsync(final String id, final String urlStr, final String title, final String resolvedType) {
        ioPool.execute(() -> {
            emitSendToTvProgress(id, "downloading", 0L, 0L, null, null);
            File dest = null;
            try {
                File dir;
                if ("pdf".equals(resolvedType)) {
                    File pubDl = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                    if (pubDl != null && (pubDl.exists() || pubDl.mkdirs()) && pubDl.canWrite()) {
                        dir = pubDl;
                    } else {
                        dir = new File(getCacheDir(), "send-to-tv-pdfs");
                        if (!dir.exists()) //noinspection ResultOfMethodCallIgnored
                            dir.mkdirs();
                    }
                } else {
                    dir = webConnectServer != null ? webConnectServer.getDownloadDir()
                            : Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                    if (dir == null || (!dir.exists() && !dir.mkdirs())) {
                        dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    }
                    if (dir != null && !dir.exists()) //noinspection ResultOfMethodCallIgnored
                        dir.mkdirs();
                }

                String fileName = WebConnectServer.resolveDownloadFilename(urlStr, title, resolvedType);
                dest = WebConnectServer.allocateUniqueFile(dir, fileName);

                // Probe HEAD for content length and HTTP Range support (handles http <-> https redirects)
                long totalLen = -1L;
                boolean supportsRange = false;
                String finalUrl = urlStr;
                HttpURLConnection head = null;
                try {
                    head = openFollowedConnection(urlStr, "HEAD", null);
                    int hc = head.getResponseCode();
                    if (hc >= 200 && hc < 300) {
                        totalLen = head.getContentLengthLong();
                        String ar = head.getHeaderField("Accept-Ranges");
                        supportsRange = ar != null && ar.toLowerCase(Locale.US).contains("bytes");
                        finalUrl = head.getURL().toString();
                    }
                } catch (Exception ignored) {
                } finally {
                    if (head != null) head.disconnect();
                }

                if (totalLen > MAX_DOWNLOAD_BYTES) {
                    throw new IOException("File exceeds 2 GB download limit");
                }
                if (totalLen > 0) {
                    try {
                        StatFs sf = new StatFs(dir.getAbsolutePath());
                        long freeBytes = sf.getAvailableBytes();
                        if (freeBytes > 0 && totalLen > freeBytes - (16L * 1024L * 1024L)) {
                            throw new IOException("Not enough free storage space on TV");
                        }
                    } catch (IOException ioe) {
                        throw ioe;
                    } catch (Exception ignored) {
                    }
                }

                long downloaded;
                if (supportsRange && totalLen >= 2L * 1024L * 1024L) {
                    try {
                        downloaded = downloadMultiThreaded(id, finalUrl, dest, totalLen, 4);
                    } catch (RangeNotSupportedException fallback) {
                        Log.i(TAG, "Server ignored Range header; falling back to single-stream download");
                        downloaded = downloadSingleStream(id, finalUrl, dest, totalLen);
                    }
                } else {
                    downloaded = downloadSingleStream(id, finalUrl, dest, totalLen);
                }

                scanMediaFile(dest.getAbsolutePath());
                final String absPath = dest.getAbsolutePath();
                final String finalName = dest.getName();
                final long finalSize = downloaded;
                notifyNativeDownload(finalName, finalSize, urlStr);
                emitSendToTvProgress(id, "ready", finalSize, Math.max(finalSize, totalLen), absPath, null);

                runOnUiThread(() -> {
                    if (appLocked) return;
                    if ("apk".equals(resolvedType)) {
                        Intent i = new Intent(Intent.ACTION_VIEW);
                        i.setDataAndType(OmniFileProvider.uriForFile(new File(absPath)), "application/vnd.android.package-archive");
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        try {
                            startActivity(i);
                        } catch (Exception ex) {
                            Toast.makeText(MainActivity.this, "Enable Install Unknown Apps for OmniVault", Toast.LENGTH_LONG).show();
                        }
                    } else if ("pdf".equals(resolvedType)) {
                        launchExternalPdfViewer(absPath);
                    }
                });
            } catch (Exception e) {
                if (dest != null && dest.exists()) //noinspection ResultOfMethodCallIgnored
                    dest.delete();
                String msg = e.getMessage() != null ? e.getMessage() : "Download failed";
                Log.w(TAG, "Send-to-TV download failed: " + urlStr, e);
                emitSendToTvProgress(id, "error", 0L, 0L, null, msg);
            }
        });
    }

    private long downloadSingleStream(String id, String urlStr, File dest, long knownTotal) throws Exception {
        HttpURLConnection conn = openFollowedConnection(urlStr, "GET", null);
        int code = conn.getResponseCode();
        if (code < 200 || code >= 300) {
            conn.disconnect();
            throw new IOException("HTTP " + code);
        }
        long total = conn.getContentLengthLong() > 0 ? conn.getContentLengthLong() : knownTotal;
        if (total > MAX_DOWNLOAD_BYTES) {
            conn.disconnect();
            throw new IOException("File exceeds 2 GB download limit");
        }
        long done = 0L;
        long lastEmit = 0L;
        byte[] buf = new byte[65536];
        try (InputStream is = conn.getInputStream(); FileOutputStream fos = new FileOutputStream(dest)) {
            int n;
            while ((n = is.read(buf)) > 0) {
                done += n;
                if (done > MAX_DOWNLOAD_BYTES) {
                    throw new IOException("File exceeds 2 GB download limit");
                }
                fos.write(buf, 0, n);
                long now = System.currentTimeMillis();
                if (now - lastEmit > 250L) {
                    lastEmit = now;
                    emitSendToTvProgress(id, "downloading", done, Math.max(0L, total), null, null);
                }
            }
            fos.flush();
        } finally {
            conn.disconnect();
        }
        return done;
    }

    private long downloadMultiThreaded(String id, String urlStr, File dest, long totalLen, int threads) throws Exception {
        try (RandomAccessFile raf = new RandomAccessFile(dest, "rw")) {
            raf.setLength(totalLen);
        }
        final java.util.concurrent.atomic.AtomicLong doneAtomic = new java.util.concurrent.atomic.AtomicLong(0L);
        final java.util.concurrent.atomic.AtomicLong lastEmitAtomic = new java.util.concurrent.atomic.AtomicLong(0L);
        final java.util.concurrent.atomic.AtomicReference<Exception> errRef = new java.util.concurrent.atomic.AtomicReference<>(null);
        ExecutorService workers = Executors.newFixedThreadPool(threads);
        try {
            long chunkSize = (totalLen + threads - 1) / threads;
            java.util.List<java.util.concurrent.Future<?>> futures = new ArrayList<>();
            for (int i = 0; i < threads; i++) {
                final long start = i * chunkSize;
                final long end = Math.min(totalLen - 1, start + chunkSize - 1);
                if (start > end) break;
                futures.add(workers.submit(() -> {
                    HttpURLConnection conn = null;
                    try (RandomAccessFile part = new RandomAccessFile(dest, "rw")) {
                        part.seek(start);
                        conn = openFollowedConnection(urlStr, "GET", "bytes=" + start + "-" + end);
                        int code = conn.getResponseCode();
                        if (code == 200) {
                            throw new RangeNotSupportedException("Server returned 200 instead of 206");
                        }
                        if (code != 206) {
                            throw new IOException("HTTP " + code + " on range " + start + "-" + end);
                        }
                        String contentRange = conn.getHeaderField("Content-Range");
                        if (contentRange == null || !contentRange.toLowerCase(Locale.US).startsWith("bytes " + start + "-")) {
                            throw new RangeNotSupportedException("Unexpected Content-Range: " + contentRange);
                        }
                        try (InputStream is = conn.getInputStream()) {
                            byte[] buf = new byte[65536];
                            long remaining = end - start + 1;
                            while (remaining > 0 && errRef.get() == null) {
                                int n = is.read(buf, 0, (int) Math.min(buf.length, remaining));
                                if (n < 0) break;
                                part.write(buf, 0, n);
                                remaining -= n;
                                long done = doneAtomic.addAndGet(n);
                                long now = System.currentTimeMillis();
                                long prev = lastEmitAtomic.get();
                                if (now - prev > 250L && lastEmitAtomic.compareAndSet(prev, now)) {
                                    emitSendToTvProgress(id, "downloading", done, totalLen, null, null);
                                }
                            }
                        }
                    } catch (Exception e) {
                        errRef.compareAndSet(null, e);
                    } finally {
                        if (conn != null) conn.disconnect();
                    }
                }));
            }
            for (java.util.concurrent.Future<?> f : futures) {
                f.get();
            }
            if (errRef.get() != null) {
                throw errRef.get();
            }
            return doneAtomic.get();
        } finally {
            workers.shutdownNow();
        }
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

    static void notifyNativeOAuth(final String provider, final String accountId, final String accessToken, final String code) {
        final MainActivity activity = activeInstance.get();
        if (activity == null) return;
        activity.runOnUiThread(() -> {
            if (activity.webView == null) return;
            String js = "window.__OMNIVAULT_NATIVE__=true;"
                    + "if(typeof window.__onNativeOAuth==='function'){"
                    + "window.__onNativeOAuth("
                    + JSONObject.quote(provider != null ? provider : "") + ","
                    + JSONObject.quote(accountId != null ? accountId : "") + ","
                    + JSONObject.quote(accessToken != null ? accessToken : "") + ","
                    + JSONObject.quote(code != null ? code : "")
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

        // Deterministic native DPAD_CENTER / Gamepad A short-press vs >=420ms long-press handler:
        // guarantees a long press ONLY opens the context menu and never triggers a click/open beneath it.
        if (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_BUTTON_A) {
            if (nativeEnterPassthrough) {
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
            if (action == KeyEvent.ACTION_DOWN) {
                if (event.getRepeatCount() == 0) {
                    centerHandler.removeCallbacks(centerLongPressRunnable);
                    centerDownActive = true;
                    centerLongFired = false;
                    centerHandler.postDelayed(centerLongPressRunnable, 420L);
                } else if (!centerLongFired && (event.getFlags() & KeyEvent.FLAG_LONG_PRESS) != 0) {
                    centerHandler.removeCallbacks(centerLongPressRunnable);
                    centerLongFired = true;
                    webView.evaluateJavascript("window.__ovNativeMenu && window.__ovNativeMenu();", null);
                }
                return true;
            }
            if (action == KeyEvent.ACTION_UP) {
                centerHandler.removeCallbacks(centerLongPressRunnable);
                boolean fired = centerLongFired;
                boolean wasDown = centerDownActive;
                centerDownActive = false;
                centerLongFired = false;
                if (wasDown && !fired && (event.getFlags() & KeyEvent.FLAG_CANCELED) == 0) {
                    webView.evaluateJavascript("window.__ovNativeOk && window.__ovNativeOk();", null);
                }
                return true;
            }
            return true;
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
        if (keyCode == KeyEvent.KEYCODE_MEDIA_NEXT) {
            if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                dispatchJsKey("MediaTrackNext");
            }
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_MEDIA_PREVIOUS) {
            if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                dispatchJsKey("MediaTrackPrevious");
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
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (webView != null && (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE
                || level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND)) {
            runOnUiThread(() -> {
                if (webView != null) {
                    webView.clearCache(false);
                }
            });
        }
    }

    @Override
    protected void onDestroy() {
        ioPool.shutdownNow();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP && mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
            mediaSession = null;
        }
        centerHandler.removeCallbacks(centerLongPressRunnable);
        centerDownActive = false;
        if (webConnectServer != null) {
            webConnectServer.stop();
            webConnectServer = null;
        }
        if (ftpServer != null) {
            ftpServer.stop();
            ftpServer = null;
        }
        releaseFtpLocks();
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
