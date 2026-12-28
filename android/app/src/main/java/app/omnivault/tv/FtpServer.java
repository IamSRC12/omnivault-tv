package app.omnivault.tv;

import android.os.Environment;
import android.util.Log;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.RandomAccessFile;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Pure-Java embedded passive FTP server for OmniVault TV (zero external deps, API 21–35).
 * Default port 2121, root /storage/emulated/0, 64 KB streaming I/O buffer, safe path jail.
 */
public class FtpServer {

    private static final String TAG = "OmniVaultFTP";
    private static final int DEFAULT_PORT = 2121;
    private static final int IO_BUFFER_SIZE = 64 * 1024;

    public interface Callback {
        void onFileUploaded(String filename, long size, String absolutePath);
        void onFtpEvent(String message);
        void onFsChanged(String action, String absolutePath);
    }

    private final Callback callback;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final AtomicInteger activeClients = new AtomicInteger(0);

    private ServerSocket serverSocket;
    private Thread acceptThread;
    private ExecutorService pool;

    private volatile int activePort = DEFAULT_PORT;
    private volatile String username = "tv";
    private volatile String password = "";
    private volatile boolean allowAnonymous = true;
    private volatile File rootDir;

    public FtpServer(Callback callback) {
        this.callback = callback;
        this.rootDir = resolveDefaultRoot();
    }

    private static File resolveDefaultRoot() {
        File ext = Environment.getExternalStorageDirectory();
        if (ext != null && ext.exists()) return ext;
        return new File("/storage/emulated/0");
    }

    public synchronized String start(int port, String user, String pass, boolean anonymous) {
        stop();
        int basePort = (port >= 1024 && port <= 65520) ? port : DEFAULT_PORT;
        this.username = (user != null && !user.trim().isEmpty()) ? user.trim() : "tv";
        this.password = pass != null ? pass : "";
        this.allowAnonymous = anonymous || this.password.isEmpty();
        try {
            this.rootDir = resolveDefaultRoot().getCanonicalFile();
        } catch (IOException e) {
            this.rootDir = resolveDefaultRoot();
        }

        ServerSocket ss = null;
        int resolved = basePort;
        for (int candidate = basePort; candidate < basePort + 10; candidate++) {
            try {
                ServerSocket attempt = new ServerSocket();
                attempt.setReuseAddress(true);
                attempt.bind(new InetSocketAddress("0.0.0.0", candidate));
                ss = attempt;
                resolved = candidate;
                break;
            } catch (IOException e) {
                Log.w(TAG, "FTP port " + candidate + " busy: " + e.getMessage());
            }
        }
        if (ss == null) {
            emit("Could not bind FTP port near " + basePort);
            return "";
        }

        this.activePort = resolved;
        this.serverSocket = ss;
        this.running.set(true);
        this.pool = Executors.newCachedThreadPool();
        this.acceptThread = new Thread(this::acceptLoop, "ov-ftp-accept");
        this.acceptThread.setDaemon(true);
        this.acceptThread.start();

        String ip = WebConnectServer.detectLocalIpAddress();
        String url = "ftp://" + ip + ":" + resolved;
        emit("FTP server started at " + url + (isWritable() ? " (read/write)" : " (READ-ONLY — grant All Files Access)"));
        return url;
    }

    public boolean isWritable() {
        return rootDir != null && rootDir.canWrite();
    }

    public synchronized void stop() {
        boolean was = running.getAndSet(false);
        if (serverSocket != null) {
            try { serverSocket.close(); } catch (IOException ignored) {}
            serverSocket = null;
        }
        if (pool != null) {
            pool.shutdownNow();
            pool = null;
        }
        if (acceptThread != null) {
            acceptThread.interrupt();
            acceptThread = null;
        }
        activeClients.set(0);
        if (was) emit("FTP server stopped");
    }

    public boolean isRunning() {
        return running.get();
    }

    public int getPort() {
        return activePort;
    }

    public int getActiveClients() {
        return activeClients.get();
    }

    public String getUsername() {
        return username;
    }

    public boolean isAnonymousAllowed() {
        return allowAnonymous;
    }

    private void emit(String msg) {
        Log.i(TAG, msg);
        if (callback != null) callback.onFtpEvent(msg);
    }

