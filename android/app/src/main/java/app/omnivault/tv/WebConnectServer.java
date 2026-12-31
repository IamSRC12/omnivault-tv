package app.omnivault.tv;

import android.content.Context;
import android.os.Environment;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Lightweight pure-Java LAN HTTP server for OmniVault Web Connect and loopback OAuth.
 * Zero external dependencies; compatible with Android TV / Fire TV (API 21–35).
 */
public class WebConnectServer {

    private static final String TAG = "OmniVaultWebConnect";
    private static final int DEFAULT_PORT = 8088;
    private static final int MAX_HEADER_BYTES = 64 * 1024;
    private static final int MAX_JSON_BODY_BYTES = 64 * 1024;
    private static final long MAX_UPLOAD_BYTES = 2L * 1024L * 1024L * 1024L;
    private static final long MAX_MULTIPART_BYTES = 64L * 1024L * 1024L;
    private static final int IO_BUFFER_SIZE = 64 * 1024;
    private static final int MAX_CLIENT_THREADS = 16;
    private static final int MAX_PIN_FAILS_BEFORE_BACKOFF = 3;
    private static final long PIN_BACKOFF_BASE_MS = 5000L;
    private static final long PIN_BACKOFF_MAX_MS = 300000L;

    private static final class PinAttemptState {
        int fails;
        long lockUntilMs;
    }

    public interface Callback {
        void onFileUploaded(String filename, long size, String absolutePath);
        void onOAuthCallback(String provider, String accountId, String accessToken, String code);
        void onCloudClientIdReceived(String provider, String clientId, String clientSecret, String label, String clientType);
        void onSendToTv(String id, String url, String requestedType, String resolvedType, String title);
        void onServerStopped(String reason);
    }

    private final Context appContext;
    private final Callback callback;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final AtomicLong lastActivityMs = new AtomicLong(0L);

    private ServerSocket serverSocket;
    private Thread acceptThread;
    private ExecutorService clientPool;
    private ScheduledExecutorService idleScheduler;

    private volatile String activePin = "";
    private volatile int activePort = DEFAULT_PORT;
    private volatile long idleTimeoutMs = 0L;
    private final ConcurrentHashMap<String, String[]> streamRegistry = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, PinAttemptState> pinAttempts = new ConcurrentHashMap<>();

    public String registerCloudStream(String upstreamUrl, String authHeader) {
        String id = Long.toHexString(System.nanoTime());
        streamRegistry.put(id, new String[]{upstreamUrl, authHeader == null ? "" : authHeader});
        return "http://127.0.0.1:" + activePort + "/cloud-stream?id=" + id;
    }

    public WebConnectServer(Context context, Callback callback) {
        this.appContext = context.getApplicationContext();
        this.callback = callback;
    }

    public synchronized String start(String pin, int port, int idleSec) {
        stopInternal("restart", false);

        int basePort = (port >= 1024 && port <= 65520) ? port : DEFAULT_PORT;
        this.activePin = pin != null ? pin.trim() : "";
        this.idleTimeoutMs = idleSec > 0 ? idleSec * 1000L : 0L;

        ServerSocket ss = null;
        int resolvedPort = basePort;
        IOException lastErr = null;
        for (int candidate = basePort; candidate < basePort + 15; candidate++) {
            try {
                ServerSocket attempt = new ServerSocket();
                attempt.setReuseAddress(true);
                attempt.bind(new InetSocketAddress("0.0.0.0", candidate));
                ss = attempt;
                resolvedPort = candidate;
                break;
            } catch (IOException e) {
                lastErr = e;
                Log.w(TAG, "Port " + candidate + " busy, trying next: " + e.getMessage());
            }
        }
        if (ss == null) {
            Log.e(TAG, "Failed to bind Web Connect server near port " + basePort, lastErr);
            stopInternal("error", false);
            return "";
        }

        try {
            this.activePort = resolvedPort;
            this.serverSocket = ss;
            this.running.set(true);
            this.lastActivityMs.set(System.currentTimeMillis());

            this.clientPool = new ThreadPoolExecutor(
                    2,
                    MAX_CLIENT_THREADS,
                    60L,
                    TimeUnit.SECONDS,
                    new ArrayBlockingQueue<>(32)
            );
            this.acceptThread = new Thread(this::acceptLoop, "ov-webconnect-accept");
            this.acceptThread.setDaemon(true);
            this.acceptThread.start();

            if (this.idleTimeoutMs > 0L) {
                this.idleScheduler = java.util.concurrent.Executors.newSingleThreadScheduledExecutor();
                this.idleScheduler.scheduleAtFixedRate(() -> {
                    if (!running.get()) return;
                    long elapsed = System.currentTimeMillis() - lastActivityMs.get();
                    if (elapsed >= idleTimeoutMs) {
                        Log.i(TAG, "Idle timeout reached; stopping Web Connect server");
                        stopInternal("idle", true);
                    }
                }, 5, 5, TimeUnit.SECONDS);
            }

            String ip = detectLocalIpAddress();
            String url = "http://" + ip + ":" + resolvedPort;
            Log.i(TAG, "Started Web Connect server at " + url);
            return url;
        } catch (Exception e) {
            Log.e(TAG, "Failed to start Web Connect threads", e);
            stopInternal("error", false);
            return "";
        }
    }

    public synchronized String startPreservingPin(int port, int idleSec) {
        return start(this.activePin, port, idleSec);
    }

    public synchronized void stop() {
        stopInternal("manual", true);
    }

    private synchronized void stopInternal(String reason, boolean notify) {
        boolean wasRunning = running.getAndSet(false);
        if (idleScheduler != null) {
            idleScheduler.shutdownNow();
            idleScheduler = null;
        }
        if (serverSocket != null) {
            try {
                serverSocket.close();
            } catch (IOException ignored) {
            }
            serverSocket = null;
        }
        if (clientPool != null) {
            clientPool.shutdownNow();
            clientPool = null;
        }
        if (acceptThread != null) {
            acceptThread.interrupt();
            acceptThread = null;
        }
        if (wasRunning && notify && callback != null) {
            callback.onServerStopped(reason);
        }
    }

    public boolean isRunning() {
        return running.get();
    }

    public int getPort() {
        return activePort;
    }

    public boolean isPinRequired() {
        String p = this.activePin;
        return p != null && !p.isEmpty();
    }

    public void setPin(String pin) {
        this.activePin = pin != null ? pin.trim() : "";
        this.pinAttempts.clear();
    }

    public String getAppVersion() {
        try {
            String v = appContext.getPackageManager()
                    .getPackageInfo(appContext.getPackageName(), 0).versionName;
            return (v != null && !v.isEmpty()) ? v : "3.0.0";
        } catch (Exception e) {
            return "3.0.0";
        }
    }

    public String getDeviceName() {
        String model = android.os.Build.MODEL;
        if (model != null && !model.trim().isEmpty()) {
            return "OmniVault TV (" + model.trim() + ")";
        }
        return "OmniVault TV";
    }

