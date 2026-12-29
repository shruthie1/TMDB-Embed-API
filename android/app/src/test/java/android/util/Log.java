package android.util;

import java.util.function.Consumer;

/**
 * JVM test stand-in for android.util.Log: the same no-op as the android.jar stub under
 * unitTests.isReturnDefaultValues, plus an optional [sink] a test sets to read the lines
 * (AppRiskTest: a secret never reaches a log line). Test classes load before android.jar.
 */
public final class Log {
    public static final int VERBOSE = 2, DEBUG = 3, INFO = 4, WARN = 5, ERROR = 6, ASSERT = 7;
    public static volatile Consumer<String> sink = null;
    private Log() {}
    private static int put(String tag, String msg, Throwable t) {
        Consumer<String> s = sink;
        if (s != null) s.accept(tag + " " + msg + (t == null ? "" : " " + t));
        return 0;
    }
    public static int v(String tag, String msg) { return put(tag, msg, null); }
    public static int v(String tag, String msg, Throwable t) { return put(tag, msg, t); }
    public static int d(String tag, String msg) { return put(tag, msg, null); }
    public static int d(String tag, String msg, Throwable t) { return put(tag, msg, t); }
    public static int i(String tag, String msg) { return put(tag, msg, null); }
    public static int i(String tag, String msg, Throwable t) { return put(tag, msg, t); }
    public static int w(String tag, String msg) { return put(tag, msg, null); }
    public static int w(String tag, String msg, Throwable t) { return put(tag, msg, t); }
    public static int w(String tag, Throwable t) { return put(tag, "", t); }
    public static int e(String tag, String msg) { return put(tag, msg, null); }
    public static int e(String tag, String msg, Throwable t) { return put(tag, msg, t); }
    public static int wtf(String tag, String msg) { return put(tag, msg, null); }
    public static int wtf(String tag, String msg, Throwable t) { return put(tag, msg, t); }
    public static int wtf(String tag, Throwable t) { return put(tag, "", t); }
    public static boolean isLoggable(String tag, int level) { return false; }
    public static String getStackTraceString(Throwable t) { return ""; }
    public static int println(int priority, String tag, String msg) { return put(tag, msg, null); }
}
