package com.snapit.widget;

/**
 * Stand-in for the real {@code MainActivity} on the JVM harness.
 *
 * <p>{@link SnapWidgetProvider} references {@code MainActivity.class} when building
 * the widget's tap-to-open {@code PendingIntent}, so the symbol has to resolve for
 * the provider to compile. The real activity is not compiled here: it exists only
 * to register the Capacitor plugin and enqueue the WorkManager repaint, neither of
 * which this harness exercises, and compiling it would require faking
 * {@code android.os.Bundle}, Capacitor's {@code BridgeActivity#registerPlugin},
 * and the whole of {@code androidx.work}.
 *
 * <p>Only the class literal is ever used, so no behaviour is needed here.
 */
public class MainActivity {
}
