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
        emit("FTP server started at " + url);
        return url;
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
            String joined;
            if (raw.startsWith("/")) {
                joined = raw;
            } else {
                joined = cwd.endsWith("/") ? cwd + raw : cwd + "/" + raw;
            }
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

        private Socket acceptData() throws IOException {
            ServerSocket ps = this.pasvSocket;
            if (ps == null) return null;
            ps.setSoTimeout(30000);
            try {
                Socket data = ps.accept();
                data.setSoTimeout(60000);
                return data;
            } finally {
                closePasv();
            }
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
                    out.write(" MLSD\r\n");
                    out.write(" MLST type*;size*;modify*;perm*;\r\n");
                    out.write(" PASV\r\n");
                    out.write(" EPSV\r\n");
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
                case "ABOR":
                    closePasv();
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
                case "CWD": {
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
                    closePasv();
                    pasvSocket = new ServerSocket(0, 4, new InetSocketAddress("0.0.0.0", 0).getAddress());
                    int dp = pasvSocket.getLocalPort();
                    String ip = WebConnectServer.detectLocalIpAddress();
                    String[] octets = ip.split("\\.");
                    if (octets.length != 4) octets = new String[]{"127", "0", "0", "1"};
                    reply(227, "Entering Passive Mode (" + octets[0] + "," + octets[1] + "," + octets[2] + "," + octets[3] + "," + (dp / 256) + "," + (dp % 256) + ")");
                    return true;
                }
                case "EPSV": {
                    closePasv();
                    pasvSocket = new ServerSocket(0, 4, new InetSocketAddress("0.0.0.0", 0).getAddress());
                    int dp = pasvSocket.getLocalPort();
                    reply(229, "Entering Extended Passive Mode (|||" + dp + "|)");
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
                    } else reply(550, "Could not create directory");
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
                            reply(550, "Delete failed");
                        }
                    } else reply(550, "Delete failed");
                    return true;
                }
                case "RNFR": {
                    File f = resolveSafe(cwd, arg);
                    if (f != null && f.exists()) {
                        renameFrom = f;
                        reply(350, "Ready for destination name");
                    } else {
                        renameFrom = null;
                        reply(550, "File not found");
                    }
                    return true;
                }
                case "RNTO": {
                    File dst = resolveSafe(cwd, arg);
                    boolean ok = false;
                    if (renameFrom != null && dst != null) {
                        File parent = dst.getParentFile();
                        if (parent != null && !parent.exists()) parent.mkdirs();
                        // On Android, File.renameTo fails when overwriting an existing file
                        if (dst.exists() && dst.isFile() && !renameFrom.getAbsolutePath().equals(dst.getAbsolutePath())) {
                            dst.delete();
                        }
                        ok = renameFrom.renameTo(dst);
                    }
                    if (ok && dst != null) {
                        emit("FTP moved/renamed to " + dst.getName());
                        if (callback != null) callback.onFsChanged("rename", dst.getAbsolutePath());
                        renameFrom = null;
                        reply(250, "Renamed");
                    } else {
                        renameFrom = null;
                        reply(550, "Rename failed");
                    }
                    return true;
                }
                default:
                    reply(502, "Command not implemented");
                    return true;
            }
        }

        private void handleList(String cmd, String arg) throws IOException {
            String cleanArg = (arg.startsWith("-")) ? "" : arg;
            File target = resolveSafe(cwd, cleanArg);
            if (target == null || !target.exists()) {
                reply(550, "Directory not found");
                return;
            }
            reply(150, "Opening data connection");
            try (Socket data = acceptData()) {
                if (data == null) {
                    reply(425, "Use PASV first");
                    return;
                }
                BufferedWriter dw = new BufferedWriter(new OutputStreamWriter(data.getOutputStream(), StandardCharsets.UTF_8));
                File[] items = target.isDirectory() ? target.listFiles() : new File[]{target};
                SimpleDateFormat listFmt = new SimpleDateFormat("MMM dd HH:mm", Locale.US);
                SimpleDateFormat mlsdFmt = new SimpleDateFormat("yyyyMMddHHmmss", Locale.US);
                mlsdFmt.setTimeZone(TimeZone.getTimeZone("UTC"));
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
                            // Full read/write/delete/rename permissions so Windows Explorer & clients never flag read-only
                            String perm = f.isDirectory() ? "drwxrwxrwx" : "-rw-rw-rw-";
                            String size = String.format(Locale.US, "%12d", f.isDirectory() ? 0 : f.length());
                            String dt = listFmt.format(new Date(f.lastModified()));
                            dw.write(perm + " 1 owner group " + size + " " + dt + " " + f.getName() + "\r\n");
                        }
                    }
                }
                dw.flush();
                reply(226, "Transfer complete");
            } catch (IOException e) {
                reply(426, "Connection closed");
            }
        }

        private void handleRetr(String arg) throws IOException {
            File f = resolveSafe(cwd, arg);
            if (f == null || !f.isFile() || !f.canRead()) {
                reply(550, "File not found");
                return;
            }
            long skip = restOffset;
            restOffset = 0L;
            reply(150, "Opening binary mode data connection for " + f.getName());
            try (Socket data = acceptData()) {
                if (data == null) {
                    reply(425, "Use PASV first");
                    return;
                }
                try (BufferedInputStream fis = new BufferedInputStream(new FileInputStream(f), IO_BUFFER_SIZE)) {
                    if (skip > 0) {
                        long remaining = skip;
                        while (remaining > 0) {
                            long s = fis.skip(remaining);
                            if (s <= 0) break;
                            remaining -= s;
                        }
                    }
                    BufferedOutputStream dos = new BufferedOutputStream(data.getOutputStream(), IO_BUFFER_SIZE);
                    byte[] buf = new byte[IO_BUFFER_SIZE];
                    int n;
                    while ((n = fis.read(buf)) > 0) dos.write(buf, 0, n);
                    dos.flush();
                }
                reply(226, "Transfer complete");
            } catch (IOException e) {
                reply(426, "Transfer aborted");
            }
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
            try (Socket data = acceptData()) {
                if (data == null) {
                    reply(425, "Use PASV first");
                    return;
                }
                // Accept data socket BEFORE opening FileOutputStream so failed PASV never truncates an existing file
                try (BufferedOutputStream fos = new BufferedOutputStream(new FileOutputStream(f, append || resumeAt > 0), IO_BUFFER_SIZE)) {
                    BufferedInputStream dis = new BufferedInputStream(data.getInputStream(), IO_BUFFER_SIZE);
                    byte[] buf = new byte[IO_BUFFER_SIZE];
                    int n;
                    while ((n = dis.read(buf)) > 0) {
                        fos.write(buf, 0, n);
                        written += n;
                    }
                    fos.flush();
                }
                if (callback != null) {
                    callback.onFileUploaded(f.getName(), written, f.getAbsolutePath());
                    callback.onFsChanged("upload", f.getAbsolutePath());
                }
                emit("FTP received " + f.getName());
                reply(226, "Transfer complete");
            } catch (IOException e) {
                reply(426, "Transfer failed");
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
