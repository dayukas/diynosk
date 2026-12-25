package com.diynosk.tv;

import android.annotation.SuppressLint;
import android.app.UiModeManager;
import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Message;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.net.ssl.HttpsURLConnection;

public class MainActivity extends ComponentActivity {

    private static final String HOME_URL = "https://diynosk.ai.studio/";
    private static final int BG_COLOR = 0xFF09090B;
    private static final int ACCENT_COLOR = 0xFFE11D48;
    private static final long EXIT_CONFIRM_WINDOW_MS = 2000L;
    private static final String[] AD_HOST_SUFFIXES = {
            "doubleclick.net",
            "googlesyndication.com",
            "googleadservices.com",
            "adsterra.com",
            "highperformanceformat.com",
            "effectivegatecpm.com",
            "popads.net",
            "popcash.net",
            "propellerads.com",
            "monetag.com",
            "exoclick.com",
            "juicyads.com",
            "trafficjunky.com",
            "adnxs.com",
            "taboola.com",
            "outbrain.com",
            "mgid.com",
            "adskeeper.com",
            "hilltopads.net",
            "clickadu.com",
            "galaksion.com",
            "a-ads.com",
            "revenuecpmgate.com",
            "profitableratecpm.com",
            "profitabledisplaynetwork.com",
            "al5sm.com",
            "bvtpk.com",
            "pemsrv.com",
            "realsrv.com",
            "exdynsrv.com",
            "acscdn.com",
            "pushground.com",
            "richpush.co",
            "evadav.com",
            "onclkds.com",
            "yllix.com",
            "admaven.com",
            "ad-maven.com",
            "dolohen.com",
            "whos.amung.us",
            "histats.com",
            "mc.yandex.ru",
            "adform.net",
            "criteo.com",
            "pubmatic.com",
            "rubiconproject.com",
            "casalemedia.com",
            "openx.net",
            "smartadserver.com",
            "revcontent.com",
            "zedo.com",
            "bidvertiser.com",
            "adcash.com",
            "adversal.com",
            "infolinks.com",
            "tsyndicate.com",
            "magsrv.com",
            "bidgear.com",
            "kadam.net",
            "richads.com",
            "onclickalgo.com",
            "onclickperformance.com",
            "onclickmax.com",
            "highrevenuegate.com",
            "effectivecpmgate.com",
            "profitablecpmrate.com",
            "wayfarerorthodox.com",
            "trafficstars.com",
            "plugrush.com",
            "adnium.com",
            "popmyads.com",
            "popundertotal.com",
            "cpmstar.com",
            "adtelligent.com",
            "lkqd.net",
            "spotxchange.com",
            "springserve.com",
            "adsco.re",
            "onclickclear.com",
            "onclickbright.com",
            "propellerclick.com",
            "surveillant.com",
            "amazon-adsystem.com",
            "adsafeprotected.com",
            "moatads.com",
            "doubleverify.com",
            "scorecardresearch.com",
            "quantserve.com",
            "media.net",
            "adroll.com",
            "pubfuture.com",
            "galaksioncdn.com",
            "herkules.click",
            "pushame.com",
            "pushwhy.com",
            "betteradsystem.com",
            "jads.co",
            "exosrv.com",
            "dtscout.com",
            "adkernel.com",
            "bidswitch.net",
            "lijit.com",
            "sovrn.com",
            "33across.com",
            "sharethrough.com",
            "triplelift.com",
            "indexexchange.com",
            "teads.tv",
            "spotx.tv",
            "gumgum.com",
            "smartclip.net",
            "vidoomy.com",
            "connatix.com"
    };
    private FrameLayout rootLayout;
    private FrameLayout fullscreenContainer;
    private LinearLayout errorOverlay;
    private WebView webView;
    private WebChromeClient chromeClient;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private long lastBackPressedAtMs = 0L;
    private Toast exitToast;
    private final ExecutorService bridgeExecutor = Executors.newFixedThreadPool(3);

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        super.onCreate(savedInstanceState);

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().getDecorView().setBackgroundColor(BG_COLOR);

        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(BG_COLOR);

