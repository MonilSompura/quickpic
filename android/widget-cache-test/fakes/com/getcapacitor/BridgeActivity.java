package com.getcapacitor;

/**
 * Compile-time stand-in for Capacitor's {@code BridgeActivity}, so the real
 * {@code MainActivity} (referenced by the widget provider's launch intent) can
 * be compiled without the Capacitor artifact.
 */
public class BridgeActivity extends android.content.Context {
}
