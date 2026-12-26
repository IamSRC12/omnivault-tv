package app.omnivault.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.SystemClock;
import android.text.InputType;
import android.text.TextUtils;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Fullscreen Android TV / Fire TV WebView browser with D-pad virtual cursor,
 * built-in host-based ad-blocker, fullscreen video support, loopback OAuth
 * callback detection, and automatic DownloadManager handoff to OmniVault.
 */
public class BrowserActivity extends Activity {

    public static final String EXTRA_URL = "url";
    public static final String EXTRA_AUTH_MODE = "auth_mode";

    private static final String TAG = "OmniVaultBrowser";
    private static final int FILE_CHOOSER_REQUEST = 2001;

    private static final int BG_OBSIDIAN = Color.parseColor("#090A0D");
    private static final int BG_BAR = Color.parseColor("#12141B");
    private static final int BG_INPUT = Color.parseColor("#090A0D");
    private static final int BORDER = Color.parseColor("#2A2E3A");
    private static final int AMBER = Color.parseColor("#E5A952");
    private static final int INK = Color.parseColor("#F4F6FA");
    private static final int INK_DIM = Color.parseColor("#A5ADBE");

    private static final Set<String> AD_HOSTS = new HashSet<>(Arrays.asList(
            "doubleclick.net",
            "googlesyndication.com",
            "googleadservices.com",
            "adservice.google.com",
            "googletagmanager.com",
            "google-analytics.com",
            "taboola.com",
            "outbrain.com",
            "adnxs.com",
            "adsrvr.org",
            "criteo.com",
            "criteo.net",
            "pubmatic.com",
            "rubiconproject.com",
            "openx.net",
            "casalemedia.com",
            "advertising.com",
            "scorecardresearch.com",
            "quantserve.com",
            "zedo.com",
            "popads.net",
            "popcash.net",
            "propellerads.com",
            "exoclick.com",
            "trafficjunky.net",
            "mgid.com",
            "revcontent.com",
            "chartbeat.com",
            "hotjar.com",
            "mixpanel.com",
            "segment.io",
            "ads.yahoo.com",
            "adsystem.com",
            "amazon-adsystem.com",
            "moatads.com",
            "integralads.com",
            "doubleverify.com",
            "imasdk.googleapis.com",
            "pagead2.googlesyndication.com",
            "tpc.googlesyndication.com"
    ));

    private FrameLayout rootLayout;
    private LinearLayout mainColumn;
    private LinearLayout topBar;
    private ProgressBar progressBar;
    private FrameLayout webContainer;
    private WebView webView;
    private CursorView cursorView;
    private EditText urlInput;
    private Button adBlockBtn;
    private Button cursorBtn;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private ValueCallback<Uri[]> filePathCallback;

    private final AtomicInteger blockedCount = new AtomicInteger(0);
    private boolean adBlockEnabled = true;
    private boolean cursorMode = true;
    private boolean authMode = false;

    private float cursorX = 0f;
    private float cursorY = 0f;
    private int cursorRepeat = 0;
    private long lastBlockedUiUpdateMs = 0L;

