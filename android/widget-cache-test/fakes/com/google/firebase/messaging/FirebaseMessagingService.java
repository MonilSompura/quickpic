package com.google.firebase.messaging;

/**
 * Compile-time stand-in for {@code FirebaseMessagingService}. The real class is
 * an Android {@code Service}, hence a {@code Context}; the fake keeps that
 * relationship so {@code handleSnapPayload(this, ...)} still compiles.
 */
public class FirebaseMessagingService extends android.content.Context {

    public void onMessageReceived(RemoteMessage message) {
    }

    public void onNewToken(String token) {
    }
}