    public File getDownloadDir() {
        File pub = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        if (pub != null && (pub.exists() || pub.mkdirs()) && pub.canWrite()) {
            return pub;
        }
        File ext = appContext.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        File dir = ext != null ? ext : new File(appContext.getFilesDir(), "downloads");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    private void acceptLoop() {
        while (running.get()) {
            try {
                ServerSocket ss = this.serverSocket;
                if (ss == null || ss.isClosed()) break;
                final Socket socket = ss.accept();
                socket.setSoTimeout(30000);
                ExecutorService pool = this.clientPool;
                if (pool != null && !pool.isShutdown()) {
                    try {
                        pool.execute(() -> handleClient(socket));
                    } catch (RejectedExecutionException rex) {
                        try (OutputStream out = socket.getOutputStream()) {
                            sendJson(out, 503, "Service Unavailable", "{\"ok\":false,\"error\":\"Server busy\"}", false);
                        } catch (IOException ignored) {
                        } finally {
                            socket.close();
                        }
                    }
                } else {
                    socket.close();
                }
            } catch (IOException e) {
                if (running.get()) {
                    Log.w(TAG, "Accept error: " + e.getMessage());
                }
            }
        }
    }

    private void handleClient(Socket socket) {
        try (Socket s = socket;
             BufferedInputStream in = new BufferedInputStream(s.getInputStream(), IO_BUFFER_SIZE);
             BufferedOutputStream out = new BufferedOutputStream(s.getOutputStream(), IO_BUFFER_SIZE)) {

            byte[] headerBytes = readHeaderBytes(in);
            if (headerBytes == null || headerBytes.length == 0) {
                return;
            }
            String headerText = new String(headerBytes, StandardCharsets.ISO_8859_1);
            String[] lines = headerText.split("\r\n");
            if (lines.length == 0) return;

            String[] reqParts = lines[0].split(" ");
            if (reqParts.length < 2) {
                sendJson(out, 400, "Bad Request", "{\"ok\":false,\"error\":\"Malformed request\"}");
                return;
            }

            String method = reqParts[0].trim().toUpperCase(Locale.US);
            String rawTarget = reqParts[1].trim();
            String path = rawTarget;
            String query = "";
            int qIdx = rawTarget.indexOf('?');
            if (qIdx >= 0) {
                path = rawTarget.substring(0, qIdx);
                query = rawTarget.substring(qIdx + 1);
            }

            Map<String, String> headers = new HashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon > 0) {
                    String k = lines[i].substring(0, colon).trim().toLowerCase(Locale.US);
                    String v = lines[i].substring(colon + 1).trim();
                    headers.put(k, v);
                }
            }
            Map<String, String> queryParams = parseQuery(query);

            if ("OPTIONS".equals(method)) {
                sendPreflightResponse(out, headers);
                return;
            }

            if ("GET".equals(method) && ("/".equals(path) || "/index.html".equals(path))) {
                touchActivity();
                if (queryParams.containsKey("code") || queryParams.containsKey("error") || queryParams.containsKey("state")) {
                    String html = buildOAuthCallbackHtml();
                    sendResponse(out, 200, "OK", "text/html; charset=utf-8", html.getBytes(StandardCharsets.UTF_8));
                    return;
                }
                String html = buildUploadPageHtml(detectLocalIpAddress(), activePort);
                sendResponse(out, 200, "OK", "text/html; charset=utf-8", html.getBytes(StandardCharsets.UTF_8));
                return;
            }

            if ("GET".equals(method) && "/status".equals(path)) {
                JSONObject json = new JSONObject();
                json.put("ok", true);
                json.put("device", "OmniVault TV");
                json.put("ip", detectLocalIpAddress());
                json.put("port", activePort);
                json.put("pinRequired", !activePin.isEmpty());
                sendJson(out, 200, "OK", json.toString());
                return;
            }

            if ("GET".equals(method) && "/api/ping".equals(path)) {
                JSONObject json = new JSONObject();
                json.put("ok", true);
                json.put("name", "OmniVault TV");
                json.put("device", getDeviceName());
                json.put("version", getAppVersion());
                json.put("ip", detectLocalIpAddress());
                json.put("port", activePort);
                json.put("pinRequired", isPinRequired());
                sendJson(out, 200, "OK", json.toString());
                return;
            }

            if ("POST".equals(method) && "/api/send-to-tv".equals(path)) {
                handleSendToTv(s.getInetAddress(), in, out, headers, queryParams);
                return;
            }

            if ("GET".equals(method) && "/verify-pin".equals(path)) {
                String remoteKey = remoteIpKey(s.getInetAddress());
                long retrySec = pinLockoutRetrySeconds(remoteKey);
                if (retrySec > 0) {
                    sendTooManyPinAttempts(out, retrySec);
                    return;
                }
                String candidate = headers.get("x-pin");
                if (candidate == null) candidate = queryParams.get("pin");
                if (verifyPin(candidate)) {
                    clearPinFailures(remoteKey);
                    touchActivity();
                    JSONObject json = new JSONObject();
                    json.put("ok", true);
                    json.put("connected", true);
                    json.put("device", "OmniVault TV");
                    sendJson(out, 200, "OK", json.toString());
                } else {
                    long backoff = recordPinFailure(remoteKey);
                    if (backoff > 0) {
                        sendTooManyPinAttempts(out, backoff);
                    } else {
                        sendJson(out, 403, "Forbidden", "{\"ok\":false,\"error\":\"Incorrect PIN — check your TV screen\"}");
                    }
                }
                return;
            }

            if ("POST".equals(method) && "/upload".equals(path)) {
                handleUpload(in, out, headers, queryParams);
                return;
            }

            if ("GET".equals(method) && ("/oauth-callback".equals(path) || path.startsWith("/oauth-callback/"))) {
                touchActivity();
                String html = buildOAuthCallbackHtml();
                sendResponse(out, 200, "OK", "text/html; charset=utf-8", html.getBytes(StandardCharsets.UTF_8));
                return;
            }

            if ("POST".equals(method) && "/oauth-token".equals(path)) {
                handleOAuthToken(s.getInetAddress(), in, out, headers);
                return;
            }

            if ("GET".equals(method) && "/cloud-guide".equals(path)) {
                touchActivity();
                String provider = queryParams.get("provider");
                if (!"gdrive".equals(provider) && !"onedrive".equals(provider) && !"dropbox".equals(provider)) {
                    provider = "gdrive";
                }
                String html = buildCloudGuideHtml(provider, activePort);
                sendResponse(out, 200, "OK", "text/html; charset=utf-8", html.getBytes(StandardCharsets.UTF_8));
                return;
            }

            if ("POST".equals(method) && "/cloud-client-id".equals(path)) {
                handleCloudClientId(s.getInetAddress(), in, out, headers);
                return;
            }

            if ("GET".equals(method) && "/cloud-stream".equals(path)) {
                String id = queryParams.get("id");
                String[] spec = id != null ? streamRegistry.get(id) : null;
                if (spec == null) {
                    sendJson(out, 404, "Not Found", "{\"ok\":false}");
                    return;
                }
                touchActivity();
                HttpURLConnection up = (HttpURLConnection) new URL(spec[0]).openConnection();
                up.setInstanceFollowRedirects(true);
                up.setConnectTimeout(15000);
                up.setReadTimeout(30000);
                if (!spec[1].isEmpty()) up.setRequestProperty("Authorization", spec[1]);
                String range = headers.get("range");
                if (range != null) up.setRequestProperty("Range", range);
                try {
                    int code = up.getResponseCode();
                    String ct = up.getContentType() != null ? up.getContentType() : "application/octet-stream";
                    String cr = up.getHeaderField("Content-Range");
                    long cl = up.getContentLengthLong();
                    StringBuilder hdr = new StringBuilder();
                    hdr.append("HTTP/1.1 ").append(code).append(code == 206 ? " Partial Content\r\n" : " OK\r\n");
                    hdr.append("Content-Type: ").append(ct).append("\r\n");
                    hdr.append("Accept-Ranges: bytes\r\n");
                    if (cr != null) hdr.append("Content-Range: ").append(cr).append("\r\n");
                    if (cl >= 0) hdr.append("Content-Length: ").append(cl).append("\r\n");
                    hdr.append("Connection: close\r\n\r\n");
                    out.write(hdr.toString().getBytes(StandardCharsets.ISO_8859_1));
                    InputStream is = (code >= 200 && code < 400) ? up.getInputStream() : up.getErrorStream();
                    if (is != null) {
                        try (InputStream stream = is) {
                            byte[] buf = new byte[65536];
                            int n;
                            while ((n = stream.read(buf)) > 0) out.write(buf, 0, n);
                        }
                    }
                    out.flush();
                } finally {
                    up.disconnect();
                }
                return;
            }

            sendJson(out, 404, "Not Found", "{\"ok\":false,\"error\":\"Not found\"}");
        } catch (Exception e) {
            Log.w(TAG, "Client handling error: " + e.getMessage());
        }
    }

    private void handleUpload(
            BufferedInputStream in,
            BufferedOutputStream out,
            Map<String, String> headers,
            Map<String, String> queryParams
    ) throws Exception {
        long contentLength = parseContentLength(headers.get("content-length"));
        if (contentLength > MAX_UPLOAD_BYTES) {
            sendJson(out, 413, "Payload Too Large", "{\"ok\":false,\"error\":\"File exceeds 2 GB limit\"}");
            return;
        }
        String contentType = headers.get("content-type");
        if (contentType == null) contentType = "";
        String lowerCt = contentType.toLowerCase(Locale.US);

        String headerPin = headers.get("x-pin");
        if (headerPin == null) headerPin = queryParams.get("pin");

        if (lowerCt.startsWith("multipart/form-data")) {
            String boundary = extractMultipartBoundary(contentType);
            if (boundary == null || boundary.isEmpty()) {
                sendJson(out, 400, "Bad Request", "{\"ok\":false,\"error\":\"Missing multipart boundary\"}");
                return;
            }
            if (contentLength < 0) {
                sendJson(out, 411, "Length Required", "{\"ok\":false,\"error\":\"Missing Content-Length\"}");
                return;
            }
            handleMultipartUpload(in, out, boundary, contentLength, headerPin);
            return;
        }

        // Raw binary upload mode
        if (!verifyPin(headerPin)) {
            sendJson(out, 403, "Forbidden", "{\"ok\":false,\"error\":\"Invalid PIN\"}");
            return;
        }

        String rawName = headers.get("x-filename");
        if (rawName == null || rawName.isEmpty()) {
            rawName = queryParams.get("filename");
        }
        String safeName = sanitizeFilename(rawName);
        if (safeName.isEmpty()) {
            safeName = "upload-" + System.currentTimeMillis() + ".bin";
        }

        File dest = allocateUniqueFile(getDownloadDir(), safeName);
        long written = 0L;
        try (FileOutputStream fos = new FileOutputStream(dest)) {
            byte[] buf = new byte[IO_BUFFER_SIZE];
            long remaining = contentLength >= 0 ? contentLength : MAX_UPLOAD_BYTES;
            while (remaining > 0) {
                int toRead = (int) Math.min(buf.length, remaining);
                int r = in.read(buf, 0, toRead);
                if (r < 0) break;
                fos.write(buf, 0, r);
                written += r;
                remaining -= r;
                if (written > MAX_UPLOAD_BYTES) {
                    throw new IOException("Upload exceeded limit");
                }
            }
            fos.flush();
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            dest.delete();
            sendJson(out, 500, "Internal Server Error", "{\"ok\":false,\"error\":\"Write failed\"}");
            return;
        }

        touchActivity();
        notifyUploaded(dest.getName(), written, dest.getAbsolutePath());
        sendUploadOk(out, dest.getName(), written, dest.getAbsolutePath());
    }

    private void handleMultipartUpload(
            BufferedInputStream in,
            BufferedOutputStream out,
            String boundary,
            long contentLength,
            String headerPin
    ) throws Exception {
        if (contentLength > MAX_MULTIPART_BYTES) {
            sendJson(out, 413, "Payload Too Large", "{\"ok\":false,\"error\":\"Use the OmniVault upload page for files over 64 MB (up to 2 GB)\"}");
            return;
        }
        byte[] body = readExactBytes(in, contentLength, MAX_MULTIPART_BYTES);
        byte[] boundaryBytes = ("--" + boundary).getBytes(StandardCharsets.ISO_8859_1);

        String formPin = headerPin;
        String fileName = null;
        int fileDataStart = -1;
        int fileDataEnd = -1;

        int pos = indexOf(body, boundaryBytes, 0);
        while (pos >= 0) {
            int partStart = pos + boundaryBytes.length;
            if (partStart + 1 < body.length && body[partStart] == '-' && body[partStart + 1] == '-') {
                break; // end boundary
            }
            if (partStart + 1 < body.length && body[partStart] == '\r' && body[partStart + 1] == '\n') {
                partStart += 2;
            }
            int nextBoundary = indexOf(body, boundaryBytes, partStart);
            if (nextBoundary < 0) break;

            int partEnd = nextBoundary;
            if (partEnd >= 2 && body[partEnd - 2] == '\r' && body[partEnd - 1] == '\n') {
                partEnd -= 2;
            }

            byte[] sep = "\r\n\r\n".getBytes(StandardCharsets.ISO_8859_1);
            int headerEnd = indexOf(body, sep, partStart);
            if (headerEnd >= 0 && headerEnd < partEnd) {
                String partHeaders = new String(body, partStart, headerEnd - partStart, StandardCharsets.UTF_8);
                int dataStart = headerEnd + 4;
                String disp = extractHeaderLine(partHeaders, "content-disposition");
                String name = extractParam(disp, "name");
                String fn = extractParam(disp, "filename");

                if ("pin".equalsIgnoreCase(name)) {
                    formPin = new String(body, dataStart, partEnd - dataStart, StandardCharsets.UTF_8).trim();
                } else if (fn != null && !fn.isEmpty() && fileName == null) {
                    fileName = fn;
                    fileDataStart = dataStart;
                    fileDataEnd = partEnd;
                }
            }
            pos = nextBoundary;
        }

        if (!verifyPin(formPin)) {
            sendJson(out, 403, "Forbidden", "{\"ok\":false,\"error\":\"Invalid PIN\"}");
            return;
        }
        if (fileName == null || fileDataStart < 0 || fileDataEnd < fileDataStart) {
            sendJson(out, 400, "Bad Request", "{\"ok\":false,\"error\":\"No file found in upload\"}");
            return;
        }

        String safeName = sanitizeFilename(fileName);
        if (safeName.isEmpty()) {
            safeName = "upload-" + System.currentTimeMillis() + ".bin";
        }
        File dest = allocateUniqueFile(getDownloadDir(), safeName);
        int len = fileDataEnd - fileDataStart;
        try (FileOutputStream fos = new FileOutputStream(dest)) {
            fos.write(body, fileDataStart, len);
            fos.flush();
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            dest.delete();
            sendJson(out, 500, "Internal Server Error", "{\"ok\":false,\"error\":\"Write failed\"}");
            return;
        }

        touchActivity();
        notifyUploaded(dest.getName(), len, dest.getAbsolutePath());
        sendUploadOk(out, dest.getName(), len, dest.getAbsolutePath());
    }

    private void handleOAuthToken(
            InetAddress remoteAddr,
            BufferedInputStream in,
            BufferedOutputStream out,
            Map<String, String> headers
    ) throws Exception {
        if (remoteAddr == null || !(remoteAddr.isLoopbackAddress() || remoteAddr.isSiteLocalAddress())) {
            sendJson(out, 403, "Forbidden", "{\"ok\":false,\"error\":\"Local requests only\"}");
            return;
        }
        long contentLength = parseContentLength(headers.get("content-length"));
        if (contentLength <= 0 || contentLength > 64 * 1024) {
            sendJson(out, 400, "Bad Request", "{\"ok\":false,\"error\":\"Invalid token payload\"}");
            return;
        }
        byte[] body = readExactBytes(in, contentLength, 64 * 1024);
        JSONObject json = new JSONObject(new String(body, StandardCharsets.UTF_8));
        String provider = json.optString("provider", "");
        String accountId = json.optString("accountId", "");
        String accessToken = json.optString("accessToken", "");
        String code = json.optString("code", "");

        if (accessToken.isEmpty() && code.isEmpty()) {
            sendJson(out, 400, "Bad Request", "{\"ok\":false,\"error\":\"Missing token or code\"}");
            return;
        }

        touchActivity();
        if (callback != null) {
            callback.onOAuthCallback(provider, accountId, accessToken, code);
        }
        sendJson(out, 200, "OK", "{\"ok\":true}");
    }

    private void notifyUploaded(String filename, long size, String absPath) {
        if (callback != null) {
            callback.onFileUploaded(filename, size, absPath);
        }
    }

    private void sendUploadOk(OutputStream out, String filename, long size, String absPath) throws Exception {
        JSONObject json = new JSONObject();
        json.put("ok", true);
        json.put("filename", filename);
        json.put("size", size);
        json.put("path", absPath);
        sendJson(out, 200, "OK", json.toString());
    }

    private void touchActivity() {
        lastActivityMs.set(System.currentTimeMillis());
    }

    private boolean verifyPin(String candidate) {
        String expected = this.activePin;
        if (expected == null || expected.isEmpty()) {
            return true;
        }
        if (candidate == null) return false;
        return MessageDigest.isEqual(
                expected.getBytes(StandardCharsets.UTF_8),
                candidate.trim().getBytes(StandardCharsets.UTF_8)
        );
    }

    private static String remoteIpKey(InetAddress addr) {
        return addr != null && addr.getHostAddress() != null ? addr.getHostAddress() : "unknown";
    }

    private long pinLockoutRetrySeconds(String remoteKey) {
        PinAttemptState st = pinAttempts.get(remoteKey);
        if (st == null) return 0L;
        long remainMs = st.lockUntilMs - System.currentTimeMillis();
        return remainMs > 0 ? (long) Math.ceil(remainMs / 1000.0) : 0L;
    }

    private long recordPinFailure(String remoteKey) {
        String expected = this.activePin;
        if (expected == null || expected.isEmpty()) return 0L;
        PinAttemptState st = pinAttempts.computeIfAbsent(remoteKey, k -> new PinAttemptState());
        synchronized (st) {
            st.fails++;
            if (st.fails >= MAX_PIN_FAILS_BEFORE_BACKOFF) {
                int exp = Math.min(st.fails - MAX_PIN_FAILS_BEFORE_BACKOFF, 6);
                long delayMs = Math.min(PIN_BACKOFF_MAX_MS, PIN_BACKOFF_BASE_MS * (1L << exp));
                st.lockUntilMs = System.currentTimeMillis() + delayMs;
                return (long) Math.ceil(delayMs / 1000.0);
            }
            return 0L;
        }
    }

    private void clearPinFailures(String remoteKey) {
        pinAttempts.remove(remoteKey);
    }

    private void sendTooManyPinAttempts(OutputStream out, long retrySec) throws IOException {
        String body = "{\"ok\":false,\"error\":\"Too many failed PIN attempts — wait " + retrySec + "s\"}";
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 429 Too Many Requests\r\n");
        sb.append("Content-Type: application/json; charset=utf-8\r\n");
        sb.append("Content-Length: ").append(bytes.length).append("\r\n");
        sb.append("Retry-After: ").append(retrySec).append("\r\n");
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.ISO_8859_1));
        out.write(bytes);
        out.flush();
    }

    private static byte[] readHeaderBytes(InputStream in) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream(512);
        int state = 0;
        while (baos.size() < MAX_HEADER_BYTES) {
            int b = in.read();
            if (b < 0) break;
            baos.write(b);
            if ((state == 0 && b == '\r')
                    || (state == 1 && b == '\n')
                    || (state == 2 && b == '\r')
                    || (state == 3 && b == '\n')) {
                state++;
                if (state == 4) {
                    return baos.toByteArray();
                }
            } else {
                state = (b == '\r') ? 1 : 0;
            }
        }
        return baos.size() > 0 ? baos.toByteArray() : null;
    }

    private static byte[] readExactBytes(InputStream in, long length, long maxBytes) throws IOException {
        if (length > maxBytes) {
            throw new IOException("Body exceeds max bytes");
        }
        int expected = (int) length;
        byte[] data = new byte[expected];
        int offset = 0;
        while (offset < expected) {
            int r = in.read(data, offset, expected - offset);
            if (r < 0) break;
            offset += r;
        }
        if (offset < expected) {
            byte[] trimmed = new byte[offset];
            System.arraycopy(data, 0, trimmed, 0, offset);
            return trimmed;
        }
        return data;
    }

    private static byte[] readHttpBody(InputStream in, Map<String, String> headers, int maxBytes) throws IOException {
        String te = headers.get("transfer-encoding");
        if (te != null && te.toLowerCase(Locale.US).contains("chunked")) {
            return readChunkedBytes(in, maxBytes);
        }
        long len = parseContentLength(headers.get("content-length"));
        if (len <= 0 || len > maxBytes) {
            throw new IllegalArgumentException("Invalid JSON payload size");
        }
        byte[] data = readExactBytes(in, len, maxBytes);
        if (data.length != (int) len) {
            throw new IOException("Incomplete request body");
        }
        return data;
    }

    private static byte[] readChunkedBytes(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream(256);
        while (true) {
            String sizeLine = readAsciiLine(in);
            if (sizeLine == null) throw new IOException("Unexpected EOF in chunked body");
            int semi = sizeLine.indexOf(';');
            if (semi >= 0) sizeLine = sizeLine.substring(0, semi);
            int chunkSize;
            try {
                chunkSize = Integer.parseInt(sizeLine.trim(), 16);
            } catch (NumberFormatException e) {
                throw new IOException("Invalid chunk size");
            }
            if (chunkSize < 0) throw new IOException("Negative chunk size");
            if (chunkSize == 0) {
                // Consume optional trailing headers until blank line
                while (true) {
                    String trailer = readAsciiLine(in);
                    if (trailer == null || trailer.isEmpty()) break;
                }
                break;
            }
            if (out.size() + chunkSize > maxBytes) {
                throw new IllegalArgumentException("Invalid JSON payload size");
            }
            byte[] chunk = readExactBytes(in, chunkSize, maxBytes);
            if (chunk.length != chunkSize) throw new IOException("Truncated chunk");
            out.write(chunk);
            String crlf = readAsciiLine(in);
            if (crlf == null) throw new IOException("Missing CRLF after chunk");
        }
        if (out.size() == 0) throw new IllegalArgumentException("Invalid JSON payload size");
        return out.toByteArray();
    }

    private static String readAsciiLine(InputStream in) throws IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream(32);
        int prev = -1;
        while (line.size() < 4096) {
            int b = in.read();
            if (b < 0) return line.size() == 0 ? null : new String(line.toByteArray(), StandardCharsets.ISO_8859_1);
            if (b == '\n') {
                byte[] arr = line.toByteArray();
                int len = (prev == '\r' && arr.length > 0) ? arr.length - 1 : arr.length;
                return new String(arr, 0, len, StandardCharsets.ISO_8859_1);
            }
            line.write(b);
            prev = b;
        }
        throw new IOException("Line too long");
    }

    private static long parseContentLength(String val) {
        if (val == null || val.trim().isEmpty()) return -1L;
        try {
            return Long.parseLong(val.trim());
        } catch (NumberFormatException e) {
            return -1L;
        }
    }

    private static Map<String, String> parseQuery(String query) {
        Map<String, String> map = new HashMap<>();
        if (query == null || query.isEmpty()) return map;
        String[] pairs = query.split("&");
        for (String pair : pairs) {
            int eq = pair.indexOf('=');
            if (eq > 0) {
                try {
                    String k = URLDecoder.decode(pair.substring(0, eq), "UTF-8");
                    String v = URLDecoder.decode(pair.substring(eq + 1), "UTF-8");
                    map.put(k, v);
                } catch (Exception ignored) {
                }
            }
        }
        return map;
    }

    private static String extractMultipartBoundary(String contentType) {
        String[] parts = contentType.split(";");
        for (String part : parts) {
            String trimmed = part.trim();
            if (trimmed.toLowerCase(Locale.US).startsWith("boundary=")) {
                String b = trimmed.substring(9).trim();
                if (b.startsWith("\"") && b.endsWith("\"") && b.length() >= 2) {
                    b = b.substring(1, b.length() - 1);
                }
                return b;
            }
        }
        return null;
    }

    private static String extractHeaderLine(String headers, String targetLower) {
        String[] lines = headers.split("\r\n");
        for (String line : lines) {
            int colon = line.indexOf(':');
            if (colon > 0 && line.substring(0, colon).trim().equalsIgnoreCase(targetLower)) {
                return line.substring(colon + 1).trim();
            }
        }
        return "";
    }

    private static String extractParam(String headerValue, String paramName) {
        if (headerValue == null || headerValue.isEmpty()) return null;
        String key = paramName.toLowerCase(Locale.US) + "=";
        String[] parts = headerValue.split(";");
        for (String part : parts) {
            String trimmed = part.trim();
            if (trimmed.toLowerCase(Locale.US).startsWith(key)) {
                String val = trimmed.substring(key.length()).trim();
                if (val.startsWith("\"") && val.endsWith("\"") && val.length() >= 2) {
                    val = val.substring(1, val.length() - 1);
                }
                return val;
            }
        }
        return null;
    }

    private static int indexOf(byte[] haystack, byte[] needle, int fromIndex) {
        if (needle.length == 0 || fromIndex >= haystack.length) return -1;
        int max = haystack.length - needle.length;
        for (int i = Math.max(0, fromIndex); i <= max; i++) {
            boolean match = true;
            for (int j = 0; j < needle.length; j++) {
                if (haystack[i + j] != needle[j]) {
                    match = false;
                    break;
                }
            }
            if (match) return i;
        }
        return -1;
    }

    static String sanitizeFilename(String raw) {
        return sanitizeFilename(raw, true);
    }

    static String sanitizeFilename(String raw, boolean urlDecode) {
        if (raw == null) return "";
        String decoded = raw;
        if (urlDecode) {
            try {
                decoded = URLDecoder.decode(raw, "UTF-8");
            } catch (Exception ignored) {
            }
        }
        decoded = decoded.replace('\\', '/');
        int slash = decoded.lastIndexOf('/');
        if (slash >= 0) {
            decoded = decoded.substring(slash + 1);
        }
        decoded = decoded.replace("..", "");
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < decoded.length(); i++) {
            char c = decoded.charAt(i);
            if (c < 32 || c == '<' || c == '>' || c == ':' || c == '"'
                    || c == '/' || c == '\\' || c == '|' || c == '?' || c == '*') {
                sb.append('_');
            } else {
                sb.append(c);
            }
        }
        String cleaned = sb.toString().trim();
        while (cleaned.startsWith(".")) {
            cleaned = cleaned.substring(1).trim();
        }
        while (cleaned.endsWith(".")) {
            cleaned = cleaned.substring(0, cleaned.length() - 1).trim();
        }
        if (cleaned.length() > 180) {
            int dot = cleaned.lastIndexOf('.');
            if (dot > 0 && cleaned.length() - dot <= 16) {
                String ext = cleaned.substring(dot);
                cleaned = cleaned.substring(0, 180 - ext.length()) + ext;
            } else {
                cleaned = cleaned.substring(0, 180);
            }
        }
        return cleaned;
    }

    static File allocateUniqueFile(File dir, String filename) throws IOException {
        File canonicalDir = dir.getCanonicalFile();
        File candidate = new File(canonicalDir, filename).getCanonicalFile();
        if (!candidate.getPath().startsWith(canonicalDir.getPath() + File.separator)
                && !candidate.equals(canonicalDir)) {
            candidate = new File(canonicalDir, "upload-" + System.currentTimeMillis() + ".bin").getCanonicalFile();
        }
        if (!candidate.exists()) {
            return candidate;
        }
        int dot = filename.lastIndexOf('.');
        String stem = dot > 0 ? filename.substring(0, dot) : filename;
        String ext = dot > 0 ? filename.substring(dot) : "";
        for (int i = 1; i < 1000; i++) {
            File next = new File(canonicalDir, stem + " (" + i + ")" + ext).getCanonicalFile();
            if (!next.exists()) return next;
        }
        return new File(canonicalDir, stem + "-" + System.currentTimeMillis() + ext).getCanonicalFile();
    }

    private void sendJson(OutputStream out, int code, String status, String json) throws IOException {
        sendJson(out, code, status, json, false);
    }

    private void sendJson(OutputStream out, int code, String status, String json, boolean allowCors) throws IOException {
        sendResponse(out, code, status, "application/json; charset=utf-8", json.getBytes(StandardCharsets.UTF_8), allowCors);
    }

    private void sendPreflightResponse(OutputStream out, Map<String, String> reqHeaders) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 204 No Content\r\n");
        sb.append("Content-Length: 0\r\n");
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Access-Control-Allow-Origin: *\r\n");
        sb.append("Access-Control-Allow-Headers: Content-Type, X-Filename, X-Pin\r\n");
        sb.append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n");
        String pna = reqHeaders.get("access-control-request-private-network");
        if (pna != null && "true".equalsIgnoreCase(pna.trim())) {
            sb.append("Access-Control-Allow-Private-Network: true\r\n");
        }
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.ISO_8859_1));
        out.flush();
    }

    private void sendResponse(OutputStream out, int code, String status, String contentType, byte[] body) throws IOException {
        sendResponse(out, code, status, contentType, body, false);
    }

    private void sendResponse(OutputStream out, int code, String status, String contentType, byte[] body, boolean allowCors) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(code).append(' ').append(status).append("\r\n");
        sb.append("Content-Type: ").append(contentType).append("\r\n");
        sb.append("Content-Length: ").append(body.length).append("\r\n");
        sb.append("Cache-Control: no-store\r\n");
        if (allowCors) {
            sb.append("Access-Control-Allow-Origin: *\r\n");
            sb.append("Access-Control-Allow-Headers: Content-Type, X-Filename, X-Pin\r\n");
            sb.append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n");
        }
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.ISO_8859_1));
        if (body.length > 0) {
            out.write(body);
        }
        out.flush();
    }

    /**
     * Detects the device's best LAN IPv4 address for Fire TV / Android TV / Wi-Fi / Ethernet.
     * Skips loopback and link-local addresses and prefers wlan0/eth0 and RFC1918 LAN ranges.
     */
    public static String detectLocalIpAddress() {
        String bestIp = null;
        int bestScore = -1;
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            if (interfaces == null) return "127.0.0.1";
            for (NetworkInterface nif : Collections.list(interfaces)) {
                if (!nif.isUp() || nif.isLoopback()) continue;
                String name = nif.getName() != null ? nif.getName().toLowerCase(Locale.US) : "";
                int ifaceScore = 10;
                if (name.startsWith("wlan") || name.startsWith("eth")) ifaceScore = 60;
                else if (name.startsWith("en") || name.startsWith("ap")) ifaceScore = 40;
                else if (name.startsWith("tun") || name.startsWith("ppp") || name.startsWith("rmnet") || name.startsWith("dummy")) {
                    ifaceScore = 1;
                }

                for (InetAddress addr : Collections.list(nif.getInetAddresses())) {
                    if (!(addr instanceof Inet4Address)) continue;
                    if (addr.isLoopbackAddress() || addr.isLinkLocalAddress()) continue;
                    String ip = addr.getHostAddress();
                    if (ip == null || ip.startsWith("169.254.") || ip.startsWith("127.")) continue;

                    int rangeScore = 5;
                    if (ip.startsWith("192.168.")) rangeScore = 30;
                    else if (ip.startsWith("10.")) rangeScore = 20;
                    else if (ip.startsWith("172.")) {
                        String[] octets = ip.split("\\.");
                        if (octets.length >= 2) {
                            try {
                                int second = Integer.parseInt(octets[1]);
                                if (second >= 16 && second <= 31) rangeScore = 18;
                            } catch (NumberFormatException ignored) {
                            }
                        }
                    }

                    int total = ifaceScore + rangeScore;
                    if (total > bestScore) {
                        bestScore = total;
                        bestIp = ip;
                    }
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "IP detection error: " + e.getMessage());
        }
        return bestIp != null ? bestIp : "127.0.0.1";
    }

    private static String buildUploadPageHtml(String ip, int port) {
        return "<!doctype html><html lang='en'><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<title>OmniVault Web Connect</title>"
                + "<style>"
                + "*{box-sizing:border-box;margin:0;padding:0}"
                + "body{background:#090A0D;color:#F4F6FA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}"
                + ".card{width:100%;max-width:440px;background:#12141B;border:1px solid #262A36;border-radius:16px;padding:24px;box-shadow:0 20px 60px rgba(0,0,0,.55)}"
                + ".brand{display:flex;align-items:center;gap:10px;margin-bottom:6px}"
                + ".dot{width:12px;height:12px;border-radius:3px;background:#E5A952}"
                + "h1{font-size:20px;font-weight:700;letter-spacing:-0.01em}"
                + ".sub{color:#8E96A8;font-size:13px;margin-bottom:20px}"
                + "label{display:block;font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#A5ADBE;margin-bottom:6px}"
                + "input[type=text],input[type=password]{width:100%;background:#090A0D;border:1px solid #2B303E;border-radius:10px;color:#F4F6FA;padding:12px 14px;font-size:18px;letter-spacing:.2em;text-align:center;margin-bottom:16px;outline:none}"
                + "input:focus{border-color:#E5A952}"
                + ".drop{border:1.5px dashed #3A3F50;border-radius:14px;padding:26px 16px;text-align:center;cursor:pointer;transition:.15s;margin-bottom:14px;background:#0C0E13}"
                + ".drop.over{border-color:#E5A952;background:#17150F}"
                + ".drop strong{color:#E5A952;display:block;margin-bottom:4px;font-size:15px}"
                + ".drop span{color:#8E96A8;font-size:12px}"
                + "button{width:100%;background:#E5A952;color:#090A0D;border:none;border-radius:10px;padding:13px;font-size:15px;font-weight:700;cursor:pointer}"
                + "button:disabled{opacity:.45;cursor:not-allowed}"
                + ".bar{height:6px;background:#1E222E;border-radius:99px;overflow:hidden;margin-top:14px;display:none}"
                + ".fill{height:100%;width:0;background:#E5A952;transition:width .1s}"
                + ".status{margin-top:12px;font-size:13px;color:#A5ADBE;min-height:18px;word-break:break-word}"
                + ".ok{color:#5BD18A}.err{color:#F26B6B}"
                + ".list{margin-top:12px;font-size:12px;color:#8E96A8;max-height:120px;overflow:auto}"
                + "</style></head><body><div class='card'>"
                + "<div class='brand'><span class='dot'></span><h1>OmniVault Web Connect</h1></div>"
                + "<div class='sub'>Send files straight to your TV &middot; http://" + ip + ":" + port + "</div>"
                + "<div id='stepPin'>"
                + "<label for='pin'>TV PIN</label>"
                + "<input id='pin' type='text' inputmode='numeric' maxlength='12' placeholder='Enter PIN' autocomplete='off'>"
                + "<button id='connect'>Connect to TV</button>"
                + "<div class='status' id='pinStatus'></div>"
                + "</div>"
                + "<div id='stepUpload' style='display:none'>"
                + "<div style='display:flex;align-items:center;justify-content:space-between;background:#10231A;border:1px solid #26593F;border-radius:10px;padding:10px 14px;margin-bottom:16px'>"
                + "<span style='color:#5BD18A;font-weight:700;font-size:13px'>&#10003; Connected to OmniVault TV</span>"
                + "<a href='#' id='disconnect' style='color:#A5ADBE;font-size:12px;text-decoration:none'>Disconnect</a>"
                + "</div>"
                + "<div class='drop' id='drop'><strong>Choose or drop files</strong><span>Videos, APKs, subtitles, ZIPs, PDFs &mdash; up to 2 GB each</span>"
                + "<input id='file' type='file' multiple hidden></div>"
                + "<button id='send' disabled>Upload to TV</button>"
                + "<div class='bar' id='bar'><div class='fill' id='fill'></div></div>"
                + "<div class='status' id='status'></div>"
                + "<div class='list' id='list'></div>"
                + "</div>"
                + "</div><script>"
                + "var stepPin=document.getElementById('stepPin'),stepUp=document.getElementById('stepUpload'),"
                + "connBtn=document.getElementById('connect'),pinSt=document.getElementById('pinStatus'),disc=document.getElementById('disconnect'),"
                + "drop=document.getElementById('drop'),inp=document.getElementById('file'),pin=document.getElementById('pin'),"
                + "btn=document.getElementById('send'),bar=document.getElementById('bar'),fill=document.getElementById('fill'),"
                + "st=document.getElementById('status'),list=document.getElementById('list'),files=[],verifiedPin='';"
                + "var qsPin=new URLSearchParams(window.location.search||'').get('pin');"
                + "if(qsPin){pin.value=qsPin;}"
                + "fetch('/status').then(function(r){return r.json();}).then(function(d){"
                + "if(d&&d.pinRequired===false){verifiedPin='';stepPin.style.display='none';stepUp.style.display='block';}"
                + "}).catch(function(){});"
                + "function doConnect(){var v=pin.value.trim();if(!v){pinSt.className='status err';pinSt.textContent='Enter the 4-digit PIN shown on your TV';return;}"
                + "connBtn.disabled=true;pinSt.className='status';pinSt.textContent='Connecting...';"
                + "fetch('/verify-pin?pin='+encodeURIComponent(v)).then(function(r){return r.json().then(function(d){return {ok:r.ok,d:d};});})"
                + ".then(function(res){connBtn.disabled=false;if(res.ok){verifiedPin=v;stepPin.style.display='none';stepUp.style.display='block';pinSt.textContent='';}"
                + "else{pinSt.className='status err';pinSt.textContent=res.d.error||'Incorrect PIN';}})"
                + ".catch(function(){connBtn.disabled=false;pinSt.className='status err';pinSt.textContent='Connection failed';});}"
                + "connBtn.onclick=doConnect;"
                + "pin.onkeydown=function(e){if(e.key==='Enter')doConnect();};"
                + "disc.onclick=function(e){e.preventDefault();verifiedPin='';stepUp.style.display='none';stepPin.style.display='block';st.textContent='';list.innerHTML='';files=[];inp.value='';btn.disabled=true;};"
                + "function fmt(n){if(n<1024)return n+' B';if(n<1048576)return (n/1024).toFixed(1)+' KB';return (n/1048576).toFixed(1)+' MB';}"
                + "function render(){list.innerHTML=files.map(function(f){return '<div>&bull; '+f.name.replace(/</g,'&lt;')+' ('+fmt(f.size)+')</div>';}).join('');btn.disabled=files.length===0;}"
                + "drop.onclick=function(){inp.click();};"
                + "inp.onchange=function(){files=Array.prototype.slice.call(inp.files||[]);render();};"
                + "['dragenter','dragover'].forEach(function(e){drop.addEventListener(e,function(ev){ev.preventDefault();drop.classList.add('over');});});"
                + "['dragleave','drop'].forEach(function(e){drop.addEventListener(e,function(ev){ev.preventDefault();drop.classList.remove('over');});});"
                + "drop.addEventListener('drop',function(ev){files=Array.prototype.slice.call(ev.dataTransfer.files||[]);render();});"
                + "btn.onclick=async function(){"
                + "if(!files.length)return;btn.disabled=true;bar.style.display='block';var ok=0;"
                + "for(var i=0;i<files.length;i++){var f=files[i];st.className='status';st.textContent='Uploading '+f.name+' ('+(i+1)+'/'+files.length+')...';"
                + "var res=await new Promise(function(resolve){"
                + "var x=new XMLHttpRequest();x.open('POST','/upload',true);"
                + "x.setRequestHeader('X-Pin',verifiedPin||pin.value.trim());"
                + "x.setRequestHeader('X-Filename',encodeURIComponent(f.name));"
                + "x.setRequestHeader('Content-Type','application/octet-stream');"
                + "x.upload.onprogress=function(e){if(e.lengthComputable){fill.style.width=Math.round((e.loaded/e.total)*100)+'%';}};"
                + "x.onload=function(){resolve({s:x.status,t:x.responseText});};"
                + "x.onerror=function(){resolve({s:0,t:'Network error'});};"
                + "x.send(f);});"
                + "if(res.s===200){ok++;}else{var msg='Upload failed';try{msg=JSON.parse(res.t).error||msg;}catch(e){}st.className='status err';st.textContent=msg;btn.disabled=false;return;}}"
                + "fill.style.width='100%';st.className='status ok';st.textContent='Sent '+ok+' file'+(ok===1?'':'s')+' to OmniVault Downloads!';"
                + "files=[];inp.value='';render();btn.disabled=true;};"
                + "</script></body></html>";
    }

    private static String buildOAuthCallbackHtml() {
        return "<!doctype html><html lang='en'><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<title>OmniVault Sign-In</title>"
                + "<style>body{background:#090A0D;color:#F4F6FA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center}"
                + ".card{background:#12141B;border:1px solid #262A36;border-radius:16px;padding:28px 32px;max-width:420px}"
                + "h1{font-size:19px;color:#E5A952;margin-bottom:8px}p{font-size:14px;color:#A5ADBE}</style></head>"
                + "<body><div class='card'><h1 id='h'>Completing sign-in&hellip;</h1><p id='p'>Please wait a moment.</p></div>"
                + "<script>"
                + "(function(){"
                + "var hash=new URLSearchParams((window.location.hash||'').replace(/^#/,''));"
                + "var qs=new URLSearchParams(window.location.search||'');"
                + "var token=hash.get('access_token')||qs.get('access_token')||'';"
                + "var code=qs.get('code')||'';"
                + "var state=hash.get('state')||qs.get('state')||'';"
                + "var sp=state.split('|');"
                + "var pm=(window.location.pathname||'').match(/^\\/oauth-callback\\/([^\\/]+)/);"
                + "var pathPart=pm?pm[1]:'';"
                + "var provider=pathPart||qs.get('oauth_provider')||sp[0]||'';"
                + "var accountId=sp[1]||'';"
                + "var err=qs.get('error')||hash.get('error')||'';"
                + "var h=document.getElementById('h'),p=document.getElementById('p');"
                + "if(err){h.textContent='Sign-in cancelled';p.textContent=err;return;}"
                + "if(!token&&!code){h.textContent='No token received';p.textContent='Return to OmniVault and try again.';return;}"
                + "fetch('/oauth-token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider:provider,accountId:accountId,accessToken:token,code:code})})"
                + ".then(function(r){if(r.ok){h.textContent='Signed in!';p.textContent='Returning to OmniVault\\u2026';setTimeout(function(){window.close();},900);}else{h.textContent='Sign-in failed';p.textContent='Server rejected callback.';}})"
                + ".catch(function(){h.textContent='Connection lost';p.textContent='Return to OmniVault and retry.';});"
                + "})();"
                + "</script></body></html>";
    }

    private static String optStringOrEmpty(JSONObject json, String key) {
        if (json == null || json.isNull(key)) return "";
        return json.optString(key, "");
    }

    private void handleSendToTv(
            InetAddress remoteAddr,
            BufferedInputStream in,
            BufferedOutputStream out,
            Map<String, String> headers,
            Map<String, String> queryParams
    ) throws Exception {
        if (remoteAddr == null || !(remoteAddr.isLoopbackAddress() || remoteAddr.isSiteLocalAddress())) {
            sendJson(out, 403, "Forbidden", "{\"ok\":false,\"error\":\"LAN requests only\"}");
            return;
        }
        String ct = headers.get("content-type");
        if (ct == null || !ct.toLowerCase(Locale.US).startsWith("application/json")) {
            sendJson(out, 415, "Unsupported Media Type", "{\"ok\":false,\"error\":\"Content-Type must be application/json\"}");
            return;
        }
        byte[] body;
        try {
            body = readHttpBody(in, headers, MAX_JSON_BODY_BYTES);
        } catch (IllegalArgumentException e) {
            sendJson(out, 400, "Bad Request", "{\"ok\":false,\"error\":\"Invalid JSON payload size\"}");
            return;
        } catch (IOException e) {
            sendJson(out, 400, "Bad Request", "{\"ok\":false,\"error\":\"Incomplete request body\"}");
            return;
        }

        JSONObject json;
        try {
            json = new JSONObject(new String(body, StandardCharsets.UTF_8));
        } catch (Exception e) {
            sendJson(out, 400, "Bad Request", "{\"ok\":false,\"error\":\"Malformed JSON body\"}");
            return;
        }

        String remoteKey = remoteIpKey(remoteAddr);
        long retrySec = pinLockoutRetrySeconds(remoteKey);
        if (retrySec > 0) {
            sendTooManyPinAttempts(out, retrySec);
            return;
        }

        String candidatePin = headers.get("x-pin");
        if (candidatePin == null || candidatePin.trim().isEmpty()) {
            candidatePin = optStringOrEmpty(json, "pin");
        }
        if (candidatePin == null || candidatePin.trim().isEmpty()) {
            candidatePin = queryParams.get("pin");
        }
        if (!verifyPin(candidatePin)) {
            long backoff = recordPinFailure(remoteKey);
            if (backoff > 0) {
                sendTooManyPinAttempts(out, backoff);
            } else {
                sendJson(out, 403, "Forbidden", "{\"ok\":false,\"error\":\"Invalid or missing pairing PIN\"}");
            }
            return;
        }
        clearPinFailures(remoteKey);

        String url = optStringOrEmpty(json, "url").trim();
        if (!isValidHttpUrl(url)) {
            sendJson(out, 400, "Bad Request", "{\"ok\":false,\"error\":\"URL must be a valid http:// or https:// address\"}");
            return;
        }

        String requestedType = optStringOrEmpty(json, "type").trim().toLowerCase(Locale.US);
        if (requestedType.isEmpty()) requestedType = "auto";
        if (!"auto".equals(requestedType)
                && !"video".equals(requestedType)
                && !"download".equals(requestedType)
                && !"pdf".equals(requestedType)
                && !"apk".equals(requestedType)) {
            sendJson(out, 400, "Bad Request", "{\"ok\":false,\"error\":\"type must be auto, video, download, pdf, or apk\"}");
            return;
        }

        String resolvedType = "auto".equals(requestedType) ? classifySendUrl(url) : requestedType;
        String rawTitle = optStringOrEmpty(json, "title").trim();
        String title = deriveTitleFromUrl(url, rawTitle);
        String id = "stv-" + Long.toHexString(System.currentTimeMillis()) + "-" + Long.toHexString(System.nanoTime() & 0xffffL);

        touchActivity();
        if (callback != null) {
            callback.onSendToTv(id, url, requestedType, resolvedType, title);
        }

        JSONObject resp = new JSONObject();
        resp.put("ok", true);
        resp.put("id", id);
        resp.put("url", url);
        resp.put("type", requestedType);
        resp.put("resolvedType", resolvedType);
        resp.put("title", title);
        resp.put("status", "queued");
        sendJson(out, 200, "OK", resp.toString());
    }

    static boolean isValidHttpUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty() || rawUrl.length() > 4096) return false;
        for (int i = 0; i < rawUrl.length(); i++) {
            char c = rawUrl.charAt(i);
            if (c <= 0x20 || c == 0x7f) return false;
        }
        try {
            URI uri = new URI(rawUrl);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || host == null || host.isEmpty()) return false;
            String proto = scheme.toLowerCase(Locale.US);
            return "http".equals(proto) || "https".equals(proto);
        } catch (Exception e) {
            return false;
        }
    }

    static String extractUrlExtension(String rawUrl) {
        String path = rawUrl;
        try {
            path = new URL(rawUrl).getPath();
        } catch (Exception ignored) {
            int q = path.indexOf('?');
            if (q >= 0) path = path.substring(0, q);
            int h = path.indexOf('#');
            if (h >= 0) path = path.substring(0, h);
        }
        if (path == null || path.isEmpty()) return "";
        try {
            path = URLDecoder.decode(path, "UTF-8");
        } catch (Exception ignored) {
        }
        int slash = path.lastIndexOf('/');
        String last = slash >= 0 ? path.substring(slash + 1) : path;
        int dot = last.lastIndexOf('.');
        if (dot <= 0 || dot == last.length() - 1) return "";
        return last.substring(dot + 1).toLowerCase(Locale.US);
    }

    static String classifySendUrl(String rawUrl) {
        String ext = extractUrlExtension(rawUrl);
        if (ext.isEmpty()) return "download";
        if ("mp4".equals(ext) || "mkv".equals(ext) || "m3u8".equals(ext) || "mpd".equals(ext)
                || "webm".equals(ext) || "mov".equals(ext) || "avi".equals(ext)
                || "m4v".equals(ext) || "ts".equals(ext) || "flv".equals(ext) || "wmv".equals(ext)) {
            return "video";
        }
        if ("pdf".equals(ext)) return "pdf";
        if ("apk".equals(ext) || "apks".equals(ext) || "xapk".equals(ext)) return "apk";
        return "download";
    }

    static String resolveDownloadFilename(String urlStr, String title, String resolvedType) {
        String urlExt = extractUrlExtension(urlStr);
        String candidate = sanitizeFilename(title, false);
        if (candidate.isEmpty()) {
            candidate = sanitizeFilename(deriveTitleFromUrl(urlStr, ""), false);
        }
        while (candidate.startsWith(".")) {
            candidate = candidate.substring(1).trim();
        }
        if (candidate.isEmpty()) {
            candidate = "sent-" + System.currentTimeMillis();
        }
        int dot = candidate.lastIndexOf('.');
        boolean hasExt = dot > 0 && dot < candidate.length() - 1 && (candidate.length() - dot <= 10);
        String lower = candidate.toLowerCase(Locale.US);

        if ("pdf".equals(resolvedType)) {
            if (!lower.endsWith(".pdf")) candidate += ".pdf";
        } else if ("apk".equals(resolvedType)) {
            if (!lower.matches(".*\\.(apk|apks|xapk)$")) candidate += ".apk";
        } else if (!hasExt && !urlExt.isEmpty() && urlExt.length() <= 8) {
            candidate += "." + urlExt;
        }
        return candidate;
    }

    static String deriveTitleFromUrl(String rawUrl, String explicitTitle) {
        if (explicitTitle != null && !explicitTitle.trim().isEmpty()) {
            String t = explicitTitle.trim();
            return t.length() > 140 ? t.substring(0, 140) : t;
        }
        try {
            URL u = new URL(rawUrl);
            String path = u.getPath();
            if (path != null && !path.isEmpty()) {
                int slash = path.lastIndexOf('/');
                String last = slash >= 0 ? path.substring(slash + 1) : path;
                try { last = URLDecoder.decode(last, "UTF-8"); } catch (Exception ignored) {}
                last = last.trim();
                if (!last.isEmpty()) return last.length() > 140 ? last.substring(0, 140) : last;
            }
            if (u.getHost() != null && !u.getHost().isEmpty()) return u.getHost();
        } catch (Exception ignored) {
        }
        return rawUrl.length() > 140 ? rawUrl.substring(0, 140) : rawUrl;
    }

    private void handleCloudClientId(
            InetAddress remoteAddr,
            BufferedInputStream in,
            BufferedOutputStream out,
            Map<String, String> headers
    ) throws Exception {
        if (remoteAddr == null || !(remoteAddr.isLoopbackAddress() || remoteAddr.isSiteLocalAddress())) {
            sendJson(out, 403, "Forbidden", "{\"ok\":false,\"error\":\"LAN only\"}");
            return;
        }
        long len = parseContentLength(headers.get("content-length"));
        if (len <= 0 || len > 16 * 1024) {
            sendJson(out, 400, "Bad Request", "{\"ok\":false,\"error\":\"Invalid payload\"}");
            return;
        }
        byte[] body = readExactBytes(in, len, 16 * 1024);
        JSONObject json = new JSONObject(new String(body, StandardCharsets.UTF_8));
        String provider = json.optString("provider", "").trim();
        String clientId = json.optString("clientId", "").trim();
        String clientSecret = json.optString("clientSecret", "").trim();
        String label = json.optString("label", "").trim();
        String clientType = json.optString("clientType", "").trim();
        if ((!"gdrive".equals(provider) && !"onedrive".equals(provider) && !"dropbox".equals(provider)) || clientId.isEmpty()) {
            sendJson(out, 400, "Bad Request", "{\"ok\":false,\"error\":\"Missing provider or Client ID\"}");
            return;
        }
        touchActivity();
        if (callback != null) {
            callback.onCloudClientIdReceived(provider, clientId, clientSecret, label, clientType);
        }
        sendJson(out, 200, "OK", "{\"ok\":true}");
    }

    private static String buildCloudPrompt(String provider, int port) {
        String redirect = "http://127.0.0.1:" + port + "/oauth-callback/" + provider;
        if ("onedrive".equals(provider)) {
            return "Act as a patient, friendly tech helper. Assume I know NOTHING about technology, coding, APIs, or developer websites. Explain everything in plain, simple everyday English with zero jargon.\n\n"
                    + "Help me get a FREE Microsoft OneDrive Client ID so I can connect my OneDrive to my TV app (OmniVault TV).\n\n"
                    + "Exact technical settings I need (just tell me where to click and what to type):\n"
                    + "- Website: https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade (100% FREE, no credit card needed)\n"
                    + "- App name: OmniVault TV (do NOT include Microsoft or OneDrive in the name)\n"
                    + "- Supported account types: Accounts in any organizational directory and personal Microsoft accounts\n"
                    + "- Redirect URI platform: Mobile and desktop applications (or Single-page application)\n"
                    + "- Redirect URI (exact): " + redirect + "\n"
                    + "- Under Authentication: turn ON 'Allow public client flows' (Yes)\n"
                    + "- Under API permissions -> Microsoft Graph -> Delegated: add Files.Read and offline_access\n\n"
                    + "Rules:\n"
                    + "1. Give ONLY ONE tiny step at a time (1-2 sentences max).\n"
                    + "2. Tell me the exact button or menu text to tap/click.\n"
                    + "3. Wait for me to reply 'done' before giving the next step.\n"
                    + "4. At the end, show me how to copy my Application (client) ID.\n\n"
                    + "Start with Step 1 now.";
        }
        if ("dropbox".equals(provider)) {
            return "Act as a patient, friendly tech helper. Assume I know NOTHING about technology, coding, APIs, or developer websites. Explain everything in plain, simple everyday English with zero jargon.\n\n"
                    + "Help me get a FREE Dropbox App Key (Client ID) so I can connect my Dropbox to my TV app (OmniVault TV).\n\n"
                    + "Exact technical settings I need (just tell me where to click and what to type):\n"
                    + "- Website: https://www.dropbox.com/developers/apps (100% FREE, no credit card needed)\n"
                    + "- API: Scoped access -> Full Dropbox\n"
                    + "- Permissions tab: check files.metadata.read and files.content.read, then click Submit\n"
                    + "- Settings tab -> OAuth 2 -> Redirect URIs: add " + redirect + " and click Add\n\n"
                    + "Rules:\n"
                    + "1. Give ONLY ONE tiny step at a time (1-2 sentences max).\n"
                    + "2. Tell me the exact button or menu text to tap/click.\n"
                    + "3. Wait for me to reply 'done' before giving the next step.\n"
                    + "4. At the end, show me how to copy my App key (Client ID).\n\n"
                    + "Start with Step 1 now.";
        }
        return "Act as a patient, friendly tech helper. Assume I know NOTHING about technology, coding, APIs, or developer websites. Explain everything in plain, simple everyday English with zero jargon.\n\n"
                + "Help me get a FREE Google Drive OAuth Client ID and Client Secret so I can connect my Google Drive to my TV app (OmniVault TV).\n\n"
                + "Exact technical settings I need (just tell me where to click and what to type):\n"
                + "- Website: https://console.cloud.google.com/\n"
                + "- Enable: Google Drive API\n"
                + "- OAuth consent screen: External -> Testing mode (100% FREE, no credit card or billing) -> add my Gmail under Test users\n"
                + "- Credentials: Create OAuth client ID -> Application type: Desktop app (NO Redirect URI needed!)\n"
                + "- IMPORTANT: When Google shows the 'OAuth client created' popup, help me copy BOTH the Client ID AND the Client secret.\n\n"
                + "Rules:\n"
                + "1. Give ONLY ONE tiny step at a time (1-2 sentences max).\n"
                + "2. Tell me the exact button or menu text to tap/click.\n"
                + "3. Wait for me to reply 'done' before giving the next step.\n"
                + "4. At the end, make sure I copy BOTH my Client ID (ends with .apps.googleusercontent.com) and my Client secret (starts with GOCSPX-).\n\n"
                + "Start with Step 1 now.";
    }

    private static String buildCloudGuideHtml(String provider, int port) {
        String label = "onedrive".equals(provider) ? "OneDrive" : "dropbox".equals(provider) ? "Dropbox" : "Google Drive";
        String promptJson = JSONObject.quote(buildCloudPrompt(provider, port));
        String providerJson = JSONObject.quote(provider);
        return "<!doctype html><html lang='en'><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<title>OmniVault TV - " + label + " Sign-In Helper</title>"
                + "<style>"
                + "body{margin:0;background:#090A0D;color:#F4F6FA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:20px;line-height:1.5}"
                + ".wrap{max-width:480px;margin:0 auto}"
                + ".card{background:#12141B;border:1px solid #262A36;border-radius:18px;padding:20px;margin-bottom:16px}"
                + "h1{margin:0 0 6px;font-size:21px;color:#E5A952}h2{margin:0 0 10px;font-size:15px;color:#fff}"
                + "p.sub{margin:0 0 14px;font-size:13px;color:#A5ADBE}"
                + "ol{margin:0 0 16px;padding-left:20px;font-size:15px}ol li{margin:8px 0}"
                + ".btn{display:block;width:100%;border:0;border-radius:14px;padding:15px;font-size:16px;font-weight:700;cursor:pointer;text-align:center;text-decoration:none;box-sizing:border-box}"
                + ".primary{background:#E5A952;color:#0A0B0E}.ok{background:#22C55E;color:#06210F}"
                + ".row{display:flex;gap:10px;margin-top:10px}.ghost{background:#1E222E;color:#F4F6FA;border:1px solid #303647;font-size:14px;padding:11px}"
                + "input{width:100%;box-sizing:border-box;background:#090A0D;color:#fff;border:1px solid #303647;border-radius:12px;padding:12px;font-size:14px;margin:8px 0 10px;font-family:ui-monospace,monospace}"
                + ".msg{font-size:13px;color:#A5ADBE;margin-top:8px;min-height:18px}"
                + "details summary{font-size:13px;color:#A5ADBE;cursor:pointer;margin-top:12px}"
                + "pre{white-space:pre-wrap;font-size:12px;background:#090A0D;border:1px solid #262A36;border-radius:10px;padding:12px;color:#CBD5E1;max-height:220px;overflow:auto}"
                + "</style></head><body><div class='wrap'>"
                + "<div class='card'>"
                + "<h1>" + label + " Easy Sign-In</h1>"
                + "<p class='sub'>Free setup guided step-by-step by ChatGPT or Gemini &mdash; no tech skills needed.</p>"
                + "<ol>"
                + "<li>Tap <b>Copy Prompt for Sign In</b> below.</li>"
                + "<li>Open an AI chatbot like <b>ChatGPT</b> or <b>Gemini</b>.</li>"
                + "<li><b>Paste</b> the prompt and send it.</li>"
                + "<li><b>Follow its step-by-step instructions</b> until you get your " + ("gdrive".equals(provider) ? "Client ID &amp; Client Secret" : "Client ID") + ".</li>"
                + "</ol>"
                + "<button id='copyBtn' class='btn primary' type='button'>Copy Prompt for Sign In</button>"
                + "<div class='row'>"
                + "<a class='btn ghost' href='https://chatgpt.com/' target='_blank' rel='noopener'>Open ChatGPT</a>"
                + "<a class='btn ghost' href='https://gemini.google.com/' target='_blank' rel='noopener'>Open Gemini</a>"
                + "</div>"
                + "<details><summary>View prompt text</summary><pre id='promptPreview'></pre></details>"
                + "</div>"
                + "<div class='card'>"
                + "<h2>Step 5: Send Client ID to Your TV</h2>"
                + "<p class='sub'>Once ChatGPT or Gemini gives you your Client ID, paste it here to send straight to OmniVault TV:</p>"
                + "<input id='lbl' type='text' placeholder='Account name (optional, e.g. Personal)' autocomplete='off'>"
                + "<input id='cid' type='text' placeholder='Paste your " + label + " Client ID here' autocomplete='off' spellcheck='false'>"
                + ("gdrive".equals(provider)
                    ? "<select id='ctype' style='width:100%;box-sizing:border-box;background:#090A0D;color:#fff;border:1px solid #303647;border-radius:12px;padding:12px;font-size:14px;margin:8px 0 10px'><option value='desktop'>Desktop app (Recommended — no Redirect URI needed)</option><option value='web'>Web application (Custom Redirect URI)</option></select>"
                      + "<input id='csec' type='text' placeholder='Google Client Secret (required for Desktop app, starts with GOCSPX-)' autocomplete='off' spellcheck='false'>"
                    : "")
                + "<button id='sendBtn' class='btn primary' type='button'>Send Account to TV</button>"
                + "<div id='status' class='msg'></div>"
                + "</div></div>"
                + "<script>"
                + "var PROMPT=" + promptJson + ";"
                + "var PROVIDER=" + providerJson + ";"
                + "document.getElementById('promptPreview').textContent=PROMPT;"
                + "function copyText(t){"
                + " if(navigator.clipboard&&window.isSecureContext){return navigator.clipboard.writeText(t);}"
                + " return new Promise(function(res,rej){"
                + " var ta=document.createElement('textarea');ta.value=t;ta.style.position='fixed';ta.style.opacity='0';"
                + " document.body.appendChild(ta);ta.focus();ta.select();ta.setSelectionRange(0,t.length);"
                + " var ok=false;try{ok=document.execCommand('copy');}catch(e){}"
                + " document.body.removeChild(ta);ok?res():rej(new Error('copy failed'));"
                + " });"
                + "}"
                + "var copyBtn=document.getElementById('copyBtn');"
                + "copyBtn.onclick=function(){"
                + " copyText(PROMPT).then(function(){"
                + " copyBtn.textContent='Copied! Now open ChatGPT or Gemini';"
                + " copyBtn.className='btn ok';"
                + " setTimeout(function(){copyBtn.textContent='Copy Prompt for Sign In';copyBtn.className='btn primary';},3500);"
                + " }).catch(function(){alert('Tap View prompt text below and copy manually.');});"
                + "};"
                + "document.getElementById('sendBtn').onclick=function(){"
                + " var v=(document.getElementById('cid').value||'').trim();"
                + " var lbl=(document.getElementById('lbl').value||'').trim();"
                + " var secEl=document.getElementById('csec');"
                + " var sec=secEl?(secEl.value||'').trim():'';"
                + " var ctEl=document.getElementById('ctype');"
                + " var ct=ctEl?(ctEl.value||'desktop'):'';"
                + " var st=document.getElementById('status');"
                + " if(!v){st.textContent='Paste your Client ID first.';return;}"
                + " st.textContent='Sending to TV...';"
                + " fetch('/cloud-client-id',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider:PROVIDER,clientId:v,clientSecret:sec,label:lbl,clientType:ct})})"
                + " .then(function(r){return r.json();})"
                + " .then(function(d){"
                + " if(d&&d.ok){st.style.color='#4ADE80';st.textContent='Sent! Look at your TV screen and tap Sign In.';}"
                + " else{st.style.color='#F87171';st.textContent='TV rejected it: '+(d&&d.error||'error');}"
                + " }).catch(function(){st.style.color='#F87171';st.textContent='Could not reach TV. Make sure phone & TV are on the same Wi-Fi.';});"
                + "};"
                + "</script></body></html>";
    }
}