    @SuppressLint("SetJavaScriptEnabled")
    @SuppressWarnings("deprecation")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        requestWindowFeature(Window.FEATURE_NO_TITLE);
        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        window.getDecorView().setBackgroundColor(BG_OBSIDIAN);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            window.setStatusBarColor(BG_OBSIDIAN);
            window.setNavigationBarColor(BG_OBSIDIAN);
        }

        Intent intent = getIntent();
        String initialUrl = normalizeUrl(intent != null ? intent.getStringExtra(EXTRA_URL) : null);
        authMode = intent != null && intent.getBooleanExtra(EXTRA_AUTH_MODE, false);

        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(BG_OBSIDIAN);

        mainColumn = new LinearLayout(this);
        mainColumn.setOrientation(LinearLayout.VERTICAL);
        mainColumn.setBackgroundColor(BG_OBSIDIAN);

        topBar = buildTopBar();
        mainColumn.addView(topBar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(48)));

        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        progressBar.setProgress(0);
        progressBar.setVisibility(View.GONE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            progressBar.setProgressTintList(android.content.res.ColorStateList.valueOf(AMBER));
            progressBar.setProgressBackgroundTintList(android.content.res.ColorStateList.valueOf(BG_BAR));
        }
        mainColumn.addView(progressBar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(2)));

        webContainer = new FrameLayout(this);
        webContainer.setBackgroundColor(BG_OBSIDIAN);

        webView = new WebView(this);
        webView.setBackgroundColor(BG_OBSIDIAN);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        configureWebView(webView);

        cursorView = new CursorView(this);
        cursorView.setClickable(false);
        cursorView.setFocusable(false);
        cursorView.setVisibility(cursorMode ? View.VISIBLE : View.GONE);

        webContainer.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        webContainer.addView(cursorView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        mainColumn.addView(webContainer, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        rootLayout.addView(mainColumn, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(rootLayout);
        applyImmersiveFullscreen();

        webContainer.post(() -> {
            cursorX = webContainer.getWidth() * 0.5f;
            cursorY = webContainer.getHeight() * 0.45f;
            cursorView.setCursor(cursorX, cursorY, cursorMode);
        });

        urlInput.setText(initialUrl);
        webView.loadUrl(initialUrl);
        webView.requestFocus();
    }

    private LinearLayout buildTopBar() {
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(BG_BAR);
        bar.setPadding(dp(8), dp(6), dp(8), dp(6));

        Button backBtn = makeBarButton("\u2190");
        backBtn.setOnClickListener(v -> {
            if (webView.canGoBack()) webView.goBack();
        });
        bar.addView(backBtn, barBtnLp(dp(38), dp(4)));

        Button fwdBtn = makeBarButton("\u2192");
        fwdBtn.setOnClickListener(v -> {
            if (webView.canGoForward()) webView.goForward();
        });
        bar.addView(fwdBtn, barBtnLp(dp(38), dp(4)));

        Button reloadBtn = makeBarButton("\u21BB");
        reloadBtn.setOnClickListener(v -> webView.reload());
        bar.addView(reloadBtn, barBtnLp(dp(38), dp(6)));

        adBlockBtn = makeBarButton(adBlockLabel());
        adBlockBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        adBlockBtn.setPadding(dp(10), 0, dp(10), 0);
        adBlockBtn.setOnClickListener(v -> {
            adBlockEnabled = !adBlockEnabled;
            adBlockBtn.setText(adBlockLabel());
            Toast.makeText(this, adBlockEnabled ? "Ad-Blocker ON" : "Ad-Blocker OFF", Toast.LENGTH_SHORT).show();
        });
        bar.addView(adBlockBtn, barBtnLp(ViewGroup.LayoutParams.WRAP_CONTENT, dp(6)));

        cursorBtn = makeBarButton(cursorMode ? "Cursor: ON" : "Cursor: OFF");
        cursorBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        cursorBtn.setPadding(dp(10), 0, dp(10), 0);
        cursorBtn.setOnClickListener(v -> toggleCursorMode());
        bar.addView(cursorBtn, barBtnLp(ViewGroup.LayoutParams.WRAP_CONTENT, dp(6)));

        urlInput = new EditText(this);
        urlInput.setSingleLine(true);
        urlInput.setTextColor(INK);
        urlInput.setHintTextColor(INK_DIM);
        urlInput.setHint("Enter URL or search…");
        urlInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        urlInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        urlInput.setImeOptions(EditorInfo.IME_ACTION_GO);
        urlInput.setPadding(dp(12), dp(4), dp(12), dp(4));
        urlInput.setBackground(makeInputBackground());
        urlInput.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_GO
                    || actionId == EditorInfo.IME_ACTION_DONE
                    || (event != null && event.getKeyCode() == KeyEvent.KEYCODE_ENTER && event.getAction() == KeyEvent.ACTION_DOWN)) {
                String target = normalizeUrl(urlInput.getText().toString());
                webView.loadUrl(target);
                webView.requestFocus();
                return true;
            }
            return false;
        });
        LinearLayout.LayoutParams urlLp = new LinearLayout.LayoutParams(0, dp(34), 1f);
        urlLp.rightMargin = dp(6);
        bar.addView(urlInput, urlLp);

        Button closeBtn = makeBarButton("\u00D7");
        closeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        closeBtn.setOnClickListener(v -> finish());
        bar.addView(closeBtn, barBtnLp(dp(38), 0));

        return bar;
    }

    private Button makeBarButton(String label) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextColor(INK);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        b.setGravity(Gravity.CENTER);
        b.setFocusable(true);
        b.setFocusableInTouchMode(false);
        b.setPadding(dp(4), 0, dp(4), 0);
        b.setBackground(makeButtonBackground());
        return b;
    }

    private LinearLayout.LayoutParams barBtnLp(int width, int rightMargin) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(width, dp(34));
        lp.rightMargin = rightMargin;
        return lp;
    }

    private StateListDrawable makeButtonBackground() {
        GradientDrawable focused = new GradientDrawable();
        focused.setColor(Color.parseColor("#2A2215"));
        focused.setCornerRadius(dp(6));
        focused.setStroke(dp(2), AMBER);

        GradientDrawable pressed = new GradientDrawable();
        pressed.setColor(Color.parseColor("#3B2E1A"));
        pressed.setCornerRadius(dp(6));
        pressed.setStroke(dp(2), AMBER);

        GradientDrawable normal = new GradientDrawable();
        normal.setColor(Color.parseColor("#1A1D26"));
        normal.setCornerRadius(dp(6));
        normal.setStroke(dp(1), BORDER);

        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_pressed}, pressed);
        states.addState(new int[]{android.R.attr.state_focused}, focused);
        states.addState(new int[]{}, normal);
        return states;
    }

    private StateListDrawable makeInputBackground() {
        GradientDrawable focused = new GradientDrawable();
        focused.setColor(BG_INPUT);
        focused.setCornerRadius(dp(6));
        focused.setStroke(dp(2), AMBER);

        GradientDrawable normal = new GradientDrawable();
        normal.setColor(BG_INPUT);
        normal.setCornerRadius(dp(6));
        normal.setStroke(dp(1), BORDER);

        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_focused}, focused);
        states.addState(new int[]{}, normal);
        return states;
    }

    @SuppressLint("SetJavaScriptEnabled")
    @SuppressWarnings("deprecation")
    private void configureWebView(WebView wv) {
        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
            CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true);
        }

        wv.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (adBlockEnabled && request != null && request.getUrl() != null) {
                    if (isBlockedUrl(request.getUrl())) {
                        onAdBlocked();
                        return emptyResponse();
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, String url) {
                if (adBlockEnabled && url != null) {
                    if (isBlockedUrl(Uri.parse(url))) {
                        onAdBlocked();
                        return emptyResponse();
                    }
                }
                return super.shouldInterceptRequest(view, url);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleNavigation(request != null && request.getUrl() != null ? request.getUrl().toString() : null);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleNavigation(url);
            }

            private boolean handleNavigation(String url) {
                if (url == null || url.isEmpty()) return false;
                if (maybeInterceptOAuth(url)) return true;
                String lower = url.toLowerCase(Locale.US);
                if (lower.startsWith("http://") || lower.startsWith("https://")
                        || lower.startsWith("about:") || lower.startsWith("data:") || lower.startsWith("blob:")) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                } catch (Exception ignored) {
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                if (url != null && !urlInput.hasFocus()) {
                    urlInput.setText(url);
                }
                progressBar.setVisibility(View.VISIBLE);
                maybeInterceptOAuth(url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url != null && !urlInput.hasFocus()) {
                    urlInput.setText(url);
                }
                progressBar.setVisibility(View.GONE);
            }
        });

        wv.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                progressBar.setProgress(newProgress);
                progressBar.setVisibility(newProgress < 100 ? View.VISIBLE : View.GONE);
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                customView = view;
                customViewCallback = callback;
                mainColumn.setVisibility(View.GONE);
                rootLayout.addView(view, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                applyImmersiveFullscreen();
            }

            @Override
            public void onHideCustomView() {
                exitCustomView();
            }

            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                try {
                    startActivityForResult(Intent.createChooser(i, "Select file"), FILE_CHOOSER_REQUEST);
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
                return true;
            }
        });

        wv.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
                startFileDownload(url, userAgent, contentDisposition, mimetype, contentLength);
            }
        });
    }

    private boolean isBlockedUrl(Uri uri) {
        String host = uri.getHost();
        if (host == null || host.isEmpty()) return false;
        host = host.toLowerCase(Locale.US);
        String path = uri.getPath() != null ? uri.getPath().toLowerCase(Locale.US) : "";

        // Block Facebook pixel / tracker endpoint specifically
        if ((host.equals("facebook.net") || host.endsWith(".facebook.net")) && path.startsWith("/tr")) {
            return true;
        }
        if ((host.equals("facebook.com") || host.endsWith(".facebook.com")) && path.startsWith("/tr")) {
            return true;
        }

        if (AD_HOSTS.contains(host)) return true;
        int dot = host.indexOf('.');
        while (dot >= 0) {
            String parent = host.substring(dot + 1);
            if (AD_HOSTS.contains(parent)) return true;
            dot = host.indexOf('.', dot + 1);
        }
        return false;
    }

    private void onAdBlocked() {
        final int count = blockedCount.incrementAndGet();
        long now = SystemClock.elapsedRealtime();
        if (now - lastBlockedUiUpdateMs >= 250L || count <= 5) {
            lastBlockedUiUpdateMs = now;
            runOnUiThread(() -> adBlockBtn.setText(adBlockLabel()));
        }
    }

    private String adBlockLabel() {
        return adBlockEnabled ? "AdBlock: " + blockedCount.get() : "AdBlock: OFF";
    }

    private WebResourceResponse emptyResponse() {
        return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
    }

    private boolean maybeInterceptOAuth(String url) {
        if (url == null) return false;
        boolean looksLikeCallback = url.contains("/oauth-callback")
                || (authMode && (url.contains("access_token=") || url.contains("code=")));
        if (!looksLikeCallback) return false;

        Uri uri = Uri.parse(url);
        String host = uri.getHost() != null ? uri.getHost().toLowerCase(Locale.US) : "";
        boolean isLoopback = "127.0.0.1".equals(host) || "localhost".equals(host);
        if (!isLoopback && !url.contains("oauth_provider=")) return false;

        String fragment = uri.getFragment();
        String accessToken = extractQueryValue(fragment, "access_token");
        if (accessToken == null || accessToken.isEmpty()) {
            accessToken = uri.getQueryParameter("access_token");
        }
        String provider = uri.getQueryParameter("oauth_provider");
        if (provider == null || provider.isEmpty()) {
            provider = uri.getQueryParameter("provider");
        }
        if (provider == null || provider.isEmpty()) {
            provider = extractQueryValue(fragment, "state");
        }
        if (provider == null || provider.isEmpty()) {
            provider = uri.getQueryParameter("state");
        }
        if (accessToken != null && !accessToken.isEmpty()) {
            MainActivity.notifyNativeOAuth(provider != null ? provider : "", accessToken);
            Toast.makeText(this, "Signed in! Returning to OmniVault…", Toast.LENGTH_SHORT).show();
            finish();
            return true;
        }
        return false;
    }

    private String extractQueryValue(String query, String key) {
        if (query == null || query.isEmpty()) return null;
        String[] parts = query.split("&");
        for (String p : parts) {
            int eq = p.indexOf('=');
            if (eq > 0 && p.substring(0, eq).equals(key)) {
                return Uri.decode(p.substring(eq + 1));
            }
        }
        return null;
    }

    private void startFileDownload(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
        String guessed = URLUtil.guessFileName(url, contentDisposition, mimetype);
        String filename = WebConnectServer.sanitizeFilename(guessed);
        if (filename.isEmpty()) {
            filename = "download-" + System.currentTimeMillis();
        }
        Toast.makeText(this, "Downloading " + filename + "…", Toast.LENGTH_SHORT).show();

        final String finalName = filename;
        try {
            DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            if (dm != null) {
                DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                req.setTitle(finalName);
                req.setDescription("OmniVault Browser download");
                req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                if (!TextUtils.isEmpty(mimetype)) req.setMimeType(mimetype);
                if (!TextUtils.isEmpty(userAgent)) req.addRequestHeader("User-Agent", userAgent);
                String cookies = CookieManager.getInstance().getCookie(url);
                if (!TextUtils.isEmpty(cookies)) req.addRequestHeader("Cookie", cookies);
                req.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, finalName);
                dm.enqueue(req);
                MainActivity.notifyNativeDownload(finalName, Math.max(0L, contentLength), url);
                return;
            }
        } catch (Exception e) {
            Log.w(TAG, "DownloadManager unavailable, using direct stream: " + e.getMessage());
        }

        // Fallback direct stream download (useful on stripped Fire OS builds)
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                if (!TextUtils.isEmpty(userAgent)) conn.setRequestProperty("User-Agent", userAgent);
                String cookies = CookieManager.getInstance().getCookie(url);
                if (!TextUtils.isEmpty(cookies)) conn.setRequestProperty("Cookie", cookies);
                conn.connect();

                File ext = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                File dir = ext != null ? ext : new File(getFilesDir(), "downloads");
                if (!dir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    dir.mkdirs();
                }
                File dest = WebConnectServer.allocateUniqueFile(dir, finalName);
                long total = 0L;
                try (InputStream is = conn.getInputStream();
                     FileOutputStream fos = new FileOutputStream(dest)) {
                    byte[] buf = new byte[16 * 1024];
                    int r;
                    while ((r = is.read(buf)) >= 0) {
                        fos.write(buf, 0, r);
                        total += r;
                    }
                    fos.flush();
                }
                MainActivity.notifyNativeDownload(dest.getName(), total, url);
                runOnUiThread(() -> Toast.makeText(this, "Saved " + dest.getName(), Toast.LENGTH_SHORT).show());
            } catch (Exception ex) {
                Log.e(TAG, "Fallback download failed", ex);
                runOnUiThread(() -> Toast.makeText(this, "Download failed: " + ex.getMessage(), Toast.LENGTH_LONG).show());
            } finally {
                if (conn != null) conn.disconnect();
            }
        }, "ov-browser-dl").start();
    }

    private void toggleCursorMode() {
        cursorMode = !cursorMode;
        cursorBtn.setText(cursorMode ? "Cursor: ON" : "Cursor: OFF");
        cursorView.setCursor(cursorX, cursorY, cursorMode);
        cursorView.setVisibility(cursorMode ? View.VISIBLE : View.GONE);
        if (cursorMode) {
            webView.requestFocus();
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        final int keyCode = event.getKeyCode();
        final int action = event.getAction();

        if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_BUTTON_B) {
            if (action == KeyEvent.ACTION_UP) {
                if (customView != null) {
                    exitCustomView();
                } else if (urlInput.hasFocus()) {
                    webView.requestFocus();
                } else if (webView.canGoBack()) {
                    webView.goBack();
                } else {
                    finish();
                }
            }
            return true;
        }

        if (keyCode == KeyEvent.KEYCODE_MENU && action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
            toggleCursorMode();
            return true;
        }

        boolean inTopBar = topBar.hasFocus();
        if (cursorMode && customView == null && !inTopBar) {
            if (keyCode == KeyEvent.KEYCODE_DPAD_UP
                    || keyCode == KeyEvent.KEYCODE_DPAD_DOWN
                    || keyCode == KeyEvent.KEYCODE_DPAD_LEFT
                    || keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
                if (action == KeyEvent.ACTION_DOWN) {
                    cursorRepeat = event.getRepeatCount();
                    float step = dpF(Math.min(38f, 10f + cursorRepeat * 2.2f));
                    int w = webContainer.getWidth();
                    int h = webContainer.getHeight();
                    if (w > 0 && h > 0) {
                        if (keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
                            cursorX = Math.max(0f, cursorX - step);
                        } else if (keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
                            cursorX = Math.min(w - 1f, cursorX + step);
                        } else if (keyCode == KeyEvent.KEYCODE_DPAD_UP) {
                            if (cursorY <= dpF(2f)) {
                                urlInput.requestFocus();
                                return true;
                            }
                            cursorY = Math.max(0f, cursorY - step);
                            if (cursorY < dpF(48f)) {
                                webView.scrollBy(0, -dp(28));
                            }
                        } else if (keyCode == KeyEvent.KEYCODE_DPAD_DOWN) {
                            cursorY = Math.min(h - 1f, cursorY + step);
                            if (cursorY > h - dpF(48f)) {
                                webView.scrollBy(0, dp(28));
                            }
                        }
                        cursorView.setCursor(cursorX, cursorY, true);
                    }
                } else if (action == KeyEvent.ACTION_UP) {
                    cursorRepeat = 0;
                }
                return true;
            }

            if (keyCode == KeyEvent.KEYCODE_DPAD_CENTER
                    || keyCode == KeyEvent.KEYCODE_ENTER
                    || keyCode == KeyEvent.KEYCODE_BUTTON_A) {
                if (action == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                    synthesizeTap(cursorX, cursorY);
                }
                return true;
            }
        }

        // Moving down out of topBar returns to webview cursor smoothly
        if (inTopBar && keyCode == KeyEvent.KEYCODE_DPAD_DOWN && action == KeyEvent.ACTION_DOWN) {
            webView.requestFocus();
            if (cursorMode) {
                cursorY = Math.max(dpF(24f), cursorY);
                cursorView.setCursor(cursorX, cursorY, true);
            }
            return true;
        }

        return super.dispatchKeyEvent(event);
    }

    private void synthesizeTap(float x, float y) {
        cursorView.triggerTapPulse();
        long downTime = SystemClock.uptimeMillis();
        MotionEvent down = MotionEvent.obtain(downTime, downTime, MotionEvent.ACTION_DOWN, x, y, 0);
        MotionEvent up = MotionEvent.obtain(downTime, downTime + 45, MotionEvent.ACTION_UP, x, y, 0);
        webView.dispatchTouchEvent(down);
        webView.dispatchTouchEvent(up);
        down.recycle();
        up.recycle();
    }

    private void exitCustomView() {
        if (customView == null) return;
        rootLayout.removeView(customView);
        customView = null;
        mainColumn.setVisibility(View.VISIBLE);
        if (customViewCallback != null) {
            customViewCallback.onCustomViewHidden();
            customViewCallback = null;
        }
        webView.requestFocus();
        applyImmersiveFullscreen();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (filePathCallback != null) {
                Uri[] results = null;
                if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    private static String normalizeUrl(String raw) {
        if (raw == null || raw.trim().isEmpty()) return "https://duckduckgo.com";
        String u = raw.trim();
        String lower = u.toLowerCase(Locale.US);
        if (lower.startsWith("http://") || lower.startsWith("https://")) return u;
        if (u.contains(" ") || !u.contains(".")) {
            return "https://duckduckgo.com/?q=" + Uri.encode(u);
        }
        return "https://" + u;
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

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    private float dpF(float value) {
        return TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics());
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        applyImmersiveFullscreen();
    }

    @Override
    protected void onPause() {
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
        if (webView != null) {
            webContainer.removeView(webView);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    /** Crisp TV-friendly amber-ringed pointer overlay. */
    private static class CursorView extends View {
        private final Paint fillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint strokePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint ringPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path pointer = new Path();
        private float x = 0f;
        private float y = 0f;
        private boolean visible = true;
        private long pulseStartMs = 0L;

        CursorView(Context context) {
            super(context);
            fillPaint.setColor(Color.WHITE);
            fillPaint.setStyle(Paint.Style.FILL);

            strokePaint.setColor(BG_OBSIDIAN);
            strokePaint.setStyle(Paint.Style.STROKE);
            strokePaint.setStrokeWidth(3f);

            ringPaint.setColor(AMBER);
            ringPaint.setStyle(Paint.Style.STROKE);
            ringPaint.setStrokeWidth(4f);
        }

        void setCursor(float x, float y, boolean visible) {
            this.x = x;
            this.y = y;
            this.visible = visible;
            invalidate();
        }

        void triggerTapPulse() {
            this.pulseStartMs = SystemClock.uptimeMillis();
            invalidate();
        }

        @Override
        protected void onDraw(Canvas canvas) {
            if (!visible) return;
            long elapsed = SystemClock.uptimeMillis() - pulseStartMs;
            if (pulseStartMs > 0L && elapsed < 260L) {
                float t = elapsed / 260f;
                ringPaint.setAlpha((int) ((1f - t) * 230));
                canvas.drawCircle(x, y, 10f + t * 28f, ringPaint);
                postInvalidateDelayed(16);
            }

            float scale = getResources().getDisplayMetrics().density;
            pointer.reset();
            pointer.moveTo(x, y);
            pointer.lineTo(x, y + 18f * scale);
            pointer.lineTo(x + 5f * scale, y + 13.5f * scale);
            pointer.lineTo(x + 12.5f * scale, y + 13.5f * scale);
            pointer.close();

            canvas.drawPath(pointer, fillPaint);
            canvas.drawPath(pointer, strokePaint);
        }
    }
}
