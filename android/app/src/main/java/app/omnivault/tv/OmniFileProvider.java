package app.omnivault.tv;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;

import java.io.File;
import java.io.FileNotFoundException;
import java.util.Locale;

/**
 * Lightweight zero-dependency ContentProvider (no AndroidX needed) so OmniVault can hand off
 * local APKs and files via content://app.omnivault.tv.files/... without FileUriExposedException.
 */
public class OmniFileProvider extends ContentProvider {

    public static final String AUTHORITY = "app.omnivault.tv.files";

    public static Uri uriForFile(File file) {
        return new Uri.Builder()
                .scheme("content")
                .authority(AUTHORITY)
                .path("/root" + file.getAbsolutePath())
                .build();
    }

    private File resolveFile(Uri uri) throws FileNotFoundException {
        if (uri == null) throw new FileNotFoundException("Null URI");
        String path = uri.getPath();
        if (path == null || !path.startsWith("/root/")) {
            throw new FileNotFoundException("Invalid URI path: " + path);
        }
        String abs = path.substring("/root".length());
        File file = new File(abs);
        try {
            String canon = file.getCanonicalPath();
            String extRoot = Environment.getExternalStorageDirectory().getCanonicalPath();
            String appFiles = getContext() != null ? getContext().getFilesDir().getCanonicalPath() : "";
            String appCache = getContext() != null ? getContext().getCacheDir().getCanonicalPath() : "";
            String appExt = (getContext() != null && getContext().getExternalFilesDir(null) != null)
                    ? getContext().getExternalFilesDir(null).getCanonicalPath() : "";
            boolean allowed = canon.startsWith(extRoot)
                    || (!appFiles.isEmpty() && canon.startsWith(appFiles))
                    || (!appCache.isEmpty() && canon.startsWith(appCache))
                    || (!appExt.isEmpty() && canon.startsWith(appExt))
                    || canon.startsWith("/storage/");
            if (!allowed) {
                throw new FileNotFoundException("Path outside allowed roots");
            }
            return new File(canon);
        } catch (Exception e) {
            throw new FileNotFoundException(e.getMessage());
        }
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File file = resolveFile(uri);
        int flags = "rw".equals(mode)
                ? ParcelFileDescriptor.MODE_READ_WRITE
                : ParcelFileDescriptor.MODE_READ_ONLY;
        return ParcelFileDescriptor.open(file, flags);
    }

    @Override
    public String getType(Uri uri) {
        String p = uri.getLastPathSegment();
        if (p == null) return "application/octet-stream";
        String lower = p.toLowerCase(Locale.US);
        if (lower.endsWith(".apk")) return "application/vnd.android.package-archive";
        int dot = lower.lastIndexOf('.');
        if (dot >= 0) {
            String ext = lower.substring(dot + 1);
            String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
            if (mime != null) return mime;
        }
        return "application/octet-stream";
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        try {
            File file = resolveFile(uri);
            String[] cols = projection != null ? projection : new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
            MatrixCursor cursor = new MatrixCursor(cols, 1);
            Object[] row = new Object[cols.length];
            for (int i = 0; i < cols.length; i++) {
                if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) row[i] = file.getName();
                else if (OpenableColumns.SIZE.equals(cols[i])) row[i] = file.length();
            }
            cursor.addRow(row);
            return cursor;
        } catch (FileNotFoundException e) {
            return null;
        }
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException("Read-only provider");
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("Read-only provider");
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("Read-only provider");
    }
}
