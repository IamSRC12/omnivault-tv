package app.omnivault.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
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
import android.view.inputmethod.InputMethodManager;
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
import android.widget.TextView;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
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
    private static WeakReference<BrowserActivity> activeAuthBrowser = new WeakReference<>(null);

    static void finishActiveAuthBrowser() {
        final BrowserActivity b = activeAuthBrowser.get();
        if (b != null) {
            b.runOnUiThread(() -> {
                if (!b.isFinishing()) {
                    b.finish();
                }
            });
        }
    }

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
    private static class DownloadEntry {
        String name;
        String path;
        long totalBytes;
        long downloadedBytes;
        String status; // "downloading" | "done" | "failed"
    }

    private LinearLayout dlBanner;
    private TextView dlBannerText;
    private final List<DownloadEntry> downloadHistory = new ArrayList<>();
    private int lastProgressShown = -1;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private ValueCallback<Uri[]> filePathCallback;

    private final AtomicInteger blockedCount = new AtomicInteger(0);
    private boolean adBlockEnabled = true;
    private boolean cursorMode = true;
    private boolean scrollMode = false;
    private boolean authMode = false;
    private int overscanPct = 4;

    private float cursorX = 0f;
    private float cursorY = 0f;
    private int cursorRepeat = 0;
    private long lastBlockedUiUpdateMs = 0L;
    private long lastOkDownMs = 0L;
    private SharedPreferences prefs;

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
        if (authMode) {
            activeAuthBrowser = new WeakReference<>(this);
        }
        prefs = getSharedPreferences("ov_browser", MODE_PRIVATE);
        overscanPct = prefs.getInt("overscan_pct", 4);

        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(BG_OBSIDIAN);

        mainColumn = new LinearLayout(this);
        mainColumn.setOrientation(LinearLayout.VERTICAL);
        mainColumn.setBackgroundColor(BG_OBSIDIAN);
        applyOverscanPadding();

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

        // Persistent download indicator bar showing active download + exact save path
        dlBanner = new LinearLayout(this);
        dlBanner.setOrientation(LinearLayout.HORIZONTAL);
        dlBanner.setGravity(Gravity.CENTER_VERTICAL);
        dlBanner.setBackgroundColor(Color.parseColor("#181A22"));
        dlBanner.setPadding(dp(12), dp(8), dp(12), dp(8));
        dlBanner.setVisibility(View.GONE);
        dlBannerText = new TextView(this);
        dlBannerText.setTextColor(AMBER);
        dlBannerText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        dlBannerText.setSingleLine(true);
        dlBannerText.setEllipsize(TextUtils.TruncateAt.MIDDLE);
        dlBanner.addView(dlBannerText, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        Button dlDismiss = makeBarButton("Downloads");
        dlDismiss.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        dlDismiss.setPadding(dp(8), 0, dp(8), 0);
        dlDismiss.setOnClickListener(v -> showDownloadsDialog());
        dlBanner.addView(dlDismiss, barBtnLp(ViewGroup.LayoutParams.WRAP_CONTENT, dp(6)));
        Button dlHide = makeBarButton("\u00D7");
        dlHide.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        dlHide.setOnClickListener(v -> dlBanner.setVisibility(View.GONE));
        dlBanner.addView(dlHide, barBtnLp(dp(32), 0));
        mainColumn.addView(dlBanner, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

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
        cursorBtn.setOnClickListener(v -> {
            if (!cursorMode) {
                cursorMode = true;
                scrollMode = false;
            } else if (!scrollMode) {
                scrollMode = true;
            } else {
                cursorMode = false;
                scrollMode = false;
            }
            updateCursorButtonLabel();
            cursorView.setMode(scrollMode);
            cursorView.setCursor(cursorX, cursorY, cursorMode);
            cursorView.setVisibility(cursorMode ? View.VISIBLE : View.GONE);
            if (cursorMode) webView.requestFocus();
            Toast.makeText(this, !cursorMode ? "Cursor OFF" : (scrollMode ? "Scroll Mode (▲/▼ to scroll)" : "Cursor Mode (OK to click)"), Toast.LENGTH_SHORT).show();
        });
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

        Button menuBtn = makeBarButton("\u2261");
        menuBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        menuBtn.setOnClickListener(v -> showBrowserMenu());
        bar.addView(menuBtn, barBtnLp(dp(38), dp(6)));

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
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setRenderPriority(WebSettings.RenderPriority.HIGH);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            s.setOffscreenPreRaster(false);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
            CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true);
        }

        wv.setWebViewClient(new WebViewClient() {
            private WebResourceResponse interceptLocalFile(Uri uri) {
                if (uri == null || !"appassets.omnivault.local".equals(uri.getHost())) return null;
                if (!"/__local".equals(uri.getPath())) return null;
                String filePath = uri.getQueryParameter("path");
                if (filePath == null || filePath.isEmpty()) return null;
                File f = new File(filePath);
                if (!f.exists() || !f.isFile() || !f.canRead()) return null;
                try {
                    String mime = MainActivity.guessLocalMime(f.getName());
                    String encoding = (mime.startsWith("text/") || "application/javascript".equals(mime) || "application/json".equals(mime) || "application/xml".equals(mime)) ? "UTF-8" : null;
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Cache-Control", "no-store");
                    return new WebResourceResponse(mime, encoding, 200, "OK", headers, new java.io.FileInputStream(f));
                } catch (Exception e) {
                    return null;
                }
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (request != null && request.getUrl() != null) {
                    WebResourceResponse local = interceptLocalFile(request.getUrl());
                    if (local != null) return local;
                    if (adBlockEnabled && isBlockedUrl(request.getUrl())) {
                        onAdBlocked();
                        return emptyResponse();
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, String url) {
                if (url != null) {
                    Uri parsed = Uri.parse(url);
                    WebResourceResponse local = interceptLocalFile(parsed);
                    if (local != null) return local;
                    if (adBlockEnabled && isBlockedUrl(parsed)) {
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
                if (lower.startsWith("http://") || lower.startsWith("https://")) {
                    if (looksLikeDirectDownload(lower)) {
                        String ua = webView != null ? webView.getSettings().getUserAgentString() : "";
                        String ref = webView != null ? webView.getUrl() : "";
                        probeAndDownloadIfBinary(url, ua, ref);
                        return true;
                    }
                    return false;
                }
                if (lower.startsWith("about:") || lower.startsWith("data:") || lower.startsWith("blob:")) {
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
                injectCursorHoverHelper(view);
            }
        });

        wv.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress == 100 || Math.abs(newProgress - lastProgressShown) >= 10) {
                    lastProgressShown = newProgress;
                    progressBar.setProgress(newProgress);
                    progressBar.setVisibility(newProgress < 100 ? View.VISIBLE : View.GONE);
                }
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
        boolean hasOAuthParams = url.contains("access_token=") || url.contains("code=");
        boolean isLocalLoopback = url.startsWith("http://127.0.0.1:") || url.startsWith("http://localhost:");
        boolean looksLikeCallback = url.contains("/oauth-callback")
                || (isLocalLoopback && hasOAuthParams)
                || (authMode && hasOAuthParams);
        if (!looksLikeCallback) return false;

        Uri uri = Uri.parse(url);
        String host = uri.getHost() != null ? uri.getHost().toLowerCase(Locale.US) : "";
        boolean isLoopback = "127.0.0.1".equals(host) || "localhost".equals(host);
        if (!isLoopback && !url.contains("/oauth-callback")) return false;

        String fragment = uri.getFragment();
        String accessToken = extractQueryValue(fragment, "access_token");
        if (accessToken == null || accessToken.isEmpty()) {
            accessToken = uri.getQueryParameter("access_token");
        }
        String code = uri.getQueryParameter("code");
        if (code == null || code.isEmpty()) {
            code = extractQueryValue(fragment, "code");
        }

        String state = uri.getQueryParameter("state");
        if (state == null || state.isEmpty()) {
            state = extractQueryValue(fragment, "state");
        }
        String[] stateParts = state != null ? state.split("\\|") : new String[0];

        String provider = "";
        String path = uri.getPath();
        if (path != null && path.startsWith("/oauth-callback/")) {
            provider = path.substring("/oauth-callback/".length()).split("/")[0];
        }
        if (provider.isEmpty()) {
            String qp = uri.getQueryParameter("oauth_provider");
            provider = qp != null ? qp : "";
        }
        if (provider.isEmpty() && stateParts.length > 0) {
            provider = stateParts[0];
        }
        String accountId = stateParts.length > 1 ? stateParts[1] : "";

        if ((accessToken != null && !accessToken.isEmpty()) || (code != null && !code.isEmpty())) {
            MainActivity.notifyNativeOAuth(
                    provider,
                    accountId,
                    accessToken != null ? accessToken : "",
                    code != null ? code : ""
            );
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

    private void showBrowserMenu() {
        String dlPath = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).getAbsolutePath();
        String[] items = new String[]{
                (scrollMode ? "Switch to Pointer Cursor" : "Switch to Scroll Mode (\u21C5)"),
                "Downloads (" + downloadHistory.size() + ")",
                "Settings (AdBlock, Cursor, Cache)",
                "Home (DuckDuckGo)",
                "Close Browser"
        };
        new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle("OmniVault Browser")
                .setItems(items, (d, which) -> {
                    if (which == 0) toggleScrollMode();
                    else if (which == 1) showDownloadsDialog();
                    else if (which == 2) showSettingsDialog(dlPath);
                    else if (which == 3) {
                        webView.loadUrl("https://duckduckgo.com");
                        webView.requestFocus();
                    } else finish();
                })
                .show();
    }

    private void showDownloadsDialog() {
        String dlPath = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).getAbsolutePath();
        if (downloadHistory.isEmpty()) {
            new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                    .setTitle("Browser Downloads")
                    .setMessage("No downloads yet.\n\nDownload folder:\n" + dlPath)
                    .setPositiveButton("OK", null)
                    .show();
            return;
        }
        String[] labels = new String[downloadHistory.size()];
        for (int i = 0; i < downloadHistory.size(); i++) {
            DownloadEntry e = downloadHistory.get(i);
            String mb = String.format(Locale.US, "%.1f MB", e.downloadedBytes / 1048576f);
            String state;
            if ("downloading".equals(e.status)) {
                String pct = e.totalBytes > 0 ? Math.min(100, Math.round((e.downloadedBytes * 100f) / e.totalBytes)) + "% " : "";
                state = "\u2B07 Downloading " + pct + "(" + mb + ")";
            } else if ("done".equals(e.status)) {
                state = "\u2713 Done (" + mb + ") \u2014 Tap OK to open";
            } else {
                state = "\u2717 Failed";
            }
            labels[i] = e.name + "\n" + state + "\n" + e.path;
        }
        new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle("Browser Downloads")
                .setItems(labels, (d, which) -> {
                    DownloadEntry picked = downloadHistory.get(which);
                    if ("done".equals(picked.status)) {
                        openDownloadedFile(picked.path);
                    } else if ("downloading".equals(picked.status)) {
                        Toast.makeText(this, "Still downloading " + picked.name + "\u2026", Toast.LENGTH_SHORT).show();
                    } else {
                        Toast.makeText(this, "Download failed: " + picked.name, Toast.LENGTH_SHORT).show();
                    }
                })
                .setPositiveButton("Close", null)
                .show();
    }

    private void openDownloadedFile(String path) {
        try {
            File f = new File(path);
            if (!f.exists()) {
                Toast.makeText(this, "File not found: " + path, Toast.LENGTH_SHORT).show();
                return;
            }
            Uri uri = OmniFileProvider.uriForFile(f);
            String lower = f.getName().toLowerCase(Locale.US);
            String mime = "*/*";
            if (lower.endsWith(".apk")) mime = "application/vnd.android.package-archive";
            else if (lower.endsWith(".pdf")) mime = "application/pdf";
            else if (lower.endsWith(".mp4") || lower.endsWith(".mkv") || lower.endsWith(".webm")) mime = "video/*";
            else if (lower.endsWith(".mp3") || lower.endsWith(".flac") || lower.endsWith(".wav") || lower.endsWith(".m4a")) mime = "audio/*";
            else if (lower.endsWith(".jpg") || lower.endsWith(".jpeg") || lower.endsWith(".png") || lower.endsWith(".webp")) mime = "image/*";
            else if (lower.endsWith(".zip")) mime = "application/zip";
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, mime);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(i);
        } catch (Exception e) {
            Toast.makeText(this, "Cannot open file (allow Install Unknown Apps for APKs): " + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    private void showSettingsDialog(String dlPath) {
        String[] items = new String[]{
                "Ad-Blocker: " + (adBlockEnabled ? "ON (" + blockedCount.get() + " blocked)" : "OFF"),
                "Virtual Cursor: " + (cursorMode ? (scrollMode ? "Scroll Mode (\u21C5)" : "Pointer Mode") : "OFF"),
                "TV Safe Margin (Overscan): " + overscanPct + "%",
                "Clear Browser Cache",
                "Download Path: " + dlPath
        };
        new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle("Browser Settings")
                .setItems(items, (d, which) -> {
                    if (which == 0) {
                        adBlockEnabled = !adBlockEnabled;
                        adBlockBtn.setText(adBlockLabel());
                    } else if (which == 1) {
                        toggleCursorMode();
                    } else if (which == 2) {
                        cycleOverscan();
                    } else if (which == 3) {
                        webView.clearCache(true);
                        Toast.makeText(this, "Browser cache cleared", Toast.LENGTH_SHORT).show();
                    }
                })
                .setPositiveButton("Done", null)
                .show();
    }

    private void applyOverscanPadding() {
        if (mainColumn == null) return;
        int w = getResources().getDisplayMetrics().widthPixels;
        int h = getResources().getDisplayMetrics().heightPixels;
        int px = Math.round(w * (overscanPct / 100f));
        int py = Math.round(h * (overscanPct / 100f));
        mainColumn.setPadding(px, py, px, py);
    }

    private void cycleOverscan() {
        int[] steps = new int[]{0, 2, 4, 6};
        int next = 4;
        for (int i = 0; i < steps.length; i++) {
            if (steps[i] == overscanPct) {
                next = steps[(i + 1) % steps.length];
                break;
            }
        }
        overscanPct = next;
        if (prefs != null) prefs.edit().putInt("overscan_pct", overscanPct).apply();
        applyOverscanPadding();
        Toast.makeText(this, "TV Safe Margin: " + overscanPct + "%", Toast.LENGTH_SHORT).show();
    }

    private boolean looksLikeDirectDownload(String lowerUrl) {
        String pathOnly = lowerUrl;
        int q = pathOnly.indexOf('?');
        if (q >= 0) pathOnly = pathOnly.substring(0, q);
        int h = pathOnly.indexOf('#');
        if (h >= 0) pathOnly = pathOnly.substring(0, h);
        return pathOnly.endsWith(".apk")
                || pathOnly.endsWith(".apks")
                || pathOnly.endsWith(".xapk")
                || pathOnly.endsWith(".zip")
                || pathOnly.endsWith(".rar")
                || pathOnly.endsWith(".7z")
                || pathOnly.endsWith(".tar.gz")
                || pathOnly.endsWith(".pdf")
                || pathOnly.endsWith(".mp4")
                || pathOnly.endsWith(".mkv")
                || pathOnly.endsWith(".webm")
                || pathOnly.endsWith(".mp3")
                || pathOnly.endsWith(".flac")
                || pathOnly.endsWith(".wav")
                || pathOnly.endsWith(".m4a")
                || pathOnly.endsWith(".m4b")
                || pathOnly.endsWith(".epub")
                || pathOnly.endsWith(".iso")
                || pathOnly.endsWith(".bin")
                || lowerUrl.contains("/wp-content/themes/apkmirror/download.php")
                || lowerUrl.contains("download=1");
    }

    private void probeAndDownloadIfBinary(String url, String userAgent, String referer) {
        showDownloadBanner("\u23F3 Checking download link\u2026");
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                String current = url;
                String cookies = CookieManager.getInstance().getCookie(current);
                for (int hop = 0; hop < 8; hop++) {
                    conn = (HttpURLConnection) new URL(current).openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    if (!TextUtils.isEmpty(userAgent)) conn.setRequestProperty("User-Agent", userAgent);
                    if (!TextUtils.isEmpty(referer)) conn.setRequestProperty("Referer", referer);
                    if (!TextUtils.isEmpty(cookies)) conn.setRequestProperty("Cookie", cookies);
                    conn.connect();
                    int code = conn.getResponseCode();
                    if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (TextUtils.isEmpty(loc)) break;
                        current = new URL(new URL(current), loc).toString();
                        cookies = CookieManager.getInstance().getCookie(current);
                        continue;
                    }
                    String ct = conn.getContentType() != null ? conn.getContentType().toLowerCase(Locale.US) : "";
                    String disp = conn.getHeaderField("Content-Disposition");
                    boolean isHtml = ct.startsWith("text/html") && (disp == null || !disp.toLowerCase(Locale.US).contains("attachment"));
                    if (code >= 200 && code < 300 && !isHtml) {
                        long len = conn.getContentLengthLong();
                        String guessed = URLUtil.guessFileName(current, disp, ct);
                        String filename = WebConnectServer.sanitizeFilename(guessed);
                        if (filename.isEmpty()) filename = "download-" + System.currentTimeMillis();
                        streamDownloadFromConnection(conn, current, filename, len);
                        return;
                    }
                    // Not a binary download — let WebView load the HTML page cleanly
                    final String fallbackUrl = current;
                    runOnUiThread(() -> {
                        if (dlBanner != null) dlBanner.setVisibility(View.GONE);
                        if (webView != null) webView.loadUrl(fallbackUrl);
                    });
                    return;
                }
            } catch (Exception ex) {
                Log.w(TAG, "probeAndDownload failed: " + ex.getMessage());
                final String orig = url;
                runOnUiThread(() -> {
                    if (dlBanner != null) dlBanner.setVisibility(View.GONE);
                    if (webView != null) webView.loadUrl(orig);
                });
            } finally {
                if (conn != null) conn.disconnect();
            }
        }, "ov-browser-probe").start();
    }

    private void streamDownloadFromConnection(HttpURLConnection conn, String url, String finalName, long contentLength) {
        final File pubDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        final File dir = (pubDir != null && (pubDir.exists() || pubDir.mkdirs()) && pubDir.canWrite())
                ? pubDir
                : (getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) != null
                ? getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
                : new File(getFilesDir(), "downloads"));
        try {
            if (!dir.exists()) {
                //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();
            }
            File dest = WebConnectServer.allocateUniqueFile(dir, finalName);
            String fullPath = dest.getAbsolutePath();
            final DownloadEntry entry = new DownloadEntry();
            entry.name = dest.getName();
            entry.path = fullPath;
            entry.totalBytes = contentLength;
            entry.downloadedBytes = 0L;
            entry.status = "downloading";
            runOnUiThread(() -> downloadHistory.add(0, entry));
            showDownloadBanner("\u2B07 Downloading " + dest.getName() + " \u00B7 " + fullPath);
            runOnUiThread(() -> Toast.makeText(this, "Downloading " + dest.getName() + "\n" + fullPath, Toast.LENGTH_LONG).show());

            long total = 0L;
            long lastUi = 0L;
            try (InputStream is = conn.getInputStream();
                 FileOutputStream fos = new FileOutputStream(dest)) {
                byte[] buf = new byte[16 * 1024];
                int r;
                while ((r = is.read(buf)) >= 0) {
                    fos.write(buf, 0, r);
                    total += r;
                    long now = SystemClock.elapsedRealtime();
                    if (now - lastUi >= 250L) {
                        lastUi = now;
                        entry.downloadedBytes = total;
                        String pct = contentLength > 0
                                ? Math.min(100, Math.round((total * 100f) / contentLength)) + "% "
                                : "";
                        String mb = String.format(Locale.US, "%.1f MB", total / 1048576f);
                        showDownloadBanner("\u2B07 " + pct + dest.getName() + " (" + mb + ") \u00B7 " + fullPath);
                    }
                }
                fos.flush();
            }
            entry.downloadedBytes = total;
            entry.status = "done";
            MainActivity.notifyNativeDownload(dest.getName(), total, url);
            String mbDone = String.format(Locale.US, "%.1f MB", total / 1048576f);
            showDownloadBanner("\u2713 Saved " + dest.getName() + " (" + mbDone + ") \u2014 Tap Downloads to open");
            runOnUiThread(() -> Toast.makeText(this, "Saved " + dest.getName() + " \u2014 open from Downloads", Toast.LENGTH_LONG).show());
        } catch (Exception ex) {
            Log.e(TAG, "Direct download failed", ex);
            if (!downloadHistory.isEmpty() && "downloading".equals(downloadHistory.get(0).status)) {
                downloadHistory.get(0).status = "failed";
            }
            showDownloadBanner("\u2717 Download failed: " + finalName);
            runOnUiThread(() -> Toast.makeText(this, "Download failed: " + ex.getMessage(), Toast.LENGTH_LONG).show());
        }
    }

    private void showDownloadBanner(String text) {
        runOnUiThread(() -> {
            if (dlBanner != null && dlBannerText != null) {
                dlBannerText.setText(text);
                dlBanner.setVisibility(View.VISIBLE);
            }
        });
    }

    private void startFileDownload(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
        String guessed = URLUtil.guessFileName(url, contentDisposition, mimetype);
        String filename = WebConnectServer.sanitizeFilename(guessed);
        if (filename.isEmpty()) {
            filename = "download-" + System.currentTimeMillis();
        }
        final String finalName = filename;
        final String referer = webView != null ? webView.getUrl() : "";

        // Use reliable direct multi-redirect HTTP streaming (bypasses Fire OS WebView/DownloadManager drops)
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                String current = url;
                String cookies = CookieManager.getInstance().getCookie(current);
                for (int hop = 0; hop < 8; hop++) {
                    conn = (HttpURLConnection) new URL(current).openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    if (!TextUtils.isEmpty(userAgent)) conn.setRequestProperty("User-Agent", userAgent);
                    if (!TextUtils.isEmpty(referer)) conn.setRequestProperty("Referer", referer);
                    if (!TextUtils.isEmpty(cookies)) conn.setRequestProperty("Cookie", cookies);
                    conn.connect();
                    int code = conn.getResponseCode();
                    if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (TextUtils.isEmpty(loc)) break;
                        current = new URL(new URL(current), loc).toString();
                        cookies = CookieManager.getInstance().getCookie(current);
                        continue;
                    }
                    long len = contentLength > 0 ? contentLength : conn.getContentLengthLong();
                    streamDownloadFromConnection(conn, current, finalName, len);
                    return;
                }
                showDownloadBanner("\u2717 Download failed: too many redirects");
            } catch (Exception ex) {
                Log.e(TAG, "Direct download failed", ex);
                showDownloadBanner("\u2717 Download failed: " + finalName);
                runOnUiThread(() -> Toast.makeText(this, "Download failed: " + ex.getMessage(), Toast.LENGTH_LONG).show());
            } finally {
                if (conn != null) conn.disconnect();
            }
        }, "ov-browser-dl").start();
    }

    private void toggleCursorMode() {
        cursorMode = !cursorMode;
        if (!cursorMode) scrollMode = false;
        updateCursorButtonLabel();
        cursorView.setMode(scrollMode);
        cursorView.setCursor(cursorX, cursorY, cursorMode);
        cursorView.setVisibility(cursorMode ? View.VISIBLE : View.GONE);
        if (cursorMode) {
            webView.requestFocus();
        }
    }

    private void updateCursorButtonLabel() {
        if (!cursorMode) cursorBtn.setText("Cursor: OFF");
        else if (scrollMode) cursorBtn.setText("Scroll: ON");
        else cursorBtn.setText("Cursor: ON");
    }

    private void toggleScrollMode() {
        if (!cursorMode) cursorMode = true;
        scrollMode = !scrollMode;
        updateCursorButtonLabel();
        cursorView.setMode(scrollMode);
        cursorView.setVisibility(View.VISIBLE);
        cursorView.triggerTapPulse();
        Toast.makeText(
                this,
                scrollMode ? "Scroll mode \u2014 \u25B2/\u25BC to scroll \u00B7 Menu or top button for cursor" : "Cursor mode \u2014 OK to click",
                Toast.LENGTH_SHORT
        ).show();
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
            showBrowserMenu();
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
                    if (scrollMode) {
                        int scrollStep = dp(Math.min(180, 64 + cursorRepeat * 12));
                        if (keyCode == KeyEvent.KEYCODE_DPAD_DOWN) {
                            webView.scrollBy(0, scrollStep);
                        } else if (keyCode == KeyEvent.KEYCODE_DPAD_UP) {
                            if (webView.getScrollY() <= 0) {
                                scrollMode = false;
                                updateCursorButtonLabel();
                                cursorView.setMode(false);
                                urlInput.requestFocus();
                                return true;
                            }
                            webView.scrollBy(0, -scrollStep);
                        } else if (keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
                            webView.scrollBy(-scrollStep, 0);
                        } else if (keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
                            webView.scrollBy(scrollStep, 0);
                        }
                        return true;
                    }
                    float step = dpF(Math.min(46f, 14f + cursorRepeat * 3.0f));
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
                            if (cursorY < h * 0.12f) {
                                webView.scrollBy(0, -dp(36));
                            }
                        } else if (keyCode == KeyEvent.KEYCODE_DPAD_DOWN) {
                            cursorY = Math.min(h - 1f, cursorY + step);
                            if (cursorY > h * 0.88f) {
                                webView.scrollBy(0, dp(36));
                            }
                        }
                        cursorView.setCursor(cursorX, cursorY, true);
                        updateMagneticHover(cursorX, cursorY);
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
                    if (scrollMode) {
                        toggleScrollMode();
                    } else {
                        synthesizeTap(cursorX, cursorY);
                    }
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

    private void injectCursorHoverHelper(WebView view) {
        if (view == null) return;
        String js = "(function(){"
                + "if(window.__ovCursorInstalled)return;"
                + "window.__ovCursorInstalled=true;"
                + "var st=document.createElement('style');"
                + "st.textContent='[data-ov-hover]{outline:2px solid #E5A952 !important;outline-offset:2px !important;border-radius:4px;}';"
                + "document.head&&document.head.appendChild(st);"
                + "window.__ovFindInteractive=function(cx,cy){"
                + "var el=document.elementFromPoint(cx,cy);"
                + "if(!el)return null;"
                + "return el.closest('a,button,input,textarea,select,label,summary,[role=\"button\"],[role=\"link\"],[onclick],video')||el;"
                + "};"
                + "window.__ovHoverAt=function(cx,cy){"
                + "var prev=document.querySelector('[data-ov-hover]');"
                + "var el=window.__ovFindInteractive(cx,cy);"
                + "if(prev&&prev!==el)prev.removeAttribute('data-ov-hover');"
                + "if(el&&el!==document.body&&el!==document.documentElement)el.setAttribute('data-ov-hover','1');"
                + "};"
                + "document.addEventListener('click',function(){window.__ovLastClickAt=Date.now();},true);"
                + "window.__ovSmartClick=function(cx,cy){"
                + "var el=window.__ovFindInteractive(cx,cy);"
                + "if(!el||el===document.body||el===document.documentElement)return 'none';"
                + "var tag=(el.tagName||'').toLowerCase();"
                + "if(tag==='input'||tag==='textarea'||el.isContentEditable){el.focus();return 'input';}"
                + "var t0=window.__ovLastClickAt||0;"
                + "setTimeout(function(){"
                + "if((window.__ovLastClickAt||0)<=t0){"
                + "try{el.click();}catch(e){try{el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window}));}catch(e2){}}"
                + "}"
                + "},60);"
                + "return 'pending';"
                + "};"
                + "})();";
        view.evaluateJavascript(js, null);
    }

    private void updateMagneticHover(float x, float y) {
        if (webView == null) return;
        float wx = Math.max(0f, x - webView.getLeft());
        float wy = Math.max(0f, y - webView.getTop());
        float scale = webView.getScale() > 0f ? webView.getScale() : getResources().getDisplayMetrics().density;
        float cx = wx / scale;
        float cy = wy / scale;
        webView.evaluateJavascript("window.__ovHoverAt&&window.__ovHoverAt(" + cx + "," + cy + ");", null);
    }

    private void synthesizeTap(float x, float y) {
        if (webView == null) return;
        cursorView.triggerTapPulse();
        final float wx = Math.max(0f, x - webView.getLeft());
        final float wy = Math.max(0f, y - webView.getTop());
        final float scale = webView.getScale() > 0f ? webView.getScale() : getResources().getDisplayMetrics().density;
        final float cx = wx / scale;
        final float cy = wy / scale;

        final long downTime = SystemClock.uptimeMillis();
        final MotionEvent down = MotionEvent.obtain(downTime, downTime, MotionEvent.ACTION_DOWN, wx, wy, 0);
        webView.dispatchTouchEvent(down);
        down.recycle();

        webView.postDelayed(() -> {
            if (webView == null) return;
            long upTime = SystemClock.uptimeMillis();
            MotionEvent up = MotionEvent.obtain(downTime, upTime, MotionEvent.ACTION_UP, wx, wy, 0);
            webView.dispatchTouchEvent(up);
            up.recycle();
        }, 45L);

        webView.evaluateJavascript("window.__ovSmartClick&&window.__ovSmartClick(" + cx + "," + cy + ");", val -> {
            if ("\"input\"".equals(val) && webView != null) {
                InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm != null) imm.showSoftInput(webView, InputMethodManager.SHOW_IMPLICIT);
            }
        });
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
        if (activeAuthBrowser.get() == this) {
            activeAuthBrowser.clear();
        }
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

    /** Crisp TV-friendly pointer overlay; switches to an up/down scroll badge on double-OK. */
    private static class CursorView extends View {
        private final Paint fillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint strokePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint ringPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint scrollBgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path pointer = new Path();
        private float x = 0f;
        private float y = 0f;
        private boolean visible = true;
        private boolean isScrollMode = false;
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

            scrollBgPaint.setColor(Color.parseColor("#E612141B"));
            scrollBgPaint.setStyle(Paint.Style.FILL);
        }

        void setCursor(float x, float y, boolean visible) {
            this.x = x;
            this.y = y;
            this.visible = visible;
            invalidate();
        }

        void setMode(boolean scrollMode) {
            this.isScrollMode = scrollMode;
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
            if (isScrollMode) {
                float r = 16f * scale;
                canvas.drawCircle(x, y, r, scrollBgPaint);
                ringPaint.setAlpha(255);
                canvas.drawCircle(x, y, r, ringPaint);
                // Up chevron
                pointer.reset();
                pointer.moveTo(x, y - 9.5f * scale);
                pointer.lineTo(x - 5.5f * scale, y - 3.5f * scale);
                pointer.lineTo(x + 5.5f * scale, y - 3.5f * scale);
                pointer.close();
                canvas.drawPath(pointer, fillPaint);
                // Center dot
                canvas.drawCircle(x, y, 1.8f * scale, fillPaint);
                // Down chevron
                pointer.reset();
                pointer.moveTo(x, y + 9.5f * scale);
                pointer.lineTo(x - 5.5f * scale, y + 3.5f * scale);
                pointer.lineTo(x + 5.5f * scale, y + 3.5f * scale);
                pointer.close();
                canvas.drawPath(pointer, fillPaint);
                return;
            }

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
