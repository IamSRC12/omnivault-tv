package app.omnivault.tv;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.StatFs;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Base64;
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

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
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
    private static final int PERMISSION_REQUEST = 1002;

    private static WeakReference<MainActivity> activeInstance = new WeakReference<>(null);

    private FrameLayout rootLayout;
    private WebView webView;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private ValueCallback<Uri[]> filePathCallback;
    private WebConnectServer webConnectServer;
    private long lastRootBackMs = 0L;
    private final Handler centerHandler = new Handler(Looper.getMainLooper());
    private volatile boolean nativeEnterPassthrough = false;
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
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            WebView.setWebContentsDebuggingEnabled(true);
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
                        JSONObject o = new JSONObject();
                        o.put("name", f.getName());
                        o.put("path", f.getAbsolutePath());
                        o.put("isDir", f.isDirectory());
                        o.put("size", f.isDirectory() ? 0L : f.length());
                        if (f.isDirectory()) {
                            String[] kids = f.list();
                            o.put("childCount", kids != null ? kids.length : 0);
                        }
                        o.put("mtime", f.lastModified());
                        o.put("hidden", f.isHidden() || f.getName().startsWith("."));
                        o.put("readable", f.canRead());
                        arr.put(o);
                    }
                }
                return arr.toString();
            } catch (Exception e) {
                Log.w(TAG, "listDir failed: " + path, e);
                return "[]";
            }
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
                return copyRecursive(src, dst);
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
                if (src.renameTo(dst)) return true;
                if (copyRecursive(src, dst)) return deleteRecursive(src);
                return false;
            } catch (Exception e) {
                return false;
            }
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
        if ("video".equals(kind)) return lower.matches(".*\\.(mp4|mkv|webm|mov|avi|m3u8|mpd|ts)$");
        if ("audio".equals(kind)) return lower.matches(".*\\.(mp3|flac|wav|ogg|m4a|m4b|aac|opus)$");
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
        centerHandler.removeCallbacks(centerLongPressRunnable);
        centerDownActive = false;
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