    private void acceptLoop() {
        while (running.get()) {
            try {
                ServerSocket ss = this.serverSocket;
                if (ss == null || ss.isClosed()) break;
                Socket client = ss.accept();
                client.setSoTimeout(120000);
                ExecutorService p = this.pool;
                if (p != null && !p.isShutdown()) {
                    p.execute(new Session(client));
                } else {
                    client.close();
                }
            } catch (IOException e) {
                if (running.get()) Log.w(TAG, "Accept error: " + e.getMessage());
            }
        }
    }

    private File resolveSafe(String cwd, String arg) {
        try {
            String raw = (arg == null || arg.isEmpty()) ? cwd : arg.trim();
            if (raw.length() >= 2 && raw.startsWith("\"") && raw.endsWith("\"")) {
                raw = raw.substring(1, raw.length() - 1);
            }
            raw = raw.replace('\\', '/').replaceAll("/+", "/");
            String joined;
            if (raw.startsWith("/")) {
                joined = raw;
            } else {
                joined = cwd.endsWith("/") ? cwd + raw : cwd + "/" + raw;
            }
            joined = joined.replaceAll("/+", "/");
            File rootCanon = rootDir.getCanonicalFile();
            File target = new File(rootCanon, joined).getCanonicalFile();
            String rootPath = rootCanon.getPath();
            String targetPath = target.getPath();
            if (targetPath.equals(rootPath) || targetPath.startsWith(rootPath + File.separator)) {
                return target;
            }
        } catch (IOException ignored) {
        }
        return null;
    }

    private String toVirtualPath(File f) {
        try {
            String rootPath = rootDir.getCanonicalPath();
            String fp = f.getCanonicalPath();
            if (fp.equals(rootPath)) return "/";
            if (fp.startsWith(rootPath + File.separator)) {
                return "/" + fp.substring(rootPath.length() + 1).replace(File.separatorChar, '/');
            }
        } catch (IOException ignored) {
        }
        return "/";
    }

    private final class Session implements Runnable {
        private final Socket ctrl;
        private BufferedWriter out;
        private ServerSocket pasvSocket;
        private InetSocketAddress activeTarget = null;
        private String cwd = "/";
        private String pendingUser = "";
        private boolean authed = false;
        private File renameFrom = null;
        private long restOffset = 0L;

        Session(Socket ctrl) {
            this.ctrl = ctrl;
        }

