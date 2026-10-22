package com.snapit.widget;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import org.junit.Test;

/**
 * Property 10: A different snap alerts again.
 *
 * <p>Every new-snap notification is posted under one fixed id so a newer snap replaces
 * the previous alert. The alert decision must depend on the snap: a different snapId
 * (or the first snap ever notified) must alert again, so {@code onlyAlertOnce} is false.
 *
 * <p>The decision is looked up by reflection so this file compiles whether or not the
 * method exists, and works whether it is package-private or public.
 *
 * Validates: Requirements 2.15
 */
public class SnapNotifierTest {

    private static Method onlyAlertOnce() {
        try {
            Method method = SnapNotifier.class.getDeclaredMethod(
                    "onlyAlertOnce", String.class, String.class);
            if (!Modifier.isStatic(method.getModifiers()) || method.getReturnType() != boolean.class) {
                fail("SnapNotifier.onlyAlertOnce(String, String) must be static and return boolean");
            }
            method.setAccessible(true);
            return method;
        } catch (NoSuchMethodException e) {
            fail("SnapNotifier has no static boolean onlyAlertOnce(String, String); "
                    + "notifyNewSnap always posts with setOnlyAlertOnce(true) under id 1001, "
                    + "so a different snap updates the notification silently");
            return null;
        }
    }

    private static boolean invoke(String last, String snapId) throws Exception {
        return (Boolean) onlyAlertOnce().invoke(null, last, snapId);
    }

    @Test
    public void differentSnapAlertsAgain() throws Exception {
        assertFalse("onlyAlertOnce(\"s1\", \"s2\") must be false", invoke("s1", "s2"));
    }

    @Test
    public void firstSnapAlerts() throws Exception {
        assertFalse("onlyAlertOnce(null, \"s1\") must be false", invoke(null, "s1"));
    }

    @Test
    public void sameSnapUpdatesSilently() throws Exception {
        assertTrue("onlyAlertOnce(\"s1\", \"s1\") must be true", invoke("s1", "s1"));
    }
}