        webView = new WebView(this);
        webView.setBackgroundColor(BG_COLOR);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        webView.setScrollBarStyle(View.SCROLLBARS_OUTSIDE_OVERLAY);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);

        fullscreenContainer = new FrameLayout(this);
        fullscreenContainer.setBackgroundColor(Color.BLACK);
        fullscreenContainer.setVisibility(View.GONE);

        errorOverlay = buildErrorOverlay();
        errorOverlay.setVisibility(View.GONE);

        FrameLayout.LayoutParams fillParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        );
        rootLayout.addView(webView, fillParams);
        rootLayout.addView(fullscreenContainer, fillParams);
        rootLayout.addView(errorOverlay, fillParams);

        setContentView(rootLayout);
        hideSystemUi();

        configureCookies();
        configureWebViewSettings();
        webView.addJavascriptInterface(new DiynoskTvWitBridge(), "DiynoskTvWitBridge");
        configureWebViewClients();
        registerBackNavigationCallback();

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(HOME_URL);
        }
        webView.requestFocus();
    }

    private LinearLayout buildErrorOverlay() {
        LinearLayout container = new LinearLayout(this);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setGravity(Gravity.CENTER);
        container.setBackgroundColor(BG_COLOR);
        int pad = Math.round(32 * getResources().getDisplayMetrics().density);
        container.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("Unable to reach DIYNOSK");
        title.setTextColor(0xFFF3F1F1);
        title.setTextSize(22);
        title.setGravity(Gravity.CENTER);

        TextView subtitle = new TextView(this);
        subtitle.setText("Check your TV internet connection and try again.");
        subtitle.setTextColor(0xFFA1A1AA);
        subtitle.setTextSize(15);
        subtitle.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        subParams.topMargin = Math.round(10 * getResources().getDisplayMetrics().density);
        subParams.bottomMargin = Math.round(24 * getResources().getDisplayMetrics().density);

        float density = getResources().getDisplayMetrics().density;
        int hPad = Math.round(28 * density);
        int vPad = Math.round(12 * density);

        LinearLayout actionsRow = new LinearLayout(this);
        actionsRow.setOrientation(LinearLayout.HORIZONTAL);
        actionsRow.setGravity(Gravity.CENTER);

        Button retryBtn = new Button(this);
        retryBtn.setText("Retry");
        retryBtn.setTextColor(Color.WHITE);
        retryBtn.setTextSize(15);
        retryBtn.setAllCaps(false);
        retryBtn.setFocusable(true);
        retryBtn.setFocusableInTouchMode(true);
        retryBtn.setPadding(hPad, vPad, hPad, vPad);

        GradientDrawable btnBg = new GradientDrawable();
        btnBg.setColor(ACCENT_COLOR);
        btnBg.setCornerRadius(12 * density);
        retryBtn.setBackground(btnBg);
        retryBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                errorOverlay.setVisibility(View.GONE);
                webView.setVisibility(View.VISIBLE);
                webView.loadUrl(HOME_URL);
                webView.requestFocus();
            }
        });

        actionsRow.addView(retryBtn);

        container.addView(title);
        container.addView(subtitle, subParams);
        container.addView(actionsRow);
        return container;
    }

    private void configureCookies() {
        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            cookieManager.setAcceptThirdPartyCookies(webView, true);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @SuppressWarnings("deprecation")
    private void configureWebViewSettings() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        // Block unwanted popup windows from third-party video embeds
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            settings.setAlgorithmicDarkeningAllowed(false);
        }

        // Ensure Android TV boxes are recognized cleanly by DIYNOSK TV Mode detection
        String ua = settings.getUserAgentString();
        if (ua != null) {
            String cleanUa = ua.replace("; wv", "");
            if (isTelevisionDevice()) {
                if (!cleanUa.toLowerCase().contains("android tv")) {
                    cleanUa = cleanUa + " Android TV";
                }
                if (!cleanUa.contains("DIYNOSK-TV")) {
                    cleanUa = cleanUa + " DIYNOSK-TV";
                }
            }
            settings.setUserAgentString(cleanUa);
        }
    }

    private boolean isTelevisionDevice() {
        UiModeManager uiModeManager = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
        return uiModeManager != null
                && uiModeManager.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION;
    }

    private boolean isAllowedMainFrameHost(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if (!"https".equalsIgnoreCase(scheme)) return false;
        String host = uri.getHost();
        if (host == null) return false;
        String lower = host.toLowerCase();
        return lower.equals("diynosk.ai.studio")
                || lower.equals("accounts.google.com")
                || lower.equals("accounts.youtube.com")
                || lower.equals("myaccount.google.com")
                || lower.equals("gds.google.com")
                || lower.equals("apis.google.com")
                || lower.equals("firebaseapp.com")
                || lower.endsWith(".firebaseapp.com")
                || lower.equals("web.app")
                || lower.endsWith(".web.app");
    }

    private boolean isBlockedAdHost(Uri uri) {
        if (uri == null) return false;
        String host = uri.getHost();
        if (host == null) return false;
        String lower = host.toLowerCase();
        for (String suffix : AD_HOST_SUFFIXES) {
            if (lower.equals(suffix) || lower.endsWith("." + suffix)) {
                return true;
            }
        }
        return false;
    }

    private boolean isBlockedAdPath(Uri uri) {
        if (uri == null || isAllowedMainFrameHost(uri)) return false;
        String path = uri.getPath();
        if (path == null || path.isEmpty()) return false;
        String lower = path.toLowerCase();
        // Never intercept actual video streams, segments, or subtitle tracks
        if (lower.endsWith(".m3u8")
                || lower.endsWith(".mp4")
                || lower.endsWith(".mkv")
                || lower.endsWith(".webm")
                || lower.endsWith(".ts")
                || lower.endsWith(".m4s")
                || lower.endsWith(".vtt")
                || lower.endsWith(".srt")
                || lower.endsWith(".ass")) {
            return false;
        }
        return lower.contains("/vast.xml")
                || lower.contains("/vmap.xml")
                || lower.contains("/ads/vast")
                || lower.contains("/popunder")
                || lower.contains("/pop.js")
                || lower.contains("/pagead/")
                || lower.contains("/adserver/")
                || lower.contains("/prebid");
    }

    private boolean isBlockedAdRequest(Uri uri) {
        return isBlockedAdHost(uri) || isBlockedAdPath(uri);
    }

    private WebResourceResponse emptyBlockedResponse(Uri uri) {
        String path = uri != null && uri.getPath() != null ? uri.getPath().toLowerCase() : "";
        if (path.endsWith(".js")) {
            // Return benign 200 empty script so third-party embeds do not trigger script.onerror adblock warnings
            return new WebResourceResponse(
                    "application/javascript",
                    "utf-8",
                    200,
                    "OK",
                    Collections.singletonMap("Access-Control-Allow-Origin", "*"),
                    new ByteArrayInputStream("/* */".getBytes(StandardCharsets.UTF_8))
            );
        }
        return new WebResourceResponse(
                "text/plain",
                "utf-8",
                204,
                "No Content",
                Collections.singletonMap("Access-Control-Allow-Origin", "*"),
                new ByteArrayInputStream(new byte[0])
        );
    }

    private void configureWebViewClients() {
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return true;
                String scheme = uri.getScheme();
                if (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) {
                    return true;
                }
                if (isBlockedAdRequest(uri)) {
                    return true;
                }
                if (request.isForMainFrame() && !isAllowedMainFrameHost(uri)) {
                    return true;
                }
                return false;
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url == null) return true;
                Uri uri = Uri.parse(url);
                if (isBlockedAdRequest(uri)) {
                    return true;
                }
                return !isAllowedMainFrameHost(uri);
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (request != null && isBlockedAdRequest(request.getUrl())) {
                    return emptyBlockedResponse(request.getUrl());
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                errorOverlay.setVisibility(View.GONE);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP
                        && request.isForMainFrame()
                        && request.getUrl() != null
                        && isAllowedMainFrameHost(request.getUrl())) {
                    showErrorScreen();
                }
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                super.onReceivedError(view, errorCode, description, failingUrl);
                if (failingUrl != null && isAllowedMainFrameHost(Uri.parse(failingUrl))) {
                    showErrorScreen();
                }
            }
        });

        chromeClient = new WebChromeClient() {
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                // Explicitly reject all popup/popunder windows from third-party embeds
                return false;
            }

            @Override
            public Bitmap getDefaultVideoPoster() {
                return Bitmap.createBitmap(10, 10, Bitmap.Config.ARGB_8888);
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) {
                    if (callback != null) {
                        callback.onCustomViewHidden();
                    }
                    onHideCustomView();
                    return;
                }
                customView = view;
                customViewCallback = callback;
                webView.setVisibility(View.GONE);
                fullscreenContainer.addView(
                        customView,
                        new FrameLayout.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT
                        )
                );
                fullscreenContainer.setVisibility(View.VISIBLE);
                fullscreenContainer.requestFocus();
                hideSystemUi();
            }

            @Override
            public void onHideCustomView() {
                if (customView == null) return;
                fullscreenContainer.removeView(customView);
                fullscreenContainer.setVisibility(View.GONE);
                customView = null;
                if (customViewCallback != null) {
                    customViewCallback.onCustomViewHidden();
                    customViewCallback = null;
                }
                webView.setVisibility(View.VISIBLE);
                webView.requestFocus();
                hideSystemUi();
            }
        };
        webView.setWebChromeClient(chromeClient);
    }

    private void showErrorScreen() {
        webView.setVisibility(View.GONE);
        errorOverlay.setVisibility(View.VISIBLE);
        if (errorOverlay.getChildCount() >= 3 && errorOverlay.getChildAt(2) instanceof ViewGroup) {
            ViewGroup actions = (ViewGroup) errorOverlay.getChildAt(2);
            if (actions.getChildCount() > 0) {
                actions.getChildAt(0).requestFocus();
            }
        }
    }

    @SuppressWarnings("deprecation")
    private void hideSystemUi() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                controller.setSystemBarsBehavior(
                        WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                );
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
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
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            hideSystemUi();
        }
    }

    private void performFallbackBackNavigation() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }

        long now = SystemClock.elapsedRealtime();
        if (now - lastBackPressedAtMs <= EXIT_CONFIRM_WINDOW_MS) {
            if (exitToast != null) {
                exitToast.cancel();
                exitToast = null;
            }
            finish();
            return;
        }

        lastBackPressedAtMs = now;
        if (exitToast != null) {
            exitToast.cancel();
        }
        exitToast = Toast.makeText(
                MainActivity.this,
                "Press back again to exit",
                Toast.LENGTH_SHORT
        );
        exitToast.show();
    }

    private void registerBackNavigationCallback() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (customView != null) {
                    if (chromeClient != null) {
                        chromeClient.onHideCustomView();
                    }
                    return;
                }
                if (errorOverlay.getVisibility() == View.VISIBLE) {
                    errorOverlay.setVisibility(View.GONE);
                    webView.setVisibility(View.VISIBLE);
                    webView.loadUrl(HOME_URL);
                    return;
                }
                if (webView != null) {
                    webView.evaluateJavascript(
                            "(function(){try{return Boolean(window.__diynoskHandleBack&&window.__diynoskHandleBack());}catch(e){return false;}})()",
                            new ValueCallback<String>() {
                                @Override
                                public void onReceiveValue(String value) {
                                    if ("true".equals(value)) {
                                        return;
                                    }
                                    performFallbackBackNavigation();
                                }
                            }
                    );
                    return;
                }

                performFallbackBackNavigation();
            }
        });
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
            webView.resumeTimers();
        }
        hideSystemUi();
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
        bridgeExecutor.shutdownNow();
        if (exitToast != null) {
            exitToast.cancel();
            exitToast = null;
        }
        if (webView != null) {
            rootLayout.removeView(webView);
            webView.stopLoading();
            webView.removeJavascriptInterface("DiynoskTvWitBridge");
            webView.setWebChromeClient(null);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private static boolean isTrustedBridgeCallerUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty()) return false;
        try {
            Uri uri = Uri.parse(rawUrl);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || host == null) return false;
            String lowerHost = host.toLowerCase();
            if ("https".equalsIgnoreCase(scheme)) {
                return lowerHost.equals("diynosk.ai.studio")
                        || lowerHost.endsWith(".run.app")
                        || lowerHost.endsWith(".vercel.app");
            }
            if ("http".equalsIgnoreCase(scheme)) {
                return lowerHost.equals("localhost") || lowerHost.equals("127.0.0.1");
            }
            return false;
        } catch (Exception ignored) {
            return false;
        }
    }

    private static boolean isAllowedWitBridgeTarget(Uri uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())) return false;
        String host = uri.getHost();
        if (host == null) return false;
        String lower = host.toLowerCase();
        return lower.equals("witanime.site")
                || lower.equals("www.witanime.site")
                || lower.equals("witanime.org")
                || lower.equals("www.witanime.org")
                || lower.equals("yonaplay.net")
                || lower.endsWith(".yonaplay.net")
                || lower.equals("yonaplay.org")
                || lower.endsWith(".yonaplay.org")
                || lower.equals("dotplay.net")
                || lower.endsWith(".dotplay.net")
                || lower.equals("dotplay.org")
                || lower.endsWith(".dotplay.org");
    }

    private boolean isWebViewOnTrustedOrigin() {
        final WebView wv = webView;
        if (wv == null) return false;
        final AtomicBoolean trusted = new AtomicBoolean(false);
        final CountDownLatch latch = new CountDownLatch(1);
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    trusted.set(isTrustedBridgeCallerUrl(wv.getUrl()));
                } finally {
                    latch.countDown();
                }
            }
        });
        try {
            latch.await(1500, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            return false;
        }
        return trusted.get();
    }

    private class DiynoskTvWitBridge {
        @JavascriptInterface
        public void httpRequestAsync(
                final String requestId,
                final String method,
                final String urlStr,
                final String headersJson,
                final String bodyStr
        ) {
            if (requestId == null || !requestId.matches("^[a-zA-Z0-9_-]{1,64}$")) {
                return;
            }
            bridgeExecutor.execute(new Runnable() {
                @Override
                public void run() {
                    String resultJson;
                    try {
                        resultJson = executeScopedRequest(method, urlStr, headersJson, bodyStr);
                    } catch (Exception e) {
                        resultJson = buildErrorJson(0, "Native bridge error");
                    }
                    final String safePayload = resultJson;
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            if (webView == null || isFinishing() || isDestroyed()) return;
                            String js = "window.__diynoskNativeHttpCb && window.__diynoskNativeHttpCb("
                                    + JSONObject.quote(requestId)
                                    + ","
                                    + JSONObject.quote(safePayload)
                                    + ");";
                            webView.evaluateJavascript(js, null);
                        }
                    });
                }
            });
        }

        private String buildErrorJson(int status, String message) {
            try {
                JSONObject err = new JSONObject();
                err.put("status", status);
                err.put("location", "");
                err.put("setCookies", new JSONArray());
                err.put("body", "");
                err.put("error", message);
                return err.toString();
            } catch (Exception ignored) {
                return "{\"status\":0,\"location\":\"\",\"setCookies\":[],\"body\":\"\"}";
            }
        }

        private String executeScopedRequest(
                String rawMethod,
                String urlStr,
                String headersJson,
                String bodyStr
        ) {
            if (!isWebViewOnTrustedOrigin()) {
                return buildErrorJson(403, "Unauthorized origin");
            }
            String method = rawMethod == null ? "GET" : rawMethod.trim().toUpperCase();
            if (!method.equals("GET") && !method.equals("POST") && !method.equals("HEAD")) {
                return buildErrorJson(405, "Method not allowed");
            }
            if (urlStr == null || urlStr.length() > 2048) {
                return buildErrorJson(400, "Invalid URL");
            }
            Uri parsedUri = Uri.parse(urlStr);
            if (!isAllowedWitBridgeTarget(parsedUri)) {
                return buildErrorJson(403, "Target host not allowed");
            }

            HttpsURLConnection conn = null;
            try {
                URL url = new URL(urlStr);
                conn = (HttpsURLConnection) url.openConnection();
                conn.setRequestMethod(method);
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(7000);
                conn.setReadTimeout(7000);

                if (headersJson != null && !headersJson.isEmpty()) {
                    JSONObject hdrObj = new JSONObject(headersJson);
                    Iterator<String> keys = hdrObj.keys();
                    while (keys.hasNext()) {
                        String key = keys.next();
                        if (key == null) continue;
                        String cleanKey = key.replaceAll("[\\r\\n]", "").trim();
                        String lowerKey = cleanKey.toLowerCase();
                        if (cleanKey.isEmpty()
                                || lowerKey.equals("host")
                                || lowerKey.equals("content-length")
                                || lowerKey.equals("connection")) {
                            continue;
                        }
                        String val = hdrObj.optString(key, "").replaceAll("[\\r\\n]", " ").trim();
                        if (!val.isEmpty()) {
                            conn.setRequestProperty(cleanKey, val);
                        }
                    }
                }

                if (method.equals("POST")) {
                    byte[] bodyBytes = (bodyStr == null ? "" : bodyStr).getBytes(StandardCharsets.UTF_8);
                    if (bodyBytes.length > 131072) {
                        conn.disconnect();
                        return buildErrorJson(413, "Request body too large");
                    }
                    conn.setDoOutput(true);
                    conn.setFixedLengthStreamingMode(bodyBytes.length);
                    try (OutputStream os = conn.getOutputStream()) {
                        if (bodyBytes.length > 0) {
                            os.write(bodyBytes);
                        }
                    }
                }

                int status = conn.getResponseCode();
                String location = conn.getHeaderField("Location");
                JSONArray cookiesArr = new JSONArray();
                Map<String, List<String>> respHeaders = conn.getHeaderFields();
                if (respHeaders != null) {
                    for (Map.Entry<String, List<String>> entry : respHeaders.entrySet()) {
                        if (entry.getKey() != null && entry.getKey().equalsIgnoreCase("set-cookie") && entry.getValue() != null) {
                            for (String c : entry.getValue()) {
                                if (c != null && !c.isEmpty()) cookiesArr.put(c);
                            }
                        }
                    }
                }

                String bodyText = "";
                if (!method.equals("HEAD")) {
                    InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    if (is != null) {
                        ByteArrayOutputStream baos = new ByteArrayOutputStream();
                        byte[] buf = new byte[8192];
                        int total = 0;
                        int maxBytes = 4194304;
                        int n;
                        while ((n = is.read(buf)) != -1) {
                            int remaining = maxBytes - total;
                            if (remaining <= 0) break;
                            int toWrite = Math.min(n, remaining);
                            baos.write(buf, 0, toWrite);
                            total += toWrite;
                        }
                        is.close();
                        bodyText = baos.toString(StandardCharsets.UTF_8.name());
                    }
                }

                JSONObject out = new JSONObject();
                out.put("status", status);
                out.put("location", location == null ? "" : location);
                out.put("setCookies", cookiesArr);
                out.put("body", bodyText);
                return out.toString();
            } catch (Exception e) {
                return buildErrorJson(0, "Request failed");
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        }
    }
}