        @Override
        public void run() {
            activeClients.incrementAndGet();
            try (Socket s = ctrl;
                 BufferedReader in = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8))) {
                out = new BufferedWriter(new OutputStreamWriter(s.getOutputStream(), StandardCharsets.UTF_8));
                reply(220, "OmniVault TV FTP Server Ready");
                String line;
                while (running.get() && (line = in.readLine()) != null) {
                    int sp = line.indexOf(' ');
                    String cmd = (sp < 0 ? line : line.substring(0, sp)).trim().toUpperCase(Locale.US);
                    String arg = sp < 0 ? "" : line.substring(sp + 1).trim();
                    if (!handle(cmd, arg)) break;
                }
            } catch (Exception e) {
                Log.w(TAG, "FTP session closed: " + e.getMessage());
            } finally {
                closePasv();
                activeClients.decrementAndGet();
            }
        }

        private void reply(int code, String msg) throws IOException {
            out.write(code + " " + msg + "\r\n");
            out.flush();
        }

        private void closePasv() {
            if (pasvSocket != null) {
                try { pasvSocket.close(); } catch (IOException ignored) {}
                pasvSocket = null;
            }
        }

        private void closeDataEndpoints() {
            closePasv();
            activeTarget = null;
        }

        private Socket openDataSocket() throws IOException {
            ServerSocket ps = this.pasvSocket;
            if (ps != null) {
                ps.setSoTimeout(30000);
                try {
                    Socket data = ps.accept();
                    data.setSoTimeout(60000);
                    return data;
                } finally {
                    closePasv();
                }
            }
            InetSocketAddress target = this.activeTarget;
            if (target != null) {
                this.activeTarget = null;
                Socket data = new Socket();
                data.connect(target, 15000);
                data.setSoTimeout(60000);
                return data;
            }
            return null;
        }

        private String detectPasvIp() {
            try {
                InetAddress local = ctrl.getLocalAddress();
                if (local != null && !local.isLoopbackAddress() && !local.isAnyLocalAddress()) {
                    String host = local.getHostAddress();
                    if (host != null && host.matches("^\\d{1,3}(\\.\\d{1,3}){3}$")) {
                        return host;
                    }
                }
            } catch (Exception ignored) {
            }
            return WebConnectServer.detectLocalIpAddress();
        }

        private boolean handle(String cmd, String arg) throws IOException {
            switch (cmd) {
                case "USER":
                    pendingUser = arg;
                    if (allowAnonymous && ("anonymous".equalsIgnoreCase(arg) || "ftp".equalsIgnoreCase(arg))) {
                        authed = true;
                        reply(230, "Anonymous login ok");
                    } else if (password.isEmpty() && (arg.equals(username) || arg.isEmpty())) {
                        authed = true;
                        reply(230, "Login successful");
                    } else {
                        authed = false;
                        reply(331, "Password required");
                    }
                    return true;
                case "PASS":
                    if (authed) {
                        reply(230, "Login successful");
                    } else if (pendingUser.equals(username) && arg.equals(password)) {
                        authed = true;
                        emit("FTP client connected (" + username + ")");
                        reply(230, "Login successful");
                    } else if (allowAnonymous && ("anonymous".equalsIgnoreCase(pendingUser) || "ftp".equalsIgnoreCase(pendingUser))) {
                        authed = true;
                        reply(230, "Login successful");
                    } else {
                        reply(530, "Login incorrect");
                    }
                    return true;
                case "SYST":
                    reply(215, "UNIX Type: L8");
                    return true;
                case "FEAT":
                    out.write("211-Features:\r\n");
                    out.write(" UTF8\r\n");
                    out.write(" SIZE\r\n");
                    out.write(" MDTM\r\n");
                    out.write(" MFMT\r\n");
                    out.write(" MLSD\r\n");
                    out.write(" MLST type*;size*;modify*;perm*;\r\n");
                    out.write(" PASV\r\n");
                    out.write(" EPSV\r\n");
                    out.write(" PORT\r\n");
                    out.write(" EPRT\r\n");
                    out.write(" REST STREAM\r\n");
                    out.write("211 End\r\n");
                    out.flush();
                    return true;
                case "OPTS":
                    reply(200, arg.toUpperCase(Locale.US).startsWith("UTF8") ? "UTF8 set to on" : "OK");
                    return true;
                case "TYPE":
                case "MODE":
                case "STRU":
                case "NOOP":
                case "ALLO":
                    reply(200, "OK");
                    return true;
                case "SITE":
                    if (arg.toUpperCase(Locale.US).startsWith("CHMOD")) {
                        reply(200, "CHMOD OK");
                    } else {
                        reply(200, "OK");
                    }
                    return true;
                case "STAT":
                    if (arg.isEmpty()) {
                        reply(211, "OmniVault FTP Server ready — " + activeClients.get() + " connected");
                    } else {
                        File sf = resolveSafe(cwd, arg);
                        if (sf != null && sf.exists()) {
                            reply(211, (sf.isDirectory() ? "DIR " : "FILE ") + sf.getName() + " (" + sf.length() + " B)");
                        } else {
                            reply(550, "Not found");
                        }
                    }
                    return true;
                case "ABOR":
                    closeDataEndpoints();
                    reply(226, "Abort successful");
                    return true;
                case "QUIT":
                    reply(221, "Goodbye");
                    return false;
            }

            if (!authed) {
                reply(530, "Please login with USER and PASS");
                return true;
            }

            switch (cmd) {
                case "PWD":
                case "XPWD":
                    reply(257, "\"" + cwd + "\" is current directory");
                    return true;
                case "CWD":
                case "XCWD": {
                    File dir = resolveSafe(cwd, arg.isEmpty() ? "/" : arg);
                    if (dir != null && dir.isDirectory()) {
                        cwd = toVirtualPath(dir);
                        reply(250, "Directory changed to " + cwd);
                    } else {
                        reply(550, "Directory not found");
                    }
                    return true;
                }
                case "CDUP":
                case "XCUP": {
                    File cur = resolveSafe(cwd, "");
                    File parent = cur != null ? cur.getParentFile() : null;
                    if (parent != null) {
                        File checked = resolveSafe("/", toVirtualPath(parent));
                        if (checked != null && checked.isDirectory()) {
                            cwd = toVirtualPath(checked);
                        } else {
                            cwd = "/";
                        }
                    } else {
                        cwd = "/";
                    }
                    reply(250, "Directory changed to " + cwd);
                    return true;
                }
                case "PASV": {
                    closeDataEndpoints();
                    pasvSocket = new ServerSocket(0, 4, new InetSocketAddress("0.0.0.0", 0).getAddress());
                    int dp = pasvSocket.getLocalPort();
                    String ip = detectPasvIp();
                    String[] octets = ip.split("\\.");
                    if (octets.length != 4) octets = new String[]{"127", "0", "0", "1"};
                    reply(227, "Entering Passive Mode (" + octets[0] + "," + octets[1] + "," + octets[2] + "," + octets[3] + "," + (dp / 256) + "," + (dp % 256) + ")");
                    return true;
                }
                case "EPSV": {
                    closeDataEndpoints();
                    pasvSocket = new ServerSocket(0, 4, new InetSocketAddress("0.0.0.0", 0).getAddress());
                    int dp = pasvSocket.getLocalPort();
                    reply(229, "Entering Extended Passive Mode (|||" + dp + "|)");
                    return true;
                }
                case "PORT": {
                    closePasv();
                    try {
                        String[] p = arg.split(",");
                        if (p.length != 6) throw new IllegalArgumentException("Expected 6 numbers");
                        String ip = p[0].trim() + "." + p[1].trim() + "." + p[2].trim() + "." + p[3].trim();
                        int port = (Integer.parseInt(p[4].trim()) << 8) + Integer.parseInt(p[5].trim());
                        activeTarget = new InetSocketAddress(ip, port);
                        reply(200, "PORT command successful");
                    } catch (Exception e) {
                        activeTarget = null;
                        reply(501, "Invalid PORT arguments");
                    }
                    return true;
                }
                case "EPRT": {
                    closePasv();
                    try {
                        if (arg.length() < 4) throw new IllegalArgumentException("Too short");
                        String delim = arg.substring(0, 1);
                        String[] parts = arg.substring(1).split(java.util.regex.Pattern.quote(delim));
                        if (parts.length < 3 || !"1".equals(parts[0])) throw new IllegalArgumentException("Only IPv4 supported");
                        String ip = parts[1].trim();
                        int port = Integer.parseInt(parts[2].trim());
                        activeTarget = new InetSocketAddress(ip, port);
                        reply(200, "EPRT command successful");
                    } catch (Exception e) {
                        activeTarget = null;
                        reply(501, "Invalid EPRT arguments");
                    }
                    return true;
                }
                case "MFMT": {
                    int spIdx = arg.indexOf(' ');
                    if (spIdx > 0) {
                        String tsStr = arg.substring(0, spIdx).trim();
                        String pathStr = arg.substring(spIdx + 1).trim();
                        File mf = resolveSafe(cwd, pathStr);
                        if (mf != null && mf.exists()) {
                            try {
                                SimpleDateFormat fmt = new SimpleDateFormat("yyyyMMddHHmmss", Locale.US);
                                fmt.setTimeZone(TimeZone.getTimeZone("UTC"));
                                Date d = fmt.parse(tsStr);
                                if (d != null) mf.setLastModified(d.getTime());
                                reply(213, "Modify=" + tsStr + "; " + toVirtualPath(mf));
                            } catch (Exception e) {
                                reply(501, "Invalid timestamp");
                            }
                        } else {
                            reply(550, "File not found");
                        }
                    } else {
                        reply(501, "Syntax error in MFMT");
                    }
                    return true;
                }
                case "REST": {
                    try {
                        restOffset = Math.max(0L, Long.parseLong(arg.trim()));
                        reply(350, "Restarting at " + restOffset);
                    } catch (NumberFormatException e) {
                        restOffset = 0L;
                        reply(501, "Invalid restart position");
                    }
                    return true;
                }
                case "MLST": {
                    File f = resolveSafe(cwd, arg);
                    if (f == null || !f.exists()) {
                        reply(550, "File not found");
                        return true;
                    }
                    SimpleDateFormat mlsdFmt = new SimpleDateFormat("yyyyMMddHHmmss", Locale.US);
                    mlsdFmt.setTimeZone(TimeZone.getTimeZone("UTC"));
                    String permFact = f.isDirectory() ? "elradfmw" : "adfrw";
                    String entry = " type=" + (f.isDirectory() ? "dir" : "file")
                            + ";size=" + (f.isDirectory() ? 0 : f.length())
                            + ";modify=" + mlsdFmt.format(new Date(f.lastModified()))
                            + ";perm=" + permFact
                            + "; " + toVirtualPath(f);
                    out.write("250-Listing\r\n");
                    out.write(entry + "\r\n");
                    out.write("250 End\r\n");
                    out.flush();
                    return true;
                }
                case "LIST":
                case "NLST":
                case "MLSD":
                    handleList(cmd, arg);
                    return true;
                case "SIZE": {
                    File f = resolveSafe(cwd, arg);
                    if (f != null && f.isFile()) reply(213, String.valueOf(f.length()));
                    else reply(550, "File not found");
                    return true;
                }
                case "MDTM": {
                    File f = resolveSafe(cwd, arg);
                    if (f != null && f.exists()) {
                        SimpleDateFormat fmt = new SimpleDateFormat("yyyyMMddHHmmss", Locale.US);
                        fmt.setTimeZone(TimeZone.getTimeZone("UTC"));
                        reply(213, fmt.format(new Date(f.lastModified())));
                    } else {
                        reply(550, "File not found");
                    }
                    return true;
                }
                case "RETR":
                    handleRetr(arg);
                    return true;
                case "STOR":
                case "APPE":
                    handleStor(arg, "APPE".equals(cmd));
                    return true;
                case "MKD":
                case "XMKD": {
                    File f = resolveSafe(cwd, arg);
                    if (f != null && (f.exists() || f.mkdirs())) {
                        emit("FTP mkdir " + f.getName());
                        if (callback != null) callback.onFsChanged("mkdir", f.getAbsolutePath());
                        reply(257, "\"" + toVirtualPath(f) + "\" created");
                    } else {
                        String reason = f == null ? "invalid path" : "mkdir denied (grant All Files Access)";
                        emit("FTP MKD failed: " + arg + " — " + reason);
                        reply(550, "Could not create directory: " + reason);
                    }
                    return true;
                }
                case "RMD":
                case "XRMD":
                case "DELE": {
                    File f = resolveSafe(cwd, arg);
                    if (f != null && f.exists()) {
                        String path = f.getAbsolutePath();
                        String name = f.getName();
                        if (deleteRecursive(f)) {
                            emit("FTP deleted " + name);
                            if (callback != null) callback.onFsChanged("delete", path);
                            reply(250, "Deleted");
                        } else {
                            String reason = "canWrite=" + f.canWrite() + " (grant All Files Access)";
                            emit("FTP delete failed: " + name + " — " + reason);
                            reply(550, "Delete failed: " + reason);
                        }
                    } else {
                        emit("FTP delete failed: " + arg + " — not found");
                        reply(550, "Delete failed: not found");
                    }
                    return true;
                }
                case "RNFR": {
                    File f = resolveSafe(cwd, arg);
                    if (f != null && f.exists()) {
                        renameFrom = f;
                        reply(350, "Ready for destination name");
                    } else {
                        renameFrom = null;
                        emit("FTP RNFR not found: " + arg);
                        reply(550, "File not found");
                    }
                    return true;
                }
                case "RNTO": {
                    File dst = resolveSafe(cwd, arg);
                    File src = renameFrom;
                    renameFrom = null;
                    if (src == null || dst == null) {
                        String reason = src == null ? "missing RNFR source" : "invalid destination path";
                        emit("FTP rename failed — " + reason);
                        reply(550, "Rename failed: " + reason);
                        return true;
                    }
                    boolean ok = false;
                    String failReason = "";
                    try {
                        File parent = dst.getParentFile();
                        if (parent != null && !parent.exists()) parent.mkdirs();

                        String srcPath = src.getCanonicalPath();
                        String dstPath = dst.getCanonicalPath();
                        boolean caseOnly = srcPath.equalsIgnoreCase(dstPath) && !srcPath.equals(dstPath);

                        if (caseOnly) {
                            // Two-step temp rename for case-only changes on case-insensitive Android storage
                            File tmp = new File(parent, ".ov_tmp_" + System.currentTimeMillis() + "_" + dst.getName());
                            if (src.renameTo(tmp)) {
                                ok = tmp.renameTo(dst);
                                if (!ok) tmp.renameTo(src);
                            }
                        } else {
                            if (dst.exists() && dst.isFile() && !srcPath.equals(dstPath)) {
                                dst.delete();
                            }
                            ok = src.renameTo(dst);
                            if (!ok) {
                                // Real recursive copy + delete fallback (supports files AND folders across mounts)
                                if (copyRecursive(src, dst)) {
                                    ok = deleteRecursive(src);
                                    if (!ok) failReason = "copied but could not remove source";
                                } else {
                                    failReason = "src.canWrite=" + src.canWrite() + ", dst.exists=" + dst.exists();
                                }
                            }
                        }
                    } catch (Exception e) {
                        failReason = e.getMessage() != null ? e.getMessage() : e.toString();
                    }

                    if (ok) {
                        emit("FTP moved/renamed " + src.getName() + " → " + dst.getName());
                        if (callback != null) callback.onFsChanged("rename", dst.getAbsolutePath());
                        reply(250, "Renamed");
                    } else {
                        String reason = failReason.isEmpty() ? "rename denied (grant All Files Access)" : failReason;
                        emit("FTP rename failed: " + src.getName() + " → " + dst.getName() + " — " + reason);
                        reply(550, "Rename failed: " + reason);
                    }
                    return true;
                }
                default:
                    reply(502, "Command not implemented");
                    return true;
            }
        }

        private void handleList(String cmd, String arg) throws IOException {
            // Strip only leading option flags (e.g. -a, -l, -la) while preserving any trailing path argument
            String cleanArg = arg.trim();
            while (cleanArg.startsWith("-")) {
                int sp = cleanArg.indexOf(' ');
                if (sp < 0) {
                    cleanArg = "";
                    break;
                }
                cleanArg = cleanArg.substring(sp + 1).trim();
            }
            File target = resolveSafe(cwd, cleanArg);
            if (target == null || !target.exists()) {
                reply(550, "Directory not found");
                return;
            }
            reply(150, "Opening data connection");
            boolean ok = false;
            try (Socket data = openDataSocket()) {
                if (data == null) {
                    reply(425, "Use PASV or PORT first");
                    return;
                }
                try (BufferedWriter dw = new BufferedWriter(new OutputStreamWriter(data.getOutputStream(), StandardCharsets.UTF_8))) {
                    File[] items = target.isDirectory() ? target.listFiles() : new File[]{target};
                    SimpleDateFormat recentFmt = new SimpleDateFormat("MMM dd HH:mm", Locale.US);
                    SimpleDateFormat oldFmt = new SimpleDateFormat("MMM dd  yyyy", Locale.US);
                    SimpleDateFormat mlsdFmt = new SimpleDateFormat("yyyyMMddHHmmss", Locale.US);
                    mlsdFmt.setTimeZone(TimeZone.getTimeZone("UTC"));
                    long sixMonthsMs = 15552000000L;
                    long nowMs = System.currentTimeMillis();
                    if (items != null) {
                        for (File f : items) {
                            if ("NLST".equals(cmd)) {
                                dw.write(f.getName() + "\r\n");
                            } else if ("MLSD".equals(cmd)) {
                                String permFact = f.isDirectory() ? "elradfmw" : "adfrw";
                                dw.write("type=" + (f.isDirectory() ? "dir" : "file")
                                        + ";size=" + (f.isDirectory() ? 0 : f.length())
                                        + ";modify=" + mlsdFmt.format(new Date(f.lastModified()))
                                        + ";perm=" + permFact
                                        + "; " + f.getName() + "\r\n");
                            } else {
                                // Full read/write/delete/rename permissions + UNIX standard <6mo vs >=6mo date format
                                String perm = f.isDirectory() ? "drwxrwxrwx" : "-rw-rw-rw-";
                                String size = String.format(Locale.US, "%12d", f.isDirectory() ? 0 : f.length());
                                long mod = f.lastModified();
                                String dt = Math.abs(nowMs - mod) < sixMonthsMs
                                        ? recentFmt.format(new Date(mod))
                                        : oldFmt.format(new Date(mod));
                                dw.write(perm + " 1 owner group " + size + " " + dt + " " + f.getName() + "\r\n");
                            }
                        }
                    }
                    dw.flush();
                }
                ok = true;
            } catch (IOException e) {
                reply(426, "Connection closed");
                return;
            }
            // Send 226 strictly AFTER data socket is closed cleanly
            if (ok) reply(226, "Transfer complete");
        }

        private void handleRetr(String arg) throws IOException {
            File f = resolveSafe(cwd, arg);
            if (f == null || !f.isFile() || !f.canRead()) {
                restOffset = 0L;
                reply(550, "File not found");
                return;
            }
            long skip = restOffset;
            restOffset = 0L;
            reply(150, "Opening binary mode data connection for " + f.getName());
            boolean ok = false;
            try (Socket data = openDataSocket()) {
                if (data == null) {
                    reply(425, "Use PASV or PORT first");
                    return;
                }
                try (BufferedInputStream fis = new BufferedInputStream(new FileInputStream(f), IO_BUFFER_SIZE);
                     BufferedOutputStream dos = new BufferedOutputStream(data.getOutputStream(), IO_BUFFER_SIZE)) {
                    if (skip > 0) {
                        long remaining = skip;
                        while (remaining > 0) {
                            long s = fis.skip(remaining);
                            if (s <= 0) break;
                            remaining -= s;
                        }
                    }
                    byte[] buf = new byte[IO_BUFFER_SIZE];
                    int n;
                    while ((n = fis.read(buf)) > 0) dos.write(buf, 0, n);
                    dos.flush();
                }
                ok = true;
            } catch (IOException e) {
                reply(426, "Transfer aborted");
                return;
            }
            if (ok) reply(226, "Transfer complete");
        }

        private void handleStor(String arg, boolean append) throws IOException {
            File f = resolveSafe(cwd, arg);
            if (f == null || (f.exists() && f.isDirectory())) {
                restOffset = 0L;
                reply(550, "Invalid destination");
                return;
            }
            long resumeAt = restOffset;
            restOffset = 0L;
            File p = f.getParentFile();
            if (p != null && !p.exists()) p.mkdirs();
            reply(150, "Ok to send data");
            long written = 0L;
            boolean ok = false;
            try (Socket data = openDataSocket()) {
                if (data == null) {
                    reply(425, "Use PASV or PORT first");
                    return;
                }
                // Accept data socket BEFORE opening file so failed PASV/PORT never truncates an existing file
                try (BufferedInputStream dis = new BufferedInputStream(data.getInputStream(), IO_BUFFER_SIZE)) {
                    byte[] buf = new byte[IO_BUFFER_SIZE];
                    if (resumeAt > 0 && !append) {
                        try (RandomAccessFile raf = new RandomAccessFile(f, "rw")) {
                            raf.seek(resumeAt);
                            int n;
                            while ((n = dis.read(buf)) > 0) {
                                raf.write(buf, 0, n);
                                written += n;
                            }
                        }
                    } else {
                        try (BufferedOutputStream fos = new BufferedOutputStream(new FileOutputStream(f, append), IO_BUFFER_SIZE)) {
                            int n;
                            while ((n = dis.read(buf)) > 0) {
                                fos.write(buf, 0, n);
                                written += n;
                            }
                            fos.flush();
                        }
                    }
                }
                ok = true;
            } catch (IOException e) {
                emit("FTP write failed: " + f.getName() + " — " + e.getMessage() + " (grant All Files Access if denied)");
                reply(426, "Transfer failed: " + e.getMessage());
                return;
            }
            // Send 226 strictly AFTER file & data socket are closed cleanly
            if (ok) {
                if (callback != null) {
                    callback.onFileUploaded(f.getName(), written, f.getAbsolutePath());
                    callback.onFsChanged("upload", f.getAbsolutePath());
                }
                emit("FTP received " + f.getName() + " (" + written + " B)");
                reply(226, "Transfer complete");
            }
        }

        private boolean copyRecursive(File src, File dst) {
            try {
                if (src.isDirectory()) {
                    if (!dst.exists() && !dst.mkdirs()) return false;
                    File[] kids = src.listFiles();
                    if (kids != null) {
                        for (File k : kids) {
                            if (!copyRecursive(k, new File(dst, k.getName()))) return false;
                        }
                    }
                    return true;
                }
                File parent = dst.getParentFile();
                if (parent != null && !parent.exists()) parent.mkdirs();
                try (BufferedInputStream in = new BufferedInputStream(new FileInputStream(src), IO_BUFFER_SIZE);
                     BufferedOutputStream out = new BufferedOutputStream(new FileOutputStream(dst), IO_BUFFER_SIZE)) {
                    byte[] buf = new byte[IO_BUFFER_SIZE];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    out.flush();
                }
                dst.setLastModified(src.lastModified());
                return true;
            } catch (IOException e) {
                emit("FTP copy fallback failed: " + e.getMessage());
                return false;
            }
        }

        private boolean deleteRecursive(File f) {
            if (f.isDirectory()) {
                File[] kids = f.listFiles();
                if (kids != null) {
                    for (File k : kids) deleteRecursive(k);
                }
            }
            return f.delete();
        }
    }
}
