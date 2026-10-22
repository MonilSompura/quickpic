package com.google.firebase.messaging;

import java.util.Collections;
import java.util.Map;

/** Compile-time stand-in for {@code com.google.firebase.messaging.RemoteMessage}. */
public class RemoteMessage {

    private final Map<String, String> data;

    public RemoteMessage() {
        this(Collections.<String, String>emptyMap());
    }

    public RemoteMessage(Map<String, String> data) {
        this.data = data;
    }

    public Map<String, String> getData() {
        return data;
    }
}
